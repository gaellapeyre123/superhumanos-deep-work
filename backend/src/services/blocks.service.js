// Bloques del día (mañana, tarde, gimnasio, una reunión) y semana genérica.
import { clock } from '../lib/clock.js';
import { isValidDate, localDate, mondayOf, weekDays } from '../lib/dates.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { blocksRepo, genericRepo } from '../repositories/blocks.repo.js';
import { sessionsRepo } from '../repositories/sessions.repo.js';
import { templatesRepo, typesRepo } from '../repositories/catalog.repo.js';
import { usersRepo } from '../repositories/users.repo.js';
import { createSessions, MAX_SESSIONS_PER_DAY } from './sessions.service.js';

export async function createBlock(db, userId, {
  fecha, nombre, inicio = null, dur_min = null, sesiones = 0, template_id = null, type_id = null, sin_limite = false, unico = false,
}) {
  if (!isValidDate(fecha)) throw badRequest('Fecha inválida.');
  if ((await sessionsRepo.countOnDate(db, userId, fecha)) + sesiones > MAX_SESSIONS_PER_DAY) {
    throw conflict(`Máximo ${MAX_SESSIONS_PER_DAY} sesiones por día.`, 'MAX_PER_DAY');
  }
  if (template_id && !(await templatesRepo.get(db, userId, template_id))) throw badRequest('La plantilla indicada no existe.');
  if (type_id && !(await typesRepo.get(db, userId, type_id))) throw badRequest('El tipo indicado no existe.');
  const id = await blocksRepo.create(db, userId, { fecha, nombre, inicio, dur_min, unico });
  if (sesiones) await createSessions(db, userId, { fecha, template_id, type_id, cantidad: sesiones, block_id: id, sin_limite });
  return blocksRepo.get(db, userId, id);
}

export async function updateBlock(db, userId, id, patch) {
  const b = await blocksRepo.get(db, userId, id);
  if (!b) throw notFound('Bloque');
  if (patch.fecha && patch.fecha !== b.fecha) {
    if (!isValidDate(patch.fecha)) throw badRequest('Fecha inválida.');
    const own = (await sessionsRepo.listRange(db, userId, b.fecha, b.fecha)).filter((s) => s.block_id === id);
    if (own.some((s) => s.estado !== 'planificada')) throw conflict('El bloque tiene sesiones empezadas o cerradas: no se puede mover de día.');
    if ((await sessionsRepo.countOnDate(db, userId, patch.fecha)) + own.length > MAX_SESSIONS_PER_DAY) {
      throw conflict(`Máximo ${MAX_SESSIONS_PER_DAY} sesiones por día.`, 'MAX_PER_DAY');
    }
    let pos = await sessionsRepo.maxPosition(db, userId, patch.fecha);
    for (const s of own) {
      pos += 1;
      await sessionsRepo.update(db, userId, s.id, { fecha: patch.fecha, posicion: pos });
    }
  }
  if (Object.keys(patch).length) await blocksRepo.update(db, userId, id, patch);
  return blocksRepo.get(db, userId, id);
}

/** Borra el bloque y sus sesiones vacías sin empezar. Las que tienen tarea o historia quedan sueltas en el día. */
export async function deleteBlock(db, userId, id) {
  const b = await blocksRepo.get(db, userId, id);
  if (!b) throw notFound('Bloque');
  const own = (await sessionsRepo.listRange(db, userId, b.fecha, b.fecha)).filter((s) => s.block_id === id);
  await db.transaction(async (trx) => {
    for (const s of own) {
      if (s.estado === 'planificada' && !s.task_ids.length) await sessionsRepo.remove(trx, userId, s.id);
      else await sessionsRepo.update(trx, userId, s.id, { block_id: null });
    }
    await blocksRepo.remove(trx, userId, id);
  });
}

// ── Semana genérica ──────────────────────────────────────────
const sesionPlan = (s) => ({
  template_id: s.template_id, type_id: s.type_id, work_min_plan: s.work_min_plan, break_min_plan: s.break_min_plan, sin_limite: s.sin_limite, hora: s.hora,
});

