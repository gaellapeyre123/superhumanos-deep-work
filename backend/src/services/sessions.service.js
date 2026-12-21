// Planificador semanal y ejecución de sesiones (spec RF6, RF7, reglas R1–R10).
import { clock } from '../lib/clock.js';
import { addDays, isValidDate, localDate, mondayOf, weekDays, zonedInstant } from '../lib/dates.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { usersRepo } from '../repositories/users.repo.js';
import { metricsRepo, tasksRepo, templatesRepo, typesRepo } from '../repositories/catalog.repo.js';
import { ACTIVE_STATES, sessionsRepo } from '../repositories/sessions.repo.js';
import { closuresRepo } from '../repositories/bank.repo.js';
import { blocksRepo, genericRepo } from '../repositories/blocks.repo.js';
import { withProgress } from './catalog.service.js';
import { calibrationFor } from './stats.service.js';

export const MAX_SESSIONS_PER_DAY = 12;
const LOCKED = ['cerrada', 'omitida'];
const CLOSABLE = ['trabajo_terminado', 'descansando', 'descanso_terminado'];

/** Minutos de trabajo efectivos hasta `at` (o hasta el fin del trabajo). */
export function workedMinutes(s, at = clock.now()) {
  if (s.real_min != null) return s.real_min; // puede estar corregido a mano
  if (!s.started_at) return 0;
  const end = s.work_ended_at ?? (s.estado === 'pausada' ? s.pause_started_at : at);
  return Math.max(0, (end - s.started_at - (s.paused_ms || 0)) / 60000);
}

const round1 = (n) => Math.round(n * 10) / 10;

async function getOwned(db, userId, id) {
  const s = await sessionsRepo.get(db, userId, id);
  if (!s) throw notFound('Sesión');
  return s;
}

async function assertBlock(db, userId, blockId, fecha) {
  if (!blockId) return;
  const b = await blocksRepo.get(db, userId, blockId);
  if (!b) throw badRequest('El bloque indicado no existe.');
  if (b.fecha !== fecha) throw badRequest('El bloque es de otro día.');
}

async function assertType(db, userId, typeId) {
  if (typeId && !(await typesRepo.get(db, userId, typeId))) throw badRequest('El tipo indicado no existe.');
}

// ── Planificador ─────────────────────────────────────────────
export async function getWeek(db, userId, start) {
  const user = await usersRepo.findById(db, userId);
  const today = localDate(clock.now(), user.timezone);
  const monday = mondayOf(start && isValidDate(start) ? start : today);
  const days = weekDays(monday);
  const [sessions, tasks, blocks, generic, applied] = await Promise.all([
    sessionsRepo.listRange(db, userId, days[0], days[6]),
    tasksRepo.list(db, userId),
    blocksRepo.listRange(db, userId, days[0], days[6]),
    genericRepo.get(db, userId),
    genericRepo.applied(db, userId, monday),
  ]);
  const taskById = Object.fromEntries(tasks.map((t) => [t.id, t]));
  const enriched = sessions.map((s) => {
    const own = s.task_ids.map((id) => taskById[id]).filter(Boolean);
    return { ...s, tasks: own, task: own[0] ?? null };
  });
  // La semana genérica se copia sola en la semana actual y la próxima, una única vez.
  const current = mondayOf(today);
  const pendiente = Boolean(generic?.auto) && !applied && [current, addDays(current, 7)].includes(monday);
  const counts = {
    agendadas: enriched.filter((s) => s.estado !== 'omitida').length,
    con_tarea: enriched.filter((s) => s.task_id && s.estado !== 'omitida').length,
    sin_tarea: enriched.filter((s) => !s.task_id && !LOCKED.includes(s.estado)).length,
    cerradas: enriched.filter((s) => s.estado === 'cerrada').length,
  };
  return {
    monday,
    today,
    days: days.map((fecha) => ({
      fecha, blocks: blocks.filter((b) => b.fecha === fecha), sessions: enriched.filter((s) => s.fecha === fecha),
    })),
    counts,
    generica: { existe: Boolean(generic), auto: Boolean(generic?.auto), pendiente },
  };
}

