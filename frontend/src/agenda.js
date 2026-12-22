// Calendario por horario, copiar y pegar. Funciones puras (sin React ni red).
import { addDays, norm } from './lib-puro.js';

export const PASO = 15; // los horarios se redondean a 15 minutos
export const PX = 0.8; // alto en píxeles de cada minuto en la vista por horario

export const redondear = (min) => Math.min(1440 - PASO, Math.max(0, Math.round(min / PASO) * PASO));
/** Minutos desde las 00:00 de un instante, en la hora del dispositivo. */
export const minutosDe = (ms) => { const d = new Date(ms); return d.getHours() * 60 + d.getMinutes(); };
const trabajo = (s) => (s.real_min != null ? Math.max(PASO, Math.round(s.real_min)) : s.work_min_plan || 60);

/**
 * Dónde cae cada sesión de un día. Fijos: los bloques con hora, las sesiones con hora fija y las ya empezadas.
 * Las demás se acomodan solas, en orden: las de un bloque con hora desde el inicio del bloque; las sueltas
 * (y las de bloques sin hora) desde `diaInicio`, en el tiempo libre. Saltan lo ocupado: un evento, otro bloque,
 * una sesión fija. El trabajo nunca pisa nada; el descanso sí puede terminar dentro de un evento.
 * Devuelve { [id]: { inicio, fin, finDescanso, fija, fuera } } en minutos desde las 00:00.
 */
export function horario(day, { diaInicio = 540 } = {}) {
  const res = {};
  const ocupado = [];
  const conHora = day.blocks.filter((b) => b.inicio != null).sort((a, b) => a.inicio - b.inicio);
  for (const b of conHora) ocupado.push({ s: b.inicio, e: b.inicio + (b.dur_min || 60), block: b.id });
  const sesiones = day.sessions.filter((s) => s.estado !== 'omitida');
  for (const s of sesiones) {
    const inicio = s.started_at ? minutosDe(s.started_at) : s.hora;
    if (inicio == null) continue;
    const fin = inicio + trabajo(s);
    res[s.id] = { inicio, fin, finDescanso: s.real_min != null ? fin : fin + (s.break_min_plan || 0), fija: true, fuera: fin > 1440 };
    ocupado.push({ s: inicio, e: fin });
  }
  const libre = (desde, dur, propio) => {
    let t = desde;
    for (let i = 0; i < 100; i += 1) {
      const choque = ocupado.find((o) => o.block !== propio && o.s < t + dur && t < o.e);
      if (!choque) break;
      t = choque.e;
    }
    return t;
  };
  const acomodar = (lista, desde, propio, limite) => {
    let cursor = desde;
    for (const s of lista) {
      if (res[s.id]) continue; // las fijas no se mueven: las demás las esquivan
      const dur = trabajo(s);
      const inicio = libre(cursor, dur, propio);
      const fin = inicio + dur;
      const finDescanso = fin + (s.real_min != null ? 0 : s.break_min_plan || 0);
      res[s.id] = { inicio, fin, finDescanso, fija: false, fuera: fin > 1440 || (limite != null && fin > limite) };
      ocupado.push({ s: inicio, e: fin });
      cursor = finDescanso;
    }
  };
  for (const b of conHora) acomodar(sesiones.filter((s) => s.block_id === b.id), b.inicio, b.id, b.dur_min ? b.inicio + b.dur_min : null);
  const enBloque = new Set(conHora.map((b) => b.id));
  acomodar(sesiones.filter((s) => !enBloque.has(s.block_id)), diaInicio, null, null);
  return res;
}

/** Desde qué hora y hasta qué hora mostrar la grilla, en horas enteras. */
export function rango(days, horarios, diaInicio = 540) {
  let a = Math.min(diaInicio, 8 * 60);
  let b = 20 * 60;
  for (const d of days) {
    for (const x of d.blocks) if (x.inicio != null) { a = Math.min(a, x.inicio); b = Math.max(b, x.inicio + (x.dur_min || 60)); }
    for (const h of Object.values(horarios[d.fecha] || {})) { a = Math.min(a, h.inicio); b = Math.max(b, h.finDescanso); }
  }
  return [Math.max(0, Math.floor(a / 60) * 60), Math.min(1440, Math.ceil(b / 60) * 60)];
}

/** El bloque con hora que cubre ese minuto, si hay. */
export const bloqueEn = (day, min) => day?.blocks.find((b) => b.inicio != null && b.inicio <= min && min < b.inicio + (b.dur_min || 60)) || null;

const plan = (s) => ({
  template_id: s.template_id, type_id: s.type_id, work_min_plan: s.work_min_plan, break_min_plan: s.break_min_plan,
  sin_limite: s.sin_limite, hora: s.hora ?? null, task_ids: s.task_ids || (s.tasks || []).map((t) => t.id),
});

