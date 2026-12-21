import test from 'node:test';
import assert from 'node:assert/strict';
import { calcular, leerNum, parseCuando, parseLista, partes, pasos } from './priorities.js';

const LISTA = `
Eventos

* Miércoles 13hs Charla
* Jueves 18hs Reunión

Shallow work

* Guía para clientes (¿empresas?, ¿personas?)
* Deep Work
   * Capítulo 2

El libro:

* Estrategia Trial reels
   * 3 variaciones por video
   * Parámetro para repostear
* Ads
* Anexo (en todos los idiomas), video corto, links de reseñas.

Rutina:

* Meditación
`;
const t = (id, mvp_h, mvp_p, max_h = null, max_p = null, extra = {}) => ({ id, titulo: id, mvp_h, mvp_p, max_h, max_p, ...extra });

test('lee grupos, tareas, notas y bloques fijos', () => {
  const g = parseLista(LISTA);
  assert.deepEqual(g.map((x) => [x.nombre, x.fijo, x.tareas.length]), [['Eventos', true, 2], ['Shallow work', false, 2], ['El libro', false, 3], ['Rutina', true, 1]]);
  assert.deepEqual(g[0].tareas[0], { titulo: 'Charla', notas: [], dia: 2, inicio: 780 });
  assert.deepEqual(g[2].tareas[0].notas, ['3 variaciones por video', 'Parámetro para repostear']);
});

test('acepta guiones, casillas, títulos markdown y listas sin viñetas', () => {
  const g = parseLista('## Libro\n- [ ] Ads\n- [x] API\n\t- clave');
  assert.equal(g[0].nombre, 'Libro');
  assert.deepEqual(g[0].tareas.map((x) => x.titulo), ['Ads', 'API']);
  assert.deepEqual(g[0].tareas[1].notas, ['clave']);
  assert.deepEqual(parseLista('Libro:\nAds\nAPI')[0].tareas.length, 2);
  assert.equal(parseLista('* suelta')[0].nombre, 'Tareas');
  assert.deepEqual(parseLista('  \n '), []);
});

test('lee día y hora solo cuando están los dos', () => {
  assert.deepEqual(parseCuando('Sábado 9:30 Partido'), { titulo: 'Partido', dia: 5, inicio: 570 });
  assert.equal(parseCuando('Miércoles 3 variaciones'), null);
  assert.equal(parseCuando('Miércoles a las 15 Llamada').inicio, 900);
  assert.equal(parseCuando('Lunes de TED'), null);
  assert.equal(parseCuando('Lunes 25hs X'), null);
});

test('separa por comas fuera de paréntesis', () => {
  assert.deepEqual(partes({ titulo: 'SoR (en todos, los idiomas), video corner twist, links de reseñas.' }), ['SoR (en todos, los idiomas)', 'video corner twist', 'links de reseñas']);
  assert.deepEqual(partes({ titulo: 'Guía (¿agencias?, ¿personas?)' }), []);
  assert.deepEqual(partes({ titulo: 'Deep Work', notas: ['Capítulo 2'] }), ['Deep Work: Capítulo 2']);
});

test('el ejemplo de Gael: MVP 1 h y 10, Max 10 h y 25 → subir son 9 h y 15 puntos', () => {
  const p = pasos(t('a', 1, 10, 10, 25)).pasos;
  assert.deepEqual(p.map((x) => [x.tipo, x.puntos, x.horas]), [['mvp', 10, 1], ['subir', 15, 9]]);
});

test('una tarea de 2/h le gana a subir a Max, y una de 1/h no', () => {
  const nivel = (p) => calcular([t('a', 1, 10, 10, 25), t('b', 9, p)], 10).nivel;
  assert.deepEqual(nivel(18), { a: 'mvp', b: 'mvp' });
  assert.deepEqual(nivel(9), { a: 'max', b: 'nada' });
});

test('todo o nada cuando el Max rinde más por hora que el MVP', () => {
  const r = calcular([t('a', 5, 3, 14, 30)], 14);
  assert.equal(r.filas.length, 1);
  assert.equal(r.nivel.a, 'max');
  assert.equal(calcular([t('a', 5, 3, 14, 30)], 13).nivel.a, 'nada');
});

test('niveles incoherentes no rompen y avisan', () => {
  assert.ok(pasos(t('a', 2, 10, 5, 10)).aviso);
  assert.ok(pasos(t('a', 5, 10, 5, 12)).aviso);
  assert.deepEqual(pasos(t('a', 0, 10)).pasos, []);
  assert.equal(pasos(t('a', null, null, 3, 9)).pasos[0].tipo, 'todo');
});

test('Nada y fijo no compiten; sin puntuar se informa; sin horas no corta', () => {
  const r = calcular([t('a', 1, 5), t('b', 1, 100, null, null, { nada: true }), t('c', 1, 9, null, null, { fijo: true }), t('d', null, null)], null);
  assert.deepEqual(r.nivel, { a: 'mvp', b: 'nada', d: 'nada' });
  assert.deepEqual(r.sinPuntuar, ['d']);
  assert.equal(r.usadas, 1);
});

test('lo que no entra no bloquea a lo que sí, y nunca se sube a Max sin MVP', () => {
  const r = calcular([t('a', 10, 100, 11, 105), t('b', 2, 4)], 3);
  assert.deepEqual(r.nivel, { a: 'nada', b: 'mvp' });
  assert.equal(r.filas.find((f) => f.item_id === 'a').faltan, 7);
});

test('en 500 semanas al azar respeta las horas y los empates no rompen el orden', () => {
  for (let k = 0; k < 500; k += 1) {
    const r = () => 1 + Math.floor(Math.random() * 6);
    const items = Array.from({ length: 12 }, (_, i) => { const h = r(); const p = r(); return t(`i${i}`, h, p, h + r(), p + r()); });
    const out = calcular(items, 15);
    assert.ok(out.usadas <= 15 + 1e-6);
    out.filas.reduce((a, b) => { assert.ok(a.ratio >= b.ratio - 1e-9); return b; });
    const plan = Object.values(out.plan).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(plan - out.usadas) < 1e-6);
  }
});

test('lee números con coma y descarta lo que no es número', () => {
  assert.deepEqual(['1,5', '10', '', 'x', '-2', '0'].map(leerNum), [1.5, 10, null, null, null, 0]);
});

test('las decididas entran primero con sus horas y el puntaje llena lo que queda', () => {
  const items = [
    { id: 'x', decision: 'max', max_h: 5, mvp_h: 1 },
    { id: 'y', decision: 'mvp' }, // sin horas: entra igual, sin descontar
    t('a', 2, 20), t('b', 3, 9),
  ];
  const r = calcular(items, 8);
  assert.deepEqual(r.nivel, { x: 'max', y: 'mvp', a: 'mvp', b: 'nada' });
  assert.equal(r.decididasHoras, 5);
  assert.equal(r.usadas, 7);
  assert.deepEqual(r.filas.map((f) => f.item_id), ['a', 'b']);
  assert.deepEqual(r.sinPuntuar, []);
  assert.equal(r.excedidas, false);
  assert.equal(calcular([{ id: 'x', decision: 'max', max_h: 9 }, t('a', 1, 5)], 8).excedidas, true);
  // Una decidida con puntaje cargado no se vuelve a ordenar; "Nada" manda sobre la decisión.
  assert.deepEqual(calcular([{ ...t('a', 1, 5, 3, 30), decision: 'mvp' }, { id: 'n', decision: 'max', nada: true }], 10).nivel, { a: 'mvp', n: 'nada' });
});