export async function createSessions(db, userId, {
  fecha, template_id, cantidad = 1, block_id = null, task_id = null, type_id = null, sin_limite = false,
  work_min_plan, break_min_plan, hora = null,
}) {
  if (!isValidDate(fecha)) throw badRequest('Fecha inválida.');
  await assertBlock(db, userId, block_id, fecha);
  await assertType(db, userId, type_id);
  const user = await usersRepo.findById(db, userId);
  let workMin = user.work_min;
  let breakMin = user.break_min;
  let items = [];
  if (template_id) {
    const tpl = await templatesRepo.get(db, userId, template_id);
    if (!tpl) throw badRequest('La plantilla indicada no existe.');
    workMin = tpl.work_min;
    breakMin = tpl.break_min;
    items = tpl.items.map((i) => i.texto);
  }
  const existing = await sessionsRepo.countOnDate(db, userId, fecha);
  if (existing + cantidad > MAX_SESSIONS_PER_DAY) {
    throw conflict(`Máximo ${MAX_SESSIONS_PER_DAY} sesiones por día.`, 'MAX_PER_DAY');
  }
  const ids = await db.transaction(async (trx) => {
    let pos = await sessionsRepo.maxPosition(trx, userId, fecha);
    const created = [];
    for (let i = 0; i < cantidad; i += 1) {
      pos += 1;
      const id = await sessionsRepo.create(trx, userId, {
        fecha, posicion: pos, template_id: template_id || null, work_min_plan: work_min_plan ?? workMin, break_min_plan: break_min_plan ?? breakMin, estado: 'planificada',
        block_id, type_id, sin_limite, hora: i === 0 ? hora : null, // la hora fija va en la primera; las demás se acomodan detrás
      });
      await sessionsRepo.addChecklist(trx, id, items);
      created.push(id);
    }
    return created;
  });
  if (task_id) await assignTask(db, userId, ids[0], { task_id });
  return Promise.all(ids.map((id) => sessionsRepo.get(db, userId, id)));
}

const EN_CURSO = ['trabajando', 'pausada'];
const PLAN = ['work_min_plan', 'break_min_plan', 'sin_limite', 'block_id', 'type_id', 'hora'];

/** Qué se puede editar según el momento de la sesión. */
function editable(estado) {
  if (estado === 'planificada') return [...PLAN, 'fecha', 'template_id'];
  if (estado === 'cerrada') return ['block_id', 'type_id', 'fecha', 'real_min', 'resumen', 'sesion_completada'];
  if (estado === 'omitida') return [];
  return EN_CURSO.includes(estado) ? PLAN : [...PLAN, 'real_min'];
}

export async function updateSession(db, userId, id, patch) {
  const s = await getOwned(db, userId, id);
  const allowed = editable(s.estado);
  if (Object.keys(patch).some((k) => !allowed.includes(k))) {
    throw conflict('Ese dato no se puede cambiar en el estado actual de la sesión.', 'NOT_EDITABLE');
  }
  const next = { ...patch };
  if (next.real_min != null) next.real_min = round1(next.real_min);
  if (patch.fecha && patch.fecha !== s.fecha) {
    if (!isValidDate(patch.fecha)) throw badRequest('Fecha inválida.');
    const user = await usersRepo.findById(db, userId);
    if (s.estado === 'cerrada' && patch.fecha > localDate(clock.now(), user.timezone)) {
      throw badRequest('Una sesión hecha no puede quedar en un día futuro.');
    }
    if ((await sessionsRepo.countOnDate(db, userId, patch.fecha)) >= MAX_SESSIONS_PER_DAY) {
      throw conflict(`Máximo ${MAX_SESSIONS_PER_DAY} sesiones por día.`, 'MAX_PER_DAY');
    }
    next.posicion = (await sessionsRepo.maxPosition(db, userId, patch.fecha)) + 1;
    if (patch.block_id === undefined) next.block_id = null; // el bloque era del otro día
  }
  await assertBlock(db, userId, next.block_id, next.fecha || s.fecha);
  await assertType(db, userId, next.type_id);
  if (Object.keys(next).length) await sessionsRepo.update(db, userId, id, next);
  return sessionsRepo.get(db, userId, id);
}

