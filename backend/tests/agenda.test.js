// Calendario por horario y operaciones en grupo: hora fija, pegar, borrar y asignar varias sesiones.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clock } from '../src/lib/clock.js';
import { addDays, localDate } from '../src/lib/dates.js';
import { setup, user } from './helpers.js';

let ctx;
beforeAll(async () => { ctx = await setup(); });
afterAll(async () => { await ctx.db.destroy(); });

const today = () => localDate(clock.now());
const task = async (u, body) => (await u.post('/api/tasks', body).expect(201)).body.task;
const week = async (u) => (await u.get('/api/week').expect(200)).body;
const sesiones = async (u, fecha) => (await week(u)).days.find((d) => d.fecha === fecha)?.sessions || [];

describe('Horario', () => {
  it('una sesión guarda su hora fija y el usuario nuevo arranca con bloques de 60 minutos', async () => {
    const u = await user(ctx.api);
    const me = (await u.get('/api/settings').expect(200)).body.user;
    expect(me).toMatchObject({ work_min: 60, dia_inicio: 540 });
    const tpl = (await u.get('/api/templates')).body.templates[0];
    expect(tpl).toMatchObject({ nombre: 'Deep Work 60/20', work_min: 60 });
    const [s1, s2] = (await u.post('/api/sessions', { fecha: today(), cantidad: 2, hora: 600 }).expect(201)).body.sessions;
    expect([s1.hora, s2.hora]).toEqual([600, null]);
    expect((await u.patch(`/api/sessions/${s2.id}`, { hora: 15 * 60 + 30 }).expect(200)).body.session.hora).toBe(930);
    expect((await u.patch(`/api/sessions/${s2.id}`, { hora: null }).expect(200)).body.session.hora).toBeNull();
    await u.patch(`/api/sessions/${s2.id}`, { hora: 1440 }).expect(400);
    expect((await u.patch('/api/settings', { dia_inicio: 510 }).expect(200)).body.user.dia_inicio).toBe(510);
  });
});

describe('Pegar, borrar y asignar en grupo', () => {
  it('pega bloques con sus sesiones y tareas en otro día', async () => {
    const u = await user(ctx.api);
    const t = await task(u, { titulo: 'Guion largo' });
    const hecha = await task(u, { titulo: 'Ya hecha' });
    await u.patch(`/api/tasks/${hecha.id}`, { estado: 'completada' });
    const manana = addDays(today(), 1);
    const r = (await u.post('/api/agenda/paste', {
      blocks: [{ ref: 1, fecha: manana, nombre: 'Mañana', inicio: 480, dur_min: 240 }],
      sessions: [
        { fecha: manana, block_ref: 1, task_ids: [t.id, hecha.id] },
        { fecha: manana, block_ref: 1, work_min_plan: 45, break_min_plan: 5 },
        { fecha: manana, hora: 1020, task_ids: [t.id] },
      ],
    }).expect(201)).body;
    expect(r.bloques).toHaveLength(1);
    expect(r.sesiones).toHaveLength(3);
    const dia = (await week(u)).days.find((d) => d.fecha === manana);
    expect(dia.blocks[0]).toMatchObject({ nombre: 'Mañana', inicio: 480 });
    const [a, b, c] = dia.sessions;
    expect(a).toMatchObject({ block_id: dia.blocks[0].id, work_min_plan: 60, task_ids: [t.id] }); // la completada no se suma
    expect(b).toMatchObject({ work_min_plan: 45, break_min_plan: 5 });
    expect(c).toMatchObject({ block_id: null, hora: 1020, task_ids: [t.id] }); // la misma tarea en dos sesiones
    expect(r.tareas_omitidas).toEqual([hecha.id]);
    await u.post('/api/agenda/paste', { sessions: [{ fecha: manana, block_ref: 9 }] }).expect(400);
  });

  it('borra varias sesiones y bloques de una vez, pero no una en curso', async () => {
    const u = await user(ctx.api);
    const t = await task(u, { titulo: 'Con tarea' });
    const b = (await u.post('/api/blocks', { fecha: today(), nombre: 'Tarde', inicio: 840, sesiones: 2 }).expect(201)).body.block;
    const [x, y] = (await sesiones(u, today())).filter((s) => s.block_id === b.id);
    await u.put(`/api/sessions/${y.id}/task`, { task_id: t.id }).expect(200);
    const sueltas = (await u.post('/api/sessions', { fecha: today(), cantidad: 2 }).expect(201)).body.sessions;
    const r = (await u.post('/api/agenda/delete', { session_ids: sueltas.map((s) => s.id), block_ids: [b.id] }).expect(200)).body;
    expect(r).toEqual({ sesiones: 2, bloques: 1, sueltas: 1 });
    const quedan = await sesiones(u, today());
    expect(quedan.map((s) => s.id)).toEqual([y.id]); // la vacía del bloque se fue; la que tiene tarea quedó suelta
    expect(quedan[0].block_id).toBeNull();
    expect(quedan.some((s) => s.id === x.id)).toBe(false);
    await u.post(`/api/sessions/${y.id}/start`).expect(200);
    await u.post('/api/agenda/delete', { session_ids: [y.id] }).expect(409);
  });

  it('pone una tarea en varias sesiones y la saca de la de origen', async () => {
    const u = await user(ctx.api);
    const t = await task(u, { titulo: 'Grande' });
    const [a, b, c] = (await u.post('/api/sessions', { fecha: today(), cantidad: 3 }).expect(201)).body.sessions;
    await u.put(`/api/sessions/${a.id}/task`, { task_id: t.id }).expect(200);
    expect((await u.post('/api/agenda/assign', { task_id: t.id, session_ids: [b.id, c.id], from_session_id: a.id }).expect(200)).body).toEqual({ sesiones: 2 });
    const ids = Object.fromEntries((await sesiones(u, today())).map((s) => [s.id, s.task_ids]));
    expect([ids[a.id], ids[b.id], ids[c.id]]).toEqual([[], [t.id], [t.id]]);
    const otro = await user(ctx.api);
    await otro.post('/api/agenda/assign', { task_id: t.id, session_ids: [b.id] }).expect(404);
    await otro.post('/api/agenda/delete', { session_ids: [b.id] }).expect(404);
  });
});