/** Lo elegido ('s:12', 'b:3') convertido en algo que se puede pegar. Un bloque se copia con sus sesiones. */
export function copiar(days, sel, horarios = {}) {
  const bloques = new Set([...sel].filter((k) => k.startsWith('b:')).map((k) => Number(k.slice(2))));
  const sesiones = new Set([...sel].filter((k) => k.startsWith('s:')).map((k) => Number(k.slice(2))));
  const items = [];
  for (const d of days) {
    const h = horarios[d.fecha] || {};
    for (const b of d.blocks) {
      if (!bloques.has(b.id)) continue;
      const propias = d.sessions.filter((s) => s.block_id === b.id && s.estado !== 'omitida');
      items.push({
        tipo: 'bloque', fecha: d.fecha, nombre: b.nombre, inicio: b.inicio, dur_min: b.dur_min, unico: b.unico,
        sesiones: propias.map((s) => ({ ...plan(s), inicio: h[s.id]?.inicio ?? null })),
      });
    }
    for (const s of d.sessions) {
      if (!sesiones.has(s.id) || bloques.has(s.block_id) || s.estado === 'omitida') continue;
      items.push({ tipo: 'sesion', fecha: d.fecha, bloque: d.blocks.find((b) => b.id === s.block_id)?.nombre ?? null, ...plan(s), inicio: h[s.id]?.inicio ?? null });
    }
  }
  if (!items.length) return null;
  const n = items.reduce((a, i) => a + (i.tipo === 'bloque' ? i.sesiones.length : 1), 0);
  return { items, desde: items.map((i) => i.fecha).sort()[0], sesiones: n, bloques: items.filter((i) => i.tipo === 'bloque').length };
}

const diasEntre = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
const sinHora = ({ inicio, bloque, ...resto }) => resto;

/**
 * Pedido para POST /agenda/paste. Lo copiado mantiene la distancia en días: lo del primer día va a `fecha`.
 * Con `minuto` (pegado en la vista por horario) también mantiene la distancia en horas: lo primero empieza a esa hora,
 * y las sesiones sueltas quedan con hora fija. Sin `minuto`, las horas quedan como estaban.
 * Una sesión suelta que venía de un bloque entra en el bloque del mismo nombre del día de destino, si hay.
 */
export function pegar(clip, fecha, minuto = null, days = []) {
  const dd = diasEntre(clip.desde, fecha);
  const comienzos = clip.items.flatMap((i) => (i.tipo === 'bloque' ? [i.inicio, ...i.sesiones.map((s) => s.inicio)] : [i.inicio])).filter((v) => v != null);
  const corrimiento = minuto != null && comienzos.length ? minuto - Math.min(...comienzos) : null;
  const mover = (m) => {
    if (m == null) return null;
    if (corrimiento == null) return m;
    const v = m + corrimiento;
    return v >= 0 && v < 1440 ? v : null;
  };
  const blocks = [];
  const sessions = [];
  clip.items.forEach((i, ref) => {
    const dia = addDays(i.fecha, dd);
    if (i.tipo === 'bloque') {
      blocks.push({ ref, fecha: dia, nombre: i.nombre, inicio: mover(i.inicio), dur_min: i.dur_min, unico: Boolean(i.unico) });
      for (const s of i.sesiones) sessions.push({ ...sinHora(s), fecha: dia, block_ref: ref, hora: mover(s.hora) });
    } else {
      const b = i.bloque && days.find((d) => d.fecha === dia)?.blocks.find((x) => norm(x.nombre) === norm(i.bloque));
      const hora = corrimiento == null ? i.hora : mover(i.inicio ?? i.hora);
      sessions.push({ ...sinHora(i), tipo: undefined, fecha: dia, block_id: b?.id ?? null, hora });
    }
  });
  for (const s of sessions) delete s.tipo;
  return { blocks, sessions };
}

// ── Colores por tipo de bloque ───────────────────────────────
// Cada bloque toma una clase (k-deep, k-shallow…) y el CSS le da un color bien distinto.
// Primero manda el nombre (entrenamiento, rutina, almuerzo); si no dice nada, el tipo de sus sesiones.
const POR_NOMBRE = [
  ['entreno', /entren|cardio|gym|gimnas|correr|running|deporte|yoga|natacion|pesas|futbol|tenis|padel|crossfit/],
  ['rutina', /rutina|activacion|desactivacion|ritual|meditacion/],
  ['shallow', /almuerzo|comida|cena|desayuno|merienda/],
];
export function claseTipo(type) {
  const n = norm(type?.nombre);
  if (n.includes('shallow')) return 'shallow';
  if (n.includes('creativ')) return 'creativo';
  if (n.includes('deep')) return 'deep';
  return 'otro';
}
export const claseSesion = (s, typeById = {}) => claseTipo(typeById[s.type_id ?? s.tasks?.[0]?.type_id]);
export function claseBloque(b, sessions = [], typeById = {}) {
  const n = norm(b.nombre);
  for (const [k, re] of POR_NOMBRE) if (re.test(n)) return k;
  const cuenta = {};
  for (const s of sessions) if (s.block_id === b.id) cuenta[claseSesion(s, typeById)] = (cuenta[claseSesion(s, typeById)] || 0) + 1;
  const [mas] = Object.entries(cuenta).sort((x, y) => y[1] - x[1]);
  return mas ? mas[0] : 'evento';
}
