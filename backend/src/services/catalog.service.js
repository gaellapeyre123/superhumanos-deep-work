// Configuración, tipos, tareas, plantillas, métricas y banco (CRUD con reglas de negocio).
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { usersRepo } from '../repositories/users.repo.js';
import { metricsRepo, tasksRepo, templatesRepo, typesRepo } from '../repositories/catalog.repo.js';
import { bankRepo } from '../repositories/bank.repo.js';
import { blocksRepo } from '../repositories/blocks.repo.js';
import { sessionsRepo } from '../repositories/sessions.repo.js';
import { clock } from '../lib/clock.js';
import { isValidDate, mondayOf } from '../lib/dates.js';

// ── Configuración ────────────────────────────────────────────
export async function updateSettings(db, userId, patch) {
  await usersRepo.update(db, userId, patch);
  return usersRepo.findById(db, userId);
}

// ── Tipos ────────────────────────────────────────────────────
export const listTypes = (db, userId) => typesRepo.list(db, userId);

export async function createType(db, userId, { nombre, color }) {
  if (await typesRepo.findByName(db, userId, nombre.trim())) throw conflict('Ya tenés un tipo con ese nombre.');
  const id = await typesRepo.create(db, userId, { nombre: nombre.trim(), color: color || '#111111' });
  return typesRepo.get(db, userId, id);
}

export async function updateType(db, userId, id, patch) {
  const current = await typesRepo.get(db, userId, id);
  if (!current) throw notFound('Tipo');
  if (patch.nombre) {
    const other = await typesRepo.findByName(db, userId, patch.nombre.trim());
    if (other && other.id !== id) throw conflict('Ya tenés un tipo con ese nombre.');
    patch.nombre = patch.nombre.trim();
  }
  await typesRepo.update(db, userId, id, patch);
  return typesRepo.get(db, userId, id);
}

/** Regla CB9: un tipo en uso no se borra, se archiva. */
export async function deleteType(db, userId, id) {
  const current = await typesRepo.get(db, userId, id);
  if (!current) throw notFound('Tipo');
  if ((await typesRepo.usage(db, userId, id)) > 0) {
    await typesRepo.update(db, userId, id, { archivado: true });
    return { archivado: true };
  }
  await typesRepo.remove(db, userId, id);
  return { borrado: true };
}

async function assertType(db, userId, typeId) {
  if (typeId == null) return;
  const t = await typesRepo.get(db, userId, typeId);
  if (!t) throw badRequest('El tipo indicado no existe.');
}

// ── Tareas ───────────────────────────────────────────────────
/** Suma a cada tarea su tiempo real y agendado. Una sesión con varias tareas se reparte en partes iguales. */
export async function withProgress(db, userId, tasks) {
  if (!tasks.length) return [];
  const acc = Object.fromEntries(tasks.map((t) => [t.id, { hecho_min: t.extra_min, agendado_min: 0, sesiones: 0 }]));
  for (const s of await sessionsRepo.listAll(db, userId)) {
    if (s.estado === 'omitida') continue;
    for (const id of s.task_ids) {
      const a = acc[id];
      if (!a) continue;
      a.sesiones += 1;
      if (s.real_min != null) a.hecho_min += s.real_min / s.task_ids.length;
      else a.agendado_min += s.work_min_plan / s.task_ids.length;
    }
  }
  return tasks.map((t) => {
    const a = acc[t.id];
    return { ...t, sesiones: a.sesiones, hecho_min: Math.round(a.hecho_min), agendado_min: Math.round(a.agendado_min) };
  });
}

export const listTasks = async (db, userId, filters) => withProgress(db, userId, await tasksRepo.list(db, userId, filters));

/** Textos vacíos → null, y la semana siempre como lunes. */
function limpiar(data) {
  const out = { ...data };
  for (const k of ['lista', 'categoria', 'criterio', 'notas']) if (typeof out[k] === 'string' && !out[k].trim()) out[k] = null;
  if (out.semana) {
    if (!isValidDate(out.semana)) throw badRequest('Semana inválida.');
    out.semana = mondayOf(out.semana);
  } else if ('semana' in out) out.nivel = null;
  return out;
}

export async function createTask(db, userId, data) {
  await assertType(db, userId, data.type_id);
  const id = await tasksRepo.create(db, userId, { ...limpiar(data), estado: 'pendiente' });
  return (await withProgress(db, userId, [await tasksRepo.get(db, userId, id)]))[0];
}

/** Alta de una lista entera. No repite tareas pendientes ni eventos que ya estén. */
export async function bulkCreate(db, userId, { tasks = [], blocks = [] }) {
  const key = (t) => `${(t.lista || '').trim().toLowerCase()}|${t.titulo.trim().toLowerCase()}`;
  const seen = new Set((await tasksRepo.list(db, userId, { estado: 'pendiente' })).map(key));
  let creadas = 0;
  let bloques = 0;
  for (const t of tasks) await assertType(db, userId, t.type_id);
  await db.transaction(async (trx) => {
    for (const t of tasks) {
      if (seen.has(key(t))) continue;
      seen.add(key(t));
      await tasksRepo.create(trx, userId, { ...limpiar(t), estado: 'pendiente' });
      creadas += 1;
    }
    for (const b of blocks) {
      if (!isValidDate(b.fecha)) throw badRequest('Fecha inválida.');
      const nombre = b.nombre.slice(0, 80);
      const day = await blocksRepo.listRange(trx, userId, b.fecha, b.fecha);
      if (day.some((x) => x.nombre.toLowerCase() === nombre.toLowerCase() && x.inicio === b.inicio)) continue;
      await blocksRepo.create(trx, userId, { ...b, nombre, unico: true }); // un evento con día y hora pasa una sola vez
      bloques += 1;
    }
  });
  return { creadas, bloques, repetidas: tasks.length - creadas + blocks.length - bloques };
}

