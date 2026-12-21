// Prioridades: lectura de la lista pegada y cálculo del orden. Funciones puras (sin React ni red).

export const norm = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

const FIJO = /^(eventos?|rutinas?|obligatori[ao]s?|fijos?|reuniones|compromisos)\b/;
const DIAS = ['lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado', 'domingo'];

/** "Miércoles 13hs TEDx" → { titulo: 'TEDx', dia: 2, inicio: 780 } (dia: 0 = lunes). */
export function parseCuando(texto) {
  const m = texto.match(/^(lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo)\s*,?\s+(a\s+las?\s+)?(\d{1,2})(?:[:.](\d{2}))?\s*(horas|hs|h)?\.?(?=\s|$|[-–:,])[\s\-–:,]*(.*)$/i);
  // "Miércoles 3 variaciones" no es una hora: hace falta "hs", los minutos o "a las".
  if (!m || !(m[2] || m[4] || m[5])) return null;
  const h = Number(m[3]);
  const min = Number(m[4] || 0);
  if (h > 23 || min > 59) return null;
  return { titulo: m[6].trim() || texto.trim(), dia: DIAS.indexOf(norm(m[1])), inicio: h * 60 + min };
}

/** Convierte el texto pegado en grupos → tareas → notas (viñetas indentadas). */
export function parseLista(texto) {
  const lineas = texto.replace(/\r/g, '').replace(/\u00a0/g, ' ').split('\n').filter((l) => l.trim());
  const VINETA = /^(\s*)(?:[*\-•–◦▪+]|\d+[.)])\s+(?:\[[ xX]?\]\s*)?(.*)$/;
  const hayVinetas = lineas.some((l) => VINETA.test(l));
  const grupos = [];
  let g = null;
  let base = null;
  const abrir = (nombre) => {
    base = null;
    g = grupos.find((x) => norm(x.nombre) === norm(nombre));
    if (!g) { g = { nombre, fijo: FIJO.test(norm(nombre)), tareas: [] }; grupos.push(g); }
  };
  for (const linea of lineas) {
    const v = linea.match(VINETA);
    const limpio = (v ? v[2] : linea).replace(/^#+\s*/, '').replace(/\*\*/g, '').trim();
    if (!limpio) continue;
    const titulo = v ? false : hayVinetas || /:$/.test(limpio) || /^\s*#/.test(linea);
    if (titulo) { abrir(limpio.replace(/:\s*$/, '')); continue; }
    if (!g) abrir('Tareas');
    const sangria = v ? v[1].replace(/\t/g, '    ').length : 0;
    if (base === null) base = sangria;
    if (sangria > base && g.tareas.length) { g.tareas[g.tareas.length - 1].notas.push(limpio); continue; }
    const cuando = parseCuando(limpio);
    g.tareas.push({ titulo: (cuando?.titulo ?? limpio).slice(0, 200), notas: [], dia: cuando?.dia ?? null, inicio: cuando?.inicio ?? null });
  }
  return grupos.filter((x) => x.tareas.length);
}

/** Partes de un ítem que mezcla varias tareas: sus notas o lo separado por comas fuera de paréntesis. */
export function partes(item) {
  if (item.notas?.length) return item.notas.map((n) => `${item.titulo}: ${n}`);
  const out = [''];
  let nivel = 0;
  for (const c of item.titulo) {
    if (c === '(') nivel += 1;
    if (c === ')') nivel = Math.max(0, nivel - 1);
    if (nivel === 0 && (c === ',' || c === ';')) out.push('');
    else out[out.length - 1] += c;
  }
  const limpio = out.map((s) => s.trim().replace(/\.$/, '')).filter(Boolean);
  return limpio.length > 1 ? limpio : [];
}

const ok = (n) => typeof n === 'number' && Number.isFinite(n) && n > 0;
const EPS = 1e-9;

/**
 * Pasos de una tarea a partir de sus TOTALES (horas y puntos de cada nivel).
 * mvp: de nada a MVP · subir: lo que agrega pasar de MVP a Max · todo: Max directo (todo o nada).
 */
