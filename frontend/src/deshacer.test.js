import test from 'node:test';
import assert from 'node:assert/strict';
import { aplicar, cambio, foto, plan, real } from './deshacer.js';

const ses = (id, extra = {}) => ({ id, fecha: '2026-12-22', hora: null, block_id: 1, work_min_plan: 60, break_min_plan: 0, sin_limite: false, type_id: 7, template_id: 5, estado: 'planificada', task_ids: [], ...extra });
const blo = (id, extra = {}) => ({ id, fecha: '2026-12-22', nombre: 'Mañana', inicio: 510, dur_min: 180, unico: false, hecho: false, ...extra });
const dia = (sessions, blocks) => [{ fecha: '2026-12-22', sessions, blocks }];

test('mover y poner una tarea: deshacer vuelve a la hora y saca la tarea', () => {
  const c = cambio(foto(dia([ses(10)], [blo(1)])), foto(dia([ses(10, { hora: 900, block_id: null, task_ids: [4] })], [blo(1)])));
  assert.deepEqual(Object.keys(c.s), ['10']);
  const p = plan(c, 0);
  assert.deepEqual(p.editarS, [{ id: 10, patch: { hora: null, block_id: 1 }, sumar: [], sacar: [4] }]);
  assert.deepEqual(plan(c, 1).editarS[0].patch, { hora: 900, block_id: null });
  assert.equal(cambio(foto(dia([ses(10)], [])), foto(dia([ses(10, { estado: 'trabajando' })], []))), null);
});

test('borrar un bloque con su sesión: deshacer los vuelve a crear juntos y anota los ids nuevos', async () => {
  const c = cambio(foto(dia([ses(10, { task_ids: [4] })], [blo(1, { hecho: true })])), foto(dia([], [])));
  const llamadas = [];
  const api = {
    post: async (url, body) => { llamadas.push([url, body]); return { bloques: [50], sesiones: [60] }; },
    patch: async (url, body) => { llamadas.push([url, body]); },
    put: async () => {}, del: async () => {},
  };
  const alias = { s: {}, b: {} };
  await aplicar(plan(c, 0), api, alias);
  const [url, body] = llamadas[0];
  assert.equal(url, '/agenda/paste');
  assert.equal(body.blocks[0].ref, 1);
  assert.equal(body.sessions[0].block_ref, 1);
  assert.deepEqual(body.sessions[0].task_ids, [4]);
  assert.deepEqual(llamadas[1], ['/blocks/50', { hecho: true }]);
  assert.equal(real(alias, 's', 10), 60);
  // Rehacer borra lo recreado, con sus ids nuevos.
  llamadas.length = 0;
  await aplicar(plan(c, 1), api, alias);
  assert.deepEqual(llamadas[0], ['/agenda/delete', { session_ids: [60], block_ids: [50] }]);
});
