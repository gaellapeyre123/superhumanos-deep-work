// Bloques del día y semana genérica.
import { bool, insertId, parseJson } from '../lib/db-utils.js';

const toBlock = (r) => r && {
  id: r.id, fecha: r.fecha, nombre: r.nombre, inicio: r.inicio, dur_min: r.dur_min, hecho: bool(r.hecho), unico: bool(r.unico),
};

export const blocksRepo = {
  // Con hora, en orden de hora; sin hora, al final y en orden de creación.
  listRange: async (db, userId, from, to) =>
    (await db('day_blocks').where({ user_id: userId }).whereBetween('fecha', [from, to]).orderBy('id'))
      .map(toBlock).sort((a, b) => (a.inicio ?? 1e6) - (b.inicio ?? 1e6) || a.id - b.id),
  get: async (db, userId, id) => toBlock(await db('day_blocks').where({ user_id: userId, id }).first()),
  create: (db, userId, row) => insertId(db, 'day_blocks', { ...row, user_id: userId }),
  update: (db, userId, id, patch) => db('day_blocks').where({ user_id: userId, id }).update(patch),
  remove: (db, userId, id) => db('day_blocks').where({ user_id: userId, id }).delete(),
};

export const genericRepo = {
  get: async (db, userId) => {
    const r = await db('generic_weeks').where({ user_id: userId }).first();
    return r ? { dias: parseJson(r.dias, []), auto: bool(r.auto) } : null;
  },
  save: async (db, userId, { dias, auto }) => {
    await db('generic_weeks').where({ user_id: userId }).delete();
    await db('generic_weeks').insert({ user_id: userId, dias: JSON.stringify(dias), auto, updated_at: Date.now() });
  },
  setAuto: (db, userId, auto) => db('generic_weeks').where({ user_id: userId }).update({ auto }),
  applied: async (db, userId, monday) => Boolean(await db('generic_weeks_applied').where({ user_id: userId, monday }).first()),
  markApplied: (db, userId, monday) => db('generic_weeks_applied').insert({ user_id: userId, monday }).onConflict(['user_id', 'monday']).ignore(),
};
