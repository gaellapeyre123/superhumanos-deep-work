// Bandeja, bloques, semana genérica, sesiones editables, varias tareas por sesión y predicción.
import { afterAll, beforeAll, describe, expect, it, afterEach } from 'vitest';
import { clock } from '../src/lib/clock.js';
import { addDays, localDate, mondayOf, zonedInstant } from '../src/lib/dates.js';
import { setup, user } from './helpers.js';

let ctx;
beforeAll(async () => { ctx = await setup(); });
afterAll(async () => { await ctx.db.destroy(); });
afterEach(() => clock.reset());

const today = () => localDate(clock.now());
const task = async (u, body) => (await u.post('/api/tasks', body).expect(201)).body.task;
const session = async (u, body = {}) => (await u.post('/api/sessions', { fecha: today(), ...body }).expect(201)).body.sessions[0];
const manual = async (u, body) => (await u.post('/api/sessions/manual', { fecha: today(), real_min: 60, ...body }).expect(201)).body.session;

describe('Bandeja', () => {
  it('carga una lista entera sin duplicar y guarda el puntaje', async () => {
    const u = await user(ctx.api);
    const body = {
      tasks: [{ titulo: 'Guion', lista: 'Canal' }, { titulo: 'Compras', fija: true }, { titulo: 'guion ', lista: 'canal' }],
      blocks: [{ fecha: today(), nombre: 'Charla', inicio: 780, dur_min: 60 }],
    };
    expect((await u.post('/api/tasks/bulk', body).expect(201)).body).toEqual({ creadas: 2, bloques: 1, repetidas: 1 });
    expect((await u.post('/api/tasks/bulk', body).expect(201)).body).toEqual({ creadas: 0, bloques: 0, repetidas: 4 });
    const { tasks } = (await u.get('/api/tasks')).body;
    const g = tasks.find((t) => t.titulo === 'Guion');
    const up = (await u.patch(`/api/tasks/${g.id}`, { mvp_h: 1.5, mvp_p: 10, max_h: 10, max_p: 25 }).expect(200)).body.task;
    expect(up).toMatchObject({ mvp_h: 1.5, mvp_p: 10, max_h: 10, max_p: 25, lista: 'Canal', decision: null });
    const dec = (await u.patch(`/api/tasks/${g.id}`, { decision: 'max' }).expect(200)).body.task;
    expect(dec.decision).toBe('max');
    await u.patch(`/api/tasks/${g.id}`, { decision: 'todo' }).expect(400);
    expect((await u.patch(`/api/tasks/${g.id}`, { decision: null }).expect(200)).body.task.decision).toBeNull();
  });

  it('elige las tareas de una semana y reemplaza la elección anterior', async () => {
    const u = await user(ctx.api);
    const [a, b] = [await task(u, { titulo: 'A' }), await task(u, { titulo: 'B' })];
    const plan = (tasks) => u.put('/api/tasks/plan', { semana: today(), tasks }).expect(200);
    await plan([{ id: a.id, nivel: 'max', estimado_min: 600 }]);
    const list = (await plan([{ id: b.id, nivel: 'mvp' }])).body.tasks;
    expect(list.find((t) => t.id === a.id)).toMatchObject({ semana: null, nivel: null, estimado_min: 600 });
    expect(list.find((t) => t.id === b.id)).toMatchObject({ semana: mondayOf(today()), nivel: 'mvp' });
  });

  it('se completa y se reabre fuera de una sesión, y no toca tareas ajenas', async () => {
    const u = await user(ctx.api);
    const other = await user(ctx.api);
    const t = await task(u, { titulo: 'Mail' });
    expect((await u.patch(`/api/tasks/${t.id}`, { estado: 'completada', extra_min: 25 })).body.task).toMatchObject({ estado: 'completada', hecho_min: 25 });
    expect((await u.patch(`/api/tasks/${t.id}`, { estado: 'pendiente' })).body.task.completada_at).toBeNull();
    await other.put('/api/tasks/plan', { semana: today(), tasks: [{ id: t.id, nivel: 'mvp' }] }).expect(404);
  });
});

