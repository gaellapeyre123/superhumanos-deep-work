import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copiar, horario, pegar, rango } from './agenda.js';

const ses = (id, extra = {}) => ({ id, estado: 'planificada', work_min_plan: 60, break_min_plan: 20, block_id: null, hora: null, task_ids: [], ...extra });

test('las sueltas arrancan a la hora del día y saltan un evento', () => {
  const day = { fecha: '2026-12-23', blocks: [{ id: 1, nombre: 'TEDx', inicio: 13 * 60, dur_min: 60 }], sessions: [ses(1), ses(2), ses(3), ses(4)] };
  const h = horario(day, { diaInicio: 600 });
  assert.deepEqual([1, 2, 3, 4].map((i) => h[i].inicio / 60), [10, 11 + 1 / 3, 14, 15 + 1 / 3]); // la tercera no entra antes de las 13: va después
  assert.equal(h[2].fin, 12 * 60 + 20);
});

test('las de un bloque arrancan con el bloque y las fijas no se mueven', () => {
  const day = {
    fecha: '2026-12-23',
    blocks: [{ id: 1, nombre: 'Mañana', inicio: 480, dur_min: 240 }, { id: 2, nombre: 'Carola', inicio: 600, dur_min: 30 }],
    sessions: [ses(1, { block_id: 1 }), ses(2, { block_id: 1 }), ses(3, { block_id: 1, hora: 420 }), ses(4, { block_id: 1 })],
  };
  const h = horario(day);
  assert.equal(h[1].inicio, 480);
  assert.equal(h[2].inicio, 630); // 9:20 chocaría con Carola (10:00–10:30): va a las 10:30
  assert.equal(h[3].inicio, 420); // la fija queda donde está, aunque sea antes del bloque
  assert.equal(h[3].fija, true);
  assert.equal(h[4].inicio, 710); // detrás de la anterior y su descanso
  assert.equal(h[4].fuera, true); // termina 12:50: se pasa del bloque
  assert.deepEqual(rango([day], { [day.fecha]: h }, 540), [7 * 60, 20 * 60]);
});

test('copiar y pegar mantiene la distancia en días y horas', () => {
  const days = [
    { fecha: '2026-12-21', blocks: [{ id: 1, nombre: 'Mañana', inicio: 480, dur_min: 240 }], sessions: [ses(1, { block_id: 1, task_ids: [7] }), ses(2, { hora: 900 })] },
    { fecha: '2026-12-22', blocks: [], sessions: [ses(3)] },
    { fecha: '2026-12-24', blocks: [{ id: 9, nombre: 'mañana', inicio: 540, dur_min: 180 }], sessions: [] },
  ];
  const hs = Object.fromEntries(days.map((d) => [d.fecha, horario(d)]));
  const clip = copiar(days, new Set(['b:1', 's:1', 's:2', 's:3']), hs);
  assert.equal(clip.sesiones, 3);
  assert.equal(clip.bloques, 1);
  const p = pegar(clip, '2026-12-24', null, days);
  assert.deepEqual(p.blocks, [{ ref: 0, fecha: '2026-12-24', nombre: 'Mañana', inicio: 480, dur_min: 240, unico: false }]);
  assert.equal(p.sessions[0].block_ref, 0);
  assert.deepEqual(p.sessions[0].task_ids, [7]);
  assert.equal(p.sessions[1].hora, 900); // la fija sigue fija
  assert.equal(p.sessions[2].fecha, '2026-12-25');
  const solo = copiar(days, new Set(['s:1']), hs);
  assert.equal(pegar(solo, '2026-12-24', null, days).sessions[0].block_id, 9); // entra en el bloque del mismo nombre
  const enHora = pegar(copiar(days, new Set(['s:2', 's:3']), hs), '2026-12-23', 10 * 60, days);
  assert.deepEqual(enHora.sessions.map((s) => [s.fecha, s.hora]), [['2026-12-23', 960], ['2026-12-24', 600]]);
});
