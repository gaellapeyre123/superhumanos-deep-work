import test from 'node:test';
import assert from 'node:assert/strict';
import { faltaTotal, predecir } from './prediction.js';

const pred = { general: { ratio: 1.2 }, categorias: [{ categoria: 'Guiones', n: 5, mediana: 90, desde: 60, hasta: 120, ratio: 1.5 }, { categoria: 'Mails', n: 1, mediana: null, ratio: null }] };

test('corrige el estimado con la categoría, después con el general, después lo deja igual', () => {
  assert.equal(predecir({ estimado_min: 60, categoria: 'guiones ' }, pred).min, 90);
  assert.equal(predecir({ estimado_min: 60, categoria: 'Mails' }, pred).min, 72);
  assert.deepEqual(predecir({ estimado_min: 60 }, { general: { ratio: null }, categorias: [] }), { min: 60, ratio: null, fuente: 'estimado' });
});

test('sin estimado usa la mediana de la categoría; wicked nunca se predice', () => {
  assert.equal(predecir({ categoria: 'Guiones' }, pred).min, 90);
  assert.equal(predecir({ categoria: 'Mails' }, pred), null);
  assert.equal(predecir({ categoria: 'Guiones', estimado_min: 60, wicked: true }, pred), null);
  assert.equal(predecir({ estimado_min: 60 }, null).min, 60);
});

test('lo que falta descuenta lo hecho y cuenta aparte lo que no se puede predecir', () => {
  const t = [{ estimado_min: 60, categoria: 'Guiones', hecho_min: 30 }, { estimado_min: 10, hecho_min: 500 }, { wicked: true }, {}];
  assert.deepEqual(faltaTotal(t, pred), { min: 60, sin: 1, wicked: 1 });
});