/** Registra una sesión ya hecha, sin haber usado el timer. */
export async function createManual(db, userId, { fecha, real_min, task_ids = [], block_id, type_id, inicio, resumen, sesion_completada = true }) {
  if (!isValidDate(fecha)) throw badRequest('Fecha inválida.');
  const user = await usersRepo.findById(db, userId);
  const now = clock.now();
  if (fecha > localDate(now, user.timezone)) throw badRequest('Solo se pueden cargar sesiones de hoy o de días pasados.');
  await assertBlock(db, userId, block_id, fecha);
  await assertType(db, userId, type_id);
  if ((await sessionsRepo.countOnDate(db, userId, fecha)) >= MAX_SESSIONS_PER_DAY) {
    throw conflict(`Máximo ${MAX_SESSIONS_PER_DAY} sesiones por día.`, 'MAX_PER_DAY');
  }
  for (const t of task_ids) if (!(await tasksRepo.get(db, userId, t))) throw notFound('Tarea');
  const start = inicio == null ? null : zonedInstant(fecha, inicio, user.timezone);
  const id = await db.transaction(async (trx) => {
    const sid = await sessionsRepo.create(trx, userId, {
      fecha,
      posicion: (await sessionsRepo.maxPosition(trx, userId, fecha)) + 1,
      block_id: block_id || null,
      type_id: type_id || null,
      manual: true,
      work_min_plan: Math.min(600, Math.max(1, Math.round(real_min))),
      break_min_plan: 0,
      estado: 'cerrada',
      real_min: round1(real_min),
      started_at: start,
      work_ended_at: start == null ? null : Math.round(start + real_min * 60000),
      sesion_completada,
      resumen: resumen || null,
      closed_at: now,
    });
    for (const t of task_ids) await sessionsRepo.addTask(trx, sid, t);
    return sid;
  });
  return sessionsRepo.get(db, userId, id);
}

export async function deleteSession(db, userId, id) {
  const s = await getOwned(db, userId, id);
  if (!['planificada', 'omitida', 'cerrada'].includes(s.estado)) {
    throw conflict('Primero terminá y cerrá la sesión en curso; después la podés borrar.');
  }
  await sessionsRepo.remove(db, userId, id);
}

/** R1–R3: suma una tarea a una sesión (o la mueve desde otra). Una sesión puede tener varias. */
export async function assignTask(db, userId, sessionId, { task_id, from_session_id }) {
  const s = await getOwned(db, userId, sessionId);
  if (s.estado === 'omitida') throw conflict('No se puede asignar una tarea a una sesión omitida.', 'SESSION_LOCKED');
  const task = await tasksRepo.get(db, userId, task_id);
  if (!task) throw notFound('Tarea');
  // A una sesión ya hecha se le puede corregir la tarea, aunque la tarea esté completada.
  if (task.estado !== 'pendiente' && s.estado !== 'cerrada') throw conflict('Solo se pueden asignar tareas pendientes.', 'TASK_NOT_PENDING');
  await db.transaction(async (trx) => {
    if (from_session_id && from_session_id !== sessionId) {
      const from = await sessionsRepo.get(trx, userId, from_session_id);
      if (!from) throw notFound('Sesión de origen');
      if (LOCKED.includes(from.estado)) throw conflict('La sesión de origen ya está cerrada.', 'SESSION_LOCKED');
      if (from.task_ids.includes(task_id)) {
        await sessionsRepo.removeTask(trx, from_session_id, task_id);
        await tasksRepo.incrementMoved(trx, userId, task_id);
      }
    }
    await sessionsRepo.addTask(trx, sessionId, task_id);
  });
  return sessionsRepo.get(db, userId, sessionId);
}