/** Guarda la estructura de una semana (bloques y sesiones, sin tareas) como la genérica. Los compromisos de una sola vez no entran. */
export async function saveGeneric(db, userId, mondayIn) {
  if (!isValidDate(mondayIn)) throw badRequest('Semana inválida.');
  const monday = mondayOf(mondayIn);
  const days = weekDays(monday);
  const [allBlocks, all] = await Promise.all([
    blocksRepo.listRange(db, userId, days[0], days[6]), sessionsRepo.listRange(db, userId, days[0], days[6]),
  ]);
  const blocks = allBlocks.filter((b) => !b.unico);
  const unicos = new Set(allBlocks.filter((b) => b.unico).map((b) => b.id));
  const sessions = all.filter((s) => !s.manual && s.estado !== 'omitida' && !unicos.has(s.block_id));
  if (!blocks.length && !sessions.length) throw badRequest('Esta semana está vacía: armala primero y después guardala como genérica.');
  const dias = days.map((fecha) => ({
    bloques: blocks.filter((b) => b.fecha === fecha).map((b) => ({
      nombre: b.nombre, inicio: b.inicio, dur_min: b.dur_min, sesiones: sessions.filter((s) => s.block_id === b.id).map(sesionPlan),
    })),
    sueltas: sessions.filter((s) => s.fecha === fecha && !s.block_id).map(sesionPlan),
  }));
  const prev = await genericRepo.get(db, userId);
  await db.transaction(async (trx) => {
    await genericRepo.save(trx, userId, { dias, auto: prev?.auto ?? true });
    await genericRepo.markApplied(trx, userId, monday); // esta semana ya la tiene
  });
  return { bloques: blocks.length, sesiones: sessions.length };
}

export async function setAuto(db, userId, auto) {
  if (!(await genericRepo.setAuto(db, userId, auto))) throw notFound('Semana genérica');
  return { auto };
}

/** Copia la genérica en una semana. No duplica lo que ya esté (de las sesiones sueltas completa las que faltan) ni agrega nada en días pasados. */
export async function applyGeneric(db, userId, mondayIn) {
  if (!isValidDate(mondayIn)) throw badRequest('Semana inválida.');
  const monday = mondayOf(mondayIn);
  const g = await genericRepo.get(db, userId);
  if (!g) throw notFound('Semana genérica');
  const user = await usersRepo.findById(db, userId);
  const today = localDate(clock.now(), user.timezone);
  const days = weekDays(monday);
  const [blocks, sessions, templates, types] = await Promise.all([
    blocksRepo.listRange(db, userId, days[0], days[6]), sessionsRepo.listRange(db, userId, days[0], days[6]),
    templatesRepo.list(db, userId, { includeArchived: true }), typesRepo.list(db, userId),
  ]);
  const items = Object.fromEntries(templates.map((t) => [t.id, t.items.map((i) => i.texto)]));
  const typeIds = new Set(types.map((t) => t.id));
  let nBlocks = 0;
  let nSessions = 0;
  await db.transaction(async (trx) => {
    await genericRepo.markApplied(trx, userId, monday);
    for (const [i, fecha] of days.entries()) {
      if (fecha < today) continue;
      const dayBlocks = blocks.filter((b) => b.fecha === fecha);
      const daySessions = sessions.filter((s) => s.fecha === fecha);
      let count = daySessions.length;
      let pos = await sessionsRepo.maxPosition(trx, userId, fecha);
      const add = async (plan, blockId) => {
        if (count >= MAX_SESSIONS_PER_DAY) return;
        count += 1;
        pos += 1;
        const tpl = items[plan.template_id] ? plan.template_id : null; // pudo borrarse desde entonces
        const type = typeIds.has(plan.type_id) ? plan.type_id : null;
        const id = await sessionsRepo.create(trx, userId, {
          ...plan, template_id: tpl, type_id: type, fecha, posicion: pos, block_id: blockId, estado: 'planificada',
        });
        await sessionsRepo.addChecklist(trx, id, items[tpl] || []);
        nSessions += 1;
      };
      for (const b of g.dias[i]?.bloques || []) {
        if (dayBlocks.some((x) => x.nombre.toLowerCase() === b.nombre.toLowerCase())) continue;
        const id = await blocksRepo.create(trx, userId, { fecha, nombre: b.nombre, inicio: b.inicio, dur_min: b.dur_min });
        nBlocks += 1;
        for (const p of b.sesiones) await add(p, id);
      }
      const yaSueltas = daySessions.filter((s) => !s.block_id && !s.manual).length;
      for (const p of (g.dias[i]?.sueltas || []).slice(yaSueltas)) await add(p, null);
    }
  });
  return { bloques: nBlocks, sesiones: nSessions };
}