describe('Varias tareas por sesión y varias sesiones por tarea', () => {
  it('reparte el tiempo y cierra cada tarea por separado', async () => {
    const u = await user(ctx.api);
    const s = await session(u);
    const [a, b] = [await task(u, { titulo: 'A' }), await task(u, { titulo: 'B' })];
    await u.put(`/api/sessions/${s.id}/task`, { task_id: a.id }).expect(200);
    const both = (await u.put(`/api/sessions/${s.id}/task`, { task_id: b.id }).expect(200)).body.session;
    expect(both.task_ids).toEqual([a.id, b.id]);
    await u.post(`/api/sessions/${s.id}/start`).expect(200);
    clock.advance(60 * 60000);
    await u.post(`/api/sessions/${s.id}/end-work`).expect(200);
    const r = (await u.post(`/api/sessions/${s.id}/close`, {
      sesion_completada: true, tareas: [{ id: a.id, estado: 'si' }, { id: b.id, estado: 'no' }],
    }).expect(200)).body;
    expect(r.session.tarea_completada).toBe('parcial');
    const { tasks } = (await u.get('/api/tasks')).body;
    expect(tasks.find((t) => t.id === a.id)).toMatchObject({ estado: 'completada', hecho_min: 30 });
    expect(tasks.find((t) => t.id === b.id)).toMatchObject({ estado: 'pendiente', hecho_min: 30 });
  });

  it('una tarea en dos sesiones suma, y no usa su estimado como estimado de cada sesión', async () => {
    const u = await user(ctx.api);
    const t = await task(u, { titulo: 'Larga', estimado_min: 120 });
    await manual(u, { real_min: 60, task_ids: [t.id] });
    await manual(u, { real_min: 70, task_ids: [t.id] });
    const got = (await u.get('/api/tasks')).body.tasks[0];
    expect(got).toMatchObject({ sesiones: 2, hecho_min: 130 });
    expect((await u.get('/api/stats/calibration')).body.general.n).toBe(0);
  });

  it('quita solo la tarea indicada', async () => {
    const u = await user(ctx.api);
    const s = await session(u);
    const [a, b] = [await task(u, { titulo: 'A' }), await task(u, { titulo: 'B' })];
    for (const t of [a, b]) await u.put(`/api/sessions/${s.id}/task`, { task_id: t.id });
    expect((await u.del(`/api/sessions/${s.id}/tasks/${a.id}`)).body.session.task_ids).toEqual([b.id]);
  });
});

describe('Sesiones: tipo, sin límite, edición y pasado', () => {
  it('crea una sesión con tipo propio y sin tarea, y cuenta en la semana', async () => {
    const u = await user(ctx.api);
    const shallow = (await u.get('/api/types')).body.types.find((t) => t.nombre === 'Shallow Work');
    const s = await session(u, { type_id: shallow.id, sin_limite: true });
    expect(s).toMatchObject({ type_id: shallow.id, sin_limite: true, task_ids: [] });
    await manual(u, { real_min: 40, type_id: shallow.id });
    const w = (await u.get('/api/stats/week')).body;
    expect(w.por_tipo).toEqual([{ nombre: 'Shallow Work', minutos: 40 }]);
    await u.post('/api/sessions', { fecha: today(), type_id: 999999 }).expect(400);
  });

  it('cambia el tiempo durante la sesión, después de terminarla y ya cerrada', async () => {
    const u = await user(ctx.api);
    const s = await session(u);
    const patch = (b) => u.patch(`/api/sessions/${s.id}`, b);
    await u.post(`/api/sessions/${s.id}/start`);
    expect((await patch({ work_min_plan: 25 }).expect(200)).body.session.work_min_plan).toBe(25);
    await patch({ real_min: 10 }).expect(409); // todavía corre
    clock.advance(200 * 60000);
    await u.post(`/api/sessions/${s.id}/end-work`);
    expect((await patch({ real_min: 50 }).expect(200)).body.session.real_min).toBe(50);
    await u.post(`/api/sessions/${s.id}/close`, { sesion_completada: true }).expect(200);
    expect((await u.get(`/api/sessions/${s.id}`)).body.session.real_min).toBe(50); // el cierre no lo pisa
    await patch({ real_min: 45, resumen: 'Corregido' }).expect(200);
    await patch({ work_min_plan: 25 }).expect(409);
    expect((await u.get('/api/stats/week')).body.minutos.reales).toBe(45);
  });

  it('carga sesiones del pasado, no del futuro, y las borra', async () => {
    const u = await user(ctx.api);
    const fecha = addDays(today(), -3);
    const s = await manual(u, { fecha, real_min: 90, inicio: 600 });
    expect(s).toMatchObject({ estado: 'cerrada', manual: true, fecha, real_min: 90 });
    expect(new Date(s.started_at).toISOString()).toBe(`${fecha}T13:00:00.000Z`);
    await u.post('/api/sessions/manual', { fecha: addDays(today(), 1), real_min: 30 }).expect(400);
    await u.patch(`/api/sessions/${s.id}`, { fecha: addDays(today(), 2) }).expect(400);
    await u.del(`/api/sessions/${s.id}`).expect(204);
    await u.get(`/api/sessions/${s.id}`).expect(404);
  });

  it('zonedInstant respeta la zona', () => {
    expect(new Date(zonedInstant('2026-12-21', 0, 'America/Argentina/Buenos_Aires')).toISOString()).toBe('2026-12-21T03:00:00.000Z');
    expect(new Date(zonedInstant('2026-07-01', 90, 'Europe/Madrid')).toISOString()).toBe('2026-06-30T23:30:00.000Z');
  });
});