/** Quita una tarea de la sesión, o todas si no se indica cuál. */
export async function unassignTask(db, userId, sessionId, taskId) {
  const s = await getOwned(db, userId, sessionId);
  if (s.estado === 'omitida') throw conflict('La sesión está omitida.', 'SESSION_LOCKED');
  await sessionsRepo.removeTask(db, sessionId, taskId);
  return sessionsRepo.get(db, userId, sessionId);
}

/** Sesión en curso del usuario (para el aviso global del frontend). */
export async function getActive(db, userId) {
  const s = await sessionsRepo.findActive(db, userId);
  if (!s) return { session: null };
  const tasks = await Promise.all(s.task_ids.map((t) => tasksRepo.get(db, userId, t)));
  return { session: { ...s, tasks, task: tasks[0] ?? null } };
}

// ── Detalle de ejecución ─────────────────────────────────────
export async function getSessionDetail(db, userId, id) {
  const s = await getOwned(db, userId, id);
  const user = await usersRepo.findById(db, userId);
  const [checklist, objectives, distractions, metricValues, metrics, tasks, template, closure] = await Promise.all([
    sessionsRepo.checklist(db, id),
    sessionsRepo.objectives(db, id),
    sessionsRepo.distractions(db, id),
    sessionsRepo.metricValues(db, id),
    metricsRepo.list(db, userId),
    Promise.all(s.task_ids.map((t) => tasksRepo.get(db, userId, t))).then((list) => withProgress(db, userId, list)),
    s.template_id ? templatesRepo.get(db, userId, s.template_id) : null,
    closuresRepo.findBySession(db, userId, id),
  ]);
  const task = tasks[0] ?? null;
  const typeId = s.type_id ?? task?.type_id ?? template?.type_id ?? null;
  return {
    session: s,
    task,
    tasks,
    type_id: typeId,
    template: template && { id: template.id, nombre: template.nombre, type_id: template.type_id },
    checklist,
    objectives,
    distractions,
    metric_values: Object.fromEntries(metricValues.map((m) => [m.metric_id, m.valor])),
    metrics: metrics.filter((m) => m.activa),
    worked_min: round1(workedMinutes(s)),
    server_now: clock.now(),
    ajuste_pendiente: !user.ajuste_entregado && user.ajuste_pendiente ? user.ajuste_pendiente : null,
    calibracion: await calibrationFor(db, userId, typeId),
    modo_cierre: user.modo_cierre,
    closure: closure ? { id: closure.id, estado: closure.estado } : null,
  };
}

export async function savePostit(db, userId, id, { objetivo, estimado_min }) {
  const s = await getOwned(db, userId, id);
  if (LOCKED.includes(s.estado)) throw conflict('La sesión ya está cerrada.', 'SESSION_LOCKED');
  const user = await usersRepo.findById(db, userId);
  const patch = { postit_objetivo: objetivo ?? null, postit_estimado_min: estimado_min ?? null };
  await db.transaction(async (trx) => {
    // Spec §Post-it: el ajuste pendiente se muestra una vez y queda marcado como entregado.
    if (!user.ajuste_entregado && user.ajuste_pendiente) {
      patch.ajuste_mostrado = user.ajuste_pendiente;
      await usersRepo.update(trx, userId, { ajuste_entregado: true });
    }
    await sessionsRepo.update(trx, userId, id, patch);
  });
  return sessionsRepo.get(db, userId, id);
}

export async function toggleChecklist(db, userId, id, itemId, hecho) {
  await getOwned(db, userId, id);
  const n = await sessionsRepo.setChecklist(db, id, itemId, hecho);
  if (!n) throw notFound('Ítem');
  return sessionsRepo.checklist(db, id);
}

export async function addObjective(db, userId, id, texto) {
  const s = await getOwned(db, userId, id);
  if (LOCKED.includes(s.estado)) throw conflict('La sesión ya está cerrada.', 'SESSION_LOCKED');
  await sessionsRepo.addObjective(db, id, texto.trim());
  return sessionsRepo.objectives(db, id);
}

