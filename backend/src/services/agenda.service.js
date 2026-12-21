// Operaciones en grupo sobre el calendario: pegar, borrar y asignar varias cosas de una vez.
// Las usan la selección del calendario (copiar, cortar, pegar, borrar) y el control desde el chat.
import { isValidDate } from '../lib/dates.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { blocksRepo } from '../repositories/blocks.repo.js';
import { sessionsRepo } from '../repositories/sessions.repo.js';
import { tasksRepo, templatesRepo, typesRepo } from '../repositories/catalog.repo.js';
import { usersRepo } from '../repositories/users.repo.js';
import { assignTask, MAX_SESSIONS_PER_DAY, unassignTask } from './sessions.service.js';

const BORRABLES = ['planificada', 'omitida', 'cerrada'];

/**
 * Crea de una vez bloques y sesiones (lo copiado, o lo que se arma desde el chat).
 * Las sesiones nuevas quedan planificadas; las tareas que ya no están pendientes no se suman.
 */
export async function paste(db, userId, { blocks = [], sessions = [] }) {
  const user = await usersRepo.findById(db, userId);
  const [templates, types] = await Promise.all([templatesRepo.list(db, userId, { includeArchived: true }), typesRepo.list(db, userId)]);
  const tpl = Object.fromEntries(templates.map((t) => [t.id, t]));
  const typeIds = new Set(types.map((t) => t.id));
  const refs = new Map(blocks.map((b) => [b.ref, b]));
  if (refs.size !== blocks.length) throw badRequest('Dos bloques con la misma referencia.');
  for (const b of blocks) if (!isValidDate(b.fecha)) throw badRequest('Fecha inválida.');
  const porDia = {};
  for (const s of sessions) {
    if (!isValidDate(s.fecha)) throw badRequest('Fecha inválida.');
    if (s.block_ref != null && refs.get(s.block_ref)?.fecha !== s.fecha) throw badRequest('El bloque de una sesión no existe o es de otro día.');
    if (s.block_ref == null && s.block_id) {
      const b = await blocksRepo.get(db, userId, s.block_id);
      if (!b || b.fecha !== s.fecha) throw badRequest('El bloque indicado no existe en ese día.');
    }
    if (s.template_id && !tpl[s.template_id]) throw badRequest('La plantilla indicada no existe.');
    if (s.type_id && !typeIds.has(s.type_id)) throw badRequest('El tipo indicado no existe.');
    porDia[s.fecha] = (porDia[s.fecha] || 0) + 1;
  }
  for (const [fecha, n] of Object.entries(porDia)) {
    if ((await sessionsRepo.countOnDate(db, userId, fecha)) + n > MAX_SESSIONS_PER_DAY) {
      throw conflict(`Máximo ${MAX_SESSIONS_PER_DAY} sesiones por día (${fecha}).`, 'MAX_PER_DAY');
    }
  }
  const taskIds = [...new Set(sessions.flatMap((s) => s.task_ids || []))];
  const pendientes = new Set();
  for (const id of taskIds) if ((await tasksRepo.get(db, userId, id))?.estado === 'pendiente') pendientes.add(id);

  return db.transaction(async (trx) => {
    const blockIds = {};
    for (const b of blocks) {
      blockIds[b.ref] = await blocksRepo.create(trx, userId, {
        fecha: b.fecha, nombre: b.nombre, inicio: b.inicio ?? null, dur_min: b.dur_min ?? null, unico: Boolean(b.unico),
      });
    }
    const pos = {};
    const creadas = [];
    for (const s of sessions) {
      pos[s.fecha] = (pos[s.fecha] ?? (await sessionsRepo.maxPosition(trx, userId, s.fecha))) + 1;
      const t = tpl[s.template_id];
      const id = await sessionsRepo.create(trx, userId, {
        fecha: s.fecha, posicion: pos[s.fecha], estado: 'planificada',
        template_id: s.template_id || null, type_id: s.type_id || null, sin_limite: Boolean(s.sin_limite), hora: s.hora ?? null,
        work_min_plan: s.work_min_plan ?? t?.work_min ?? user.work_min, break_min_plan: s.break_min_plan ?? t?.break_min ?? user.break_min,
        block_id: s.block_ref != null ? blockIds[s.block_ref] : s.block_id || null,
      });
      await sessionsRepo.addChecklist(trx, id, t ? t.items.map((i) => i.texto) : []);
      for (const tid of s.task_ids || []) if (pendientes.has(tid)) await sessionsRepo.addTask(trx, id, tid);
      creadas.push(id);
    }
    return { bloques: Object.values(blockIds), sesiones: creadas, tareas_omitidas: taskIds.filter((x) => !pendientes.has(x)) };
  });
}

/**
 * Borra varias sesiones y bloques. Un bloque se lleva sus sesiones vacías sin empezar;
 * las que tienen tarea o historia quedan sueltas en el día (igual que al borrar uno solo).
 */
export async function removeMany(db, userId, { session_ids = [], block_ids = [] }) {
  const sesiones = [];
  for (const id of new Set(session_ids)) {
    const s = await sessionsRepo.get(db, userId, id);
    if (!s) throw notFound('Sesión');
    sesiones.push(s);
  }
  if (sesiones.some((s) => !BORRABLES.includes(s.estado))) {
    throw conflict('En la selección hay una sesión en curso: terminala y cerrala antes de borrarla.');
  }
  const bloques = [];
  for (const id of new Set(block_ids)) {
    const b = await blocksRepo.get(db, userId, id);
    if (!b) throw notFound('Bloque');
    bloques.push(b);
  }
  let sueltas = 0;
  await db.transaction(async (trx) => {
    for (const s of sesiones) await sessionsRepo.remove(trx, userId, s.id);
    for (const b of bloques) {
      const own = (await sessionsRepo.listRange(trx, userId, b.fecha, b.fecha)).filter((s) => s.block_id === b.id);
      for (const s of own) {
        if (s.estado === 'planificada' && !s.task_ids.length) await sessionsRepo.remove(trx, userId, s.id);
        else {
          await sessionsRepo.update(trx, userId, s.id, { block_id: null });
          sueltas += 1;
        }
      }
      await blocksRepo.remove(trx, userId, b.id);
    }
  });
  return { sesiones: sesiones.length, bloques: bloques.length, sueltas };
}

/** Pone una tarea en varias sesiones a la vez. Si venía de otra sesión que no está en el grupo, sale de ahí. */
export async function assignMany(db, userId, { task_id, session_ids, from_session_id }) {
  const ids = [...new Set(session_ids)];
  for (const sid of ids) await assignTask(db, userId, sid, { task_id });
  if (from_session_id && !ids.includes(from_session_id)) await unassignTask(db, userId, from_session_id, task_id);
  return { sesiones: ids.length };
}