/** Deja elegidas para una semana exactamente estas tareas. Lo ya puesto en sesiones no se toca. */
export async function planWeek(db, userId, { semana, tasks }) {
  if (!isValidDate(semana)) throw badRequest('Semana inválida.');
  const monday = mondayOf(semana);
  await db.transaction(async (trx) => {
    await trx('tasks').where({ user_id: userId, semana: monday, estado: 'pendiente' }).update({ semana: null, nivel: null });
    for (const t of tasks) {
      if (!(await tasksRepo.get(trx, userId, t.id))) throw notFound('Tarea');
      await tasksRepo.update(trx, userId, t.id, {
        semana: monday, nivel: t.nivel, ...(t.estimado_min ? { estimado_min: t.estimado_min } : {}),
      });
    }
  });
  return listTasks(db, userId, { estado: 'pendiente' });
}

export async function updateTask(db, userId, id, patch) {
  const task = await tasksRepo.get(db, userId, id);
  if (!task) throw notFound('Tarea');
  if ('type_id' in patch) await assertType(db, userId, patch.type_id);
  const next = limpiar(patch);
  if (patch.estado === 'completada' && task.estado !== 'completada') next.completada_at = clock.now();
  if (patch.estado && patch.estado !== 'completada') next.completada_at = null;
  if (Object.keys(next).length) await tasksRepo.update(db, userId, id, next);
  return (await withProgress(db, userId, [await tasksRepo.get(db, userId, id)]))[0];
}

export async function deleteTask(db, userId, id) {
  if (!(await tasksRepo.get(db, userId, id))) throw notFound('Tarea');
  await tasksRepo.remove(db, userId, id);
}

// ── Plantillas ───────────────────────────────────────────────
export const listTemplates = (db, userId) => templatesRepo.list(db, userId);

export async function createTemplate(db, userId, data) {
  await assertType(db, userId, data.type_id);
  const id = await templatesRepo.create(db, userId, data);
  return templatesRepo.get(db, userId, id);
}

export async function updateTemplate(db, userId, id, { items, ...patch }) {
  if (!(await templatesRepo.get(db, userId, id))) throw notFound('Plantilla');
  if ('type_id' in patch) await assertType(db, userId, patch.type_id);
  await db.transaction(async (trx) => {
    if (Object.keys(patch).length) await templatesRepo.update(trx, userId, id, patch);
    if (items) await templatesRepo.replaceItems(trx, id, items);
  });
  return templatesRepo.get(db, userId, id);
}

export async function deleteTemplate(db, userId, id) {
  if (!(await templatesRepo.get(db, userId, id))) throw notFound('Plantilla');
  if ((await templatesRepo.usage(db, userId, id)) > 0) {
    await templatesRepo.update(db, userId, id, { archivada: true });
    return { archivada: true };
  }
  await templatesRepo.remove(db, userId, id);
  return { borrada: true };
}

// ── Métricas ─────────────────────────────────────────────────
export const listMetrics = (db, userId) => metricsRepo.list(db, userId);

export async function createMetric(db, userId, { nombre, tipo }) {
  const id = await metricsRepo.create(db, userId, {
    nombre: nombre.trim(), tipo, activa: true, posicion: await metricsRepo.nextPosition(db, userId),
  });
  return metricsRepo.get(db, userId, id);
}

export async function updateMetric(db, userId, id, patch) {
  const m = await metricsRepo.get(db, userId, id);
  if (!m) throw notFound('Métrica');
  if (m.clave && patch.tipo && patch.tipo !== m.tipo) throw conflict('El tipo de una métrica por defecto no se puede cambiar.');
  await metricsRepo.update(db, userId, id, patch);
  return metricsRepo.get(db, userId, id);
}

// ── Banco de preguntas ───────────────────────────────────────
export async function listBank(db, userId) {
  const [questions, stats] = await Promise.all([bankRepo.list(db, userId), bankRepo.stats(db, userId)]);
  const byId = Object.fromEntries(stats.map((s) => [s.question_id, s]));
  const order = { C: 0, A: 1, E: 2, S: 3, SI: 4, O: 5 };
  return questions
    .map((q) => {
      const s = byId[q.id] || {};
      const aplicables = s.aplicables || 0;
      const problemas = s.problemas || 0;
      return {
        ...q,
        stats: { apariciones: s.apariciones || 0, aplicables, problemas, na: s.na || 0 },
        candidata_graduacion: aplicables >= 8 && problemas === 0,
      };
    })
    .sort((a, b) => order[a.tema] - order[b.tema] || a.id.localeCompare(b.id, 'en', { numeric: true }));
}

export async function setQuestionActive(db, userId, id, activa) {
  if (!(await bankRepo.get(db, userId, id))) throw notFound('Pregunta');
  await bankRepo.update(db, userId, id, { activa });
  return bankRepo.get(db, userId, id);
}