export async function updateObjective(db, userId, id, objectiveId, patch) {
  await getOwned(db, userId, id);
  const n = await sessionsRepo.updateObjective(db, id, objectiveId, patch);
  if (!n) throw notFound('Objetivo');
  return sessionsRepo.objectives(db, id);
}

export async function removeObjective(db, userId, id, objectiveId) {
  await getOwned(db, userId, id);
  await sessionsRepo.removeObjective(db, id, objectiveId);
  return sessionsRepo.objectives(db, id);
}

// ── Timer (máquina de estados) ───────────────────────────────
async function transition(db, userId, id, from, patchFn, errorMsg) {
  const s = await getOwned(db, userId, id);
  if (!from.includes(s.estado)) throw conflict(errorMsg, 'INVALID_TRANSITION');
  const patch = patchFn(s);
  const n = await sessionsRepo.transition(db, userId, id, from, patch);
  if (!n) throw conflict('La sesión cambió de estado mientras tanto. Recargá.', 'INVALID_TRANSITION');
  return getSessionDetail(db, userId, id);
}

export async function start(db, userId, id) {
  const s = await getOwned(db, userId, id);
  const user = await usersRepo.findById(db, userId);
  if (s.fecha > localDate(clock.now(), user.timezone)) throw conflict('No se puede iniciar una sesión de un día futuro.', 'FUTURE_SESSION');
  const active = await sessionsRepo.findActive(db, userId);
  if (active && active.id !== id) throw conflict('Ya tenés una sesión en curso. Terminala antes de empezar otra.', 'ACTIVE_SESSION');
  return transition(db, userId, id, ['planificada'], () => ({ estado: 'trabajando', started_at: clock.now(), paused_ms: 0 }),
    'Esta sesión ya fue iniciada.');
}

export const pause = (db, userId, id) =>
  transition(db, userId, id, ['trabajando'], () => ({ estado: 'pausada', pause_started_at: clock.now() }), 'Solo se puede pausar una sesión en curso.');

export const resume = (db, userId, id) =>
  transition(db, userId, id, ['pausada'], (s) => ({
    estado: 'trabajando', paused_ms: (s.paused_ms || 0) + (clock.now() - s.pause_started_at), pause_started_at: null,
  }), 'Solo se puede reanudar una sesión pausada.');

export const endWork = (db, userId, id) =>
  transition(db, userId, id, ['trabajando', 'pausada'], (s) => {
    const now = clock.now();
    const paused = (s.paused_ms || 0) + (s.estado === 'pausada' ? now - s.pause_started_at : 0);
    const real = Math.max(0, (now - s.started_at - paused) / 60000);
    return { estado: 'trabajo_terminado', work_ended_at: now, paused_ms: paused, pause_started_at: null, real_min: round1(real) };
  }, 'Solo se puede terminar el trabajo de una sesión en curso.');

export async function startBreak(db, userId, id) {
  const active = await sessionsRepo.findActive(db, userId);
  if (active && active.id !== id) throw conflict('Ya tenés otra sesión en curso.', 'ACTIVE_SESSION');
  return transition(db, userId, id, ['trabajo_terminado'], () => ({ estado: 'descansando', break_started_at: clock.now() }),
    'El descanso empieza solo después de terminar el trabajo.');
}

export const endBreak = (db, userId, id) =>
  transition(db, userId, id, ['descansando'], () => ({ estado: 'descanso_terminado', break_ended_at: clock.now() }),
    'No hay un descanso en curso.');

export async function skip(db, userId, id) {
  return transition(db, userId, id, ['planificada'], () => ({ estado: 'omitida' }), 'Solo se puede omitir una sesión que no empezó.');
}

// ── Distracciones ────────────────────────────────────────────
export async function addDistraction(db, userId, id, { nota }) {
  const s = await getOwned(db, userId, id);
  if (!['trabajando', 'pausada'].includes(s.estado)) throw conflict('Las distracciones se registran durante el trabajo.', 'INVALID_TRANSITION');
  const now = clock.now();
  await sessionsRepo.addDistraction(db, { session_id: id, at: now, minuto: round1(workedMinutes(s, now)), nota: nota || null });
  return sessionsRepo.distractions(db, id);
}