export function pasos(item) {
  const { mvp_h: mh, mvp_p: mp, max_h: xh, max_p: xp } = item;
  const mvp = ok(mh) && ok(mp);
  const max = ok(xh) && ok(xp);
  const mk = (tipo, puntos, horas) => ({ item_id: item.id, tipo, puntos, horas, ratio: puntos / horas });
  if (!mvp && !max) return { pasos: [] };
  if (!mvp) return { pasos: [mk('todo', xp, xh)] };
  if (!max) return { pasos: [mk('mvp', mp, mh)] };
  const dp = xp - mp;
  const dh = xh - mh;
  if (dp <= 0) return { pasos: [mk('mvp', mp, mh)], aviso: 'El Max no suma puntos sobre el MVP.' };
  if (dh <= 0) return { pasos: [mk('todo', xp, xh)], aviso: 'El Max lleva las mismas horas o menos que el MVP.' };
  if (dp / dh > mp / mh + EPS) return { pasos: [mk('todo', xp, xh)] };
  return { pasos: [mk('mvp', mp, mh), mk('subir', dp, dh)] };
}

/** Horas de una tarea ya decidida (las del nivel elegido), o null si no se cargaron. */
export const horasDecididas = (i) => {
  const h = i.decision === 'max' ? i.max_h : i.mvp_h;
  return ok(h) ? h : null;
};

/**
 * Las tareas ya decididas (MVP o Max marcados a mano) entran primero, con sus horas.
 * El resto de los pasos se ordena por puntos por hora y llena las horas que quedan (null = sin corte).
 */
export function calcular(items, horas) {
  const tope = ok(horas) ? horas : Infinity;
  const puntuables = items.filter((i) => !i.fijo);
  const activos = puntuables.filter((i) => !i.nada);
  const decididas = activos.filter((i) => i.decision === 'mvp' || i.decision === 'max')
    .map((i) => ({ item_id: i.id, tipo: i.decision, horas: horasDecididas(i) }));
  const yaDecidida = new Set(decididas.map((d) => d.item_id));
  const orden = { todo: 0, mvp: 0, subir: 1 };
  const filas = activos.filter((i) => !yaDecidida.has(i.id)).flatMap((i) => pasos(i).pasos)
    .sort((a, b) => (Math.abs(b.ratio - a.ratio) > EPS ? b.ratio - a.ratio : orden[a.tipo] - orden[b.tipo] || a.horas - b.horas));
  const nivel = Object.fromEntries(puntuables.map((i) => [i.id, 'nada']));
  const plan = {};
  let usadas = 0;
  for (const d of decididas) {
    nivel[d.item_id] = d.tipo;
    if (d.horas) { plan[d.item_id] = d.horas; usadas += d.horas; }
  }
  const decididasHoras = usadas;
  for (const f of filas) {
    const previo = f.tipo !== 'subir' || nivel[f.item_id] === 'mvp';
    f.entra = previo && usadas + f.horas <= tope + EPS;
    if (f.entra) {
      usadas += f.horas;
      nivel[f.item_id] = f.tipo === 'mvp' ? 'mvp' : 'max';
      plan[f.item_id] = (plan[f.item_id] || 0) + f.horas;
    } else f.faltan = f.horas - (tope - usadas);
    f.acumulado = usadas;
  }
  return {
    filas, nivel, plan, usadas, decididas, decididasHoras,
    excedidas: decididasHoras > tope + EPS,
    puntos: filas.filter((f) => f.entra).reduce((s, f) => s + f.puntos, 0),
    sinPuntuar: activos.filter((i) => !yaDecidida.has(i.id) && !pasos(i).pasos.length).map((i) => i.id),
  };
}

export const hhmm = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
export const fmtN = (n) => Number(n.toFixed(n < 10 ? 1 : 0)).toLocaleString('es-AR');
export const fmtH = (h) => `${Number(h.toFixed(2)).toLocaleString('es-AR')} h`;
/** "1,5" → 1.5 · vacío o inválido → null */
export const leerNum = (v) => {
  const n = Number(String(v ?? '').trim().replace(',', '.'));
  return String(v ?? '').trim() && Number.isFinite(n) && n >= 0 ? n : null;
};