describe('Bloques y semana genérica', () => {
  it('copia la semana genérica una vez, sin duplicar ni tocar días pasados', async () => {
    clock.set(Date.parse('2026-12-23T15:00:00Z')); // miércoles
    const u = await user(ctx.api);
    const lunes = '2026-12-21';
    const mk = (fecha, nombre, sesiones) => u.post('/api/blocks', { fecha, nombre, inicio: 540, dur_min: 240, sesiones }).expect(201);
    await mk('2026-12-27', 'Mañana', 4);
    await mk('2026-12-22', 'Mañana', 3);
    await u.post('/api/blocks', { fecha: '2026-12-24', nombre: 'Charla', inicio: 1080, dur_min: 60, unico: true, sesiones: 1 }).expect(201);
    const t = await task(u, { titulo: 'X' });
    const plan = (await u.get(`/api/week?start=${lunes}`)).body;
    const dom = plan.days[6];
    expect(dom.sessions.every((s) => s.block_id === dom.blocks[0].id)).toBe(true);
    await u.put(`/api/sessions/${dom.sessions[0].id}/task`, { task_id: t.id });

    expect((await u.put('/api/generic-week', { monday: lunes }).expect(200)).body).toEqual({ bloques: 2, sesiones: 7 });
    expect((await u.get(`/api/week?start=${lunes}`)).body.generica).toEqual({ existe: true, auto: true, pendiente: false });
    expect((await u.get('/api/week?start=2026-12-28')).body.generica.pendiente).toBe(true);
    expect((await u.post('/api/generic-week/apply', { monday: '2026-12-28' }).expect(200)).body).toEqual({ bloques: 2, sesiones: 7 });
    expect((await u.post('/api/generic-week/apply', { monday: '2026-12-28' })).body).toEqual({ bloques: 0, sesiones: 0 });
    const next = (await u.get('/api/week?start=2026-12-28')).body;
    expect(next.generica.pendiente).toBe(false);
    expect(next.days.map((d) => d.sessions.length)).toEqual([0, 3, 0, 0, 0, 0, 4]);
    expect(next.days[6].sessions.every((s) => s.task_ids.length === 0)).toBe(true); // copia estructura, no tareas
    expect((await u.post('/api/generic-week/apply', { monday: '2026-12-14' })).body).toEqual({ bloques: 0, sesiones: 0 });
  });

  it('la genérica completa las sesiones sueltas que faltan en un día', async () => {
    clock.set(Date.parse('2026-12-23T15:00:00Z'));
    const u = await user(ctx.api);
    await u.post('/api/sessions', { fecha: '2026-12-25', cantidad: 3 }).expect(201);
    await u.post('/api/sessions', { fecha: '2027-01-01', cantidad: 1 }).expect(201);
    await u.put('/api/generic-week', { monday: '2026-12-21' }).expect(200);
    expect((await u.post('/api/generic-week/apply', { monday: '2026-12-28' })).body).toEqual({ bloques: 0, sesiones: 2 });
  });

  it('borrar un bloque borra lo vacío y conserva lo que tiene tarea', async () => {
    const u = await user(ctx.api);
    const b = (await u.post('/api/blocks', { fecha: today(), nombre: 'Tarde', sesiones: 2 })).body.block;
    const own = (await u.get('/api/week')).body.days.flatMap((d) => d.sessions);
    const t = await task(u, { titulo: 'X' });
    await u.put(`/api/sessions/${own[0].id}/task`, { task_id: t.id });
    await u.del(`/api/blocks/${b.id}`).expect(204);
    const left = (await u.get('/api/week')).body.days.flatMap((d) => d.sessions);
    expect(left).toHaveLength(1);
    expect(left[0]).toMatchObject({ id: own[0].id, block_id: null });
  });

  it('mueve un bloque de día con sus sesiones y respeta el máximo', async () => {
    const u = await user(ctx.api);
    const b = (await u.post('/api/blocks', { fecha: today(), nombre: 'M', sesiones: 3 })).body.block;
    const next = addDays(today(), 1);
    await u.patch(`/api/blocks/${b.id}`, { fecha: next }).expect(200);
    const all = (await u.get(`/api/week?start=${next}`)).body.days.find((d) => d.fecha === next);
    expect(all.sessions).toHaveLength(3);
    await u.post('/api/blocks', { fecha: next, nombre: 'N', sesiones: 10 }).expect(409);
  });
});

describe('Predicción por categoría', () => {
  it('usa el tiempo total de tareas terminadas y deja afuera las wicked', async () => {
    const u = await user(ctx.api);
    const add = async (min, extra = {}) => {
      const t = await task(u, { titulo: `G${min}${JSON.stringify(extra)}`, categoria: 'Guiones', estimado_min: 60, ...extra });
      await manual(u, { real_min: min / 2, task_ids: [t.id] });
      await manual(u, { real_min: min / 2, task_ids: [t.id] });
      await u.patch(`/api/tasks/${t.id}`, { estado: 'completada' });
    };
    await add(60);
    await add(90);
    expect((await u.get('/api/stats/prediction')).body.categorias[0]).toMatchObject({ n: 2, mediana: null });
    await add(120);
    await add(600, { wicked: true, criterio: 'Estoy satisfecho' });
    const p = (await u.get('/api/stats/prediction')).body;
    expect(p.categorias).toEqual([{ categoria: 'Guiones', n: 3, mediana: 90, desde: 60, hasta: 120, ratio: 1.5 }]);
  });
});