export async function updateDistraction(db, userId, distractionId, { nota, volvio }) {
  const d = await sessionsRepo.getDistraction(db, distractionId);
  if (!d) throw notFound('Distracción');
  await getOwned(db, userId, d.session_id); // verifica que la sesión sea del usuario
  const patch = {};
  if (nota !== undefined) patch.nota = nota;
  if (volvio && d.duracion_s == null) patch.duracion_s = Math.max(1, Math.round((clock.now() - Number(d.at)) / 1000));
  if (Object.keys(patch).length) await sessionsRepo.updateDistraction(db, distractionId, patch);
  return sessionsRepo.distractions(db, d.session_id);
}

// ── Cierre común (simple y periodizado) ──────────────────────
export function assertClosable(s) {
  if (s.estado === 'cerrada') return 'ya_cerrada';
  if (!CLOSABLE.includes(s.estado)) throw conflict('Para cerrar la sesión primero terminá el trabajo.', 'INVALID_TRANSITION');
  return 'ok';
}

/** Aplica los campos comunes del cierre dentro de una transacción. */
export async function applyCommonClose(trx, userId, s, data) {
  const now = clock.now();
  // Con varias tareas, cada una trae su resultado; con una sola alcanza `tarea_completada`.
  let porTarea = {};
  if (data.tareas?.length) porTarea = Object.fromEntries(data.tareas.map((t) => [t.id, t.estado]));
  else if (s.task_ids.length === 1) porTarea = { [s.task_ids[0]]: data.tarea_completada };
  const results = s.task_ids.map((t) => porTarea[t]).filter(Boolean);
  let general = null;
  if (results.length) general = results.every((r) => r === results[0]) ? results[0] : 'parcial';
  const patch = {
    estado: 'cerrada',
    closed_at: now,
    sesion_completada: data.sesion_completada,
    tarea_completada: general,
    resumen: data.resumen ?? null,
  };
  if (s.estado === 'descansando') patch.break_ended_at = now;
  await sessionsRepo.update(trx, userId, s.id, patch);
  for (const o of data.objetivos || []) await sessionsRepo.updateObjective(trx, s.id, o.id, { logrado: o.logrado });
  for (const m of data.metricas || []) await sessionsRepo.setMetricValue(trx, s.id, m.metric_id, m.valor);
  for (const id of s.task_ids.filter((t) => porTarea[t] === 'si')) {
    await tasksRepo.update(trx, userId, id, { estado: 'completada', completada_at: now });
  }
  if (data.ajuste && data.ajuste.trim()) {
    await usersRepo.update(trx, userId, { ajuste_pendiente: data.ajuste.trim(), ajuste_entregado: false });
  }
}

export async function closeSimple(db, userId, id, data) {
  const s = await getOwned(db, userId, id);
  if (assertClosable(s) === 'ya_cerrada') return getSessionDetail(db, userId, id); // R11: idempotente
  const metrics = await metricsRepo.list(db, userId);
  const allowed = new Set(metrics.map((m) => m.id));
  for (const m of data.metricas || []) if (!allowed.has(m.metric_id)) throw badRequest('Métrica inválida.');
  await db.transaction((trx) => applyCommonClose(trx, userId, s, data));
  return getSessionDetail(db, userId, id);
}

/** El estimado de la tarea sirve como estimado de la sesión solo si la tarea entró entera en esa sesión. */
export const taskEstimate = (s, task) =>
  (s.task_ids.length === 1 && task?.sesiones === 1 && !task.wicked ? task.estimado_min : null);

export function sessionRatio(s, task) {
  const est = s.postit_estimado_min || taskEstimate(s, task);
  if (!est || s.real_min == null) return null;
  return Math.round((s.real_min / est) * 100) / 100;
}

export { ACTIVE_STATES, addDays };
