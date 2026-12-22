// Deshacer y rehacer en el calendario.
// Cada cambio guarda cómo estaban y cómo quedaron las sesiones y los bloques que tocó (una «foto» antes y otra después).
// Deshacer lleva esas cosas a como estaban; rehacer, a como quedaron. Lo que se borra se vuelve a crear con otro id:
// los alias anotan el id nuevo para que los pasos más viejos de la pila sigan apuntando a lo correcto.

export const CAMPOS_S = ['fecha', 'hora', 'block_id', 'work_min_plan', 'break_min_plan', 'sin_limite', 'type_id', 'template_id'];
export const CAMPOS_B = ['fecha', 'nombre', 'inicio', 'dur_min', 'unico', 'hecho'];

const tomar = (x, campos) => Object.fromEntries(campos.map((k) => [k, x[k] ?? null]));
const ordenadas = (ids) => [...(ids || [])].map(Number).sort((a, b) => a - b);

export function fotoSesion(x) {
  return { id: x.id, estado: x.estado, task_ids: ordenadas(x.task_ids || (x.tasks || []).map((t) => t.id)), ...tomar(x, CAMPOS_S) };
}

/** Foto de unos días: sesiones y bloques por id. */
export function foto(days) {
  const s = {};
  const b = {};
  for (const d of days) {
    for (const x of d.sessions) s[x.id] = fotoSesion(x);
    for (const x of d.blocks) b[x.id] = { id: x.id, ...tomar(x, CAMPOS_B) };
  }
  return { s, b };
}

const igualS = (a, d) => CAMPOS_S.every((k) => a[k] === d[k]) && a.task_ids.join() === d.task_ids.join();
const igualB = (a, d) => CAMPOS_B.every((k) => a[k] === d[k]);

/** Lo que cambió entre dos fotos: por id, el par [antes, después] (null = no existía). Null si no cambió nada. */
export function cambio(antes, despues) {
  const out = { s: {}, b: {} };
  for (const [tipo, igual] of [['s', igualS], ['b', igualB]]) {
    const ids = new Set([...Object.keys(antes[tipo]), ...Object.keys(despues[tipo])]);
    for (const id of ids) {
      const a = antes[tipo][id] ?? null;
      const d = despues[tipo][id] ?? null;
      if (a && d && igual(a, d)) continue;
      out[tipo][id] = [a, d];
    }
  }
  return Object.keys(out.s).length || Object.keys(out.b).length ? out : null;
}

/** Id vigente de algo que pudo haberse vuelto a crear. */
export function real(alias, tipo, id) {
  let x = Number(id);
  const vistos = new Set();
  while (alias[tipo][x] && !vistos.has(x)) { vistos.add(x); x = alias[tipo][x]; }
  return x;
}

/**
 * Los pedidos a la API que llevan lo cambiado hacia un lado: hacia = 0 (como estaba) o 1 (como quedó).
 * Devuelve una lista de pasos; cada paso es { tipo, ... } y lo ejecuta `aplicar`.
 */
export function plan(c, hacia) {
  const crearB = [];
  const crearS = [];
  const editarS = [];
  const editarB = [];
  const borrarS = [];
  const borrarB = [];
  for (const [id, par] of Object.entries(c.b)) {
    const obj = par[hacia];
    const act = par[1 - hacia];
    if (obj && !act) crearB.push(obj);
    else if (!obj && act) borrarB.push(Number(id));
    else {
      const patch = {};
      for (const k of CAMPOS_B) if (obj[k] !== act[k]) patch[k] = obj[k];
      editarB.push({ id: Number(id), patch });
    }
  }
  for (const [id, par] of Object.entries(c.s)) {
    const obj = par[hacia];
    const act = par[1 - hacia];
    if (obj && !act) crearS.push(obj);
    else if (!obj && act) borrarS.push(Number(id));
    else {
      const patch = {};
      for (const k of CAMPOS_S) if (obj[k] !== act[k]) patch[k] = obj[k];
      editarS.push({
        id: Number(id), patch,
        sumar: obj.task_ids.filter((t) => !act.task_ids.includes(t)),
        sacar: act.task_ids.filter((t) => !obj.task_ids.includes(t)),
      });
    }
  }
  return { crearB, crearS, editarS, editarB, borrarS, borrarB };
}

/** Ejecuta un plan con la API. Anota en `alias` los ids nuevos de lo que se vuelve a crear. */
export async function aplicar(p, api, alias) {
  const rb = (id) => (id == null ? null : real(alias, 'b', id));
  const rs = (id) => real(alias, 's', id);
  const nuevosB = new Set(p.crearB.map((b) => b.id));
  if (p.crearB.length || p.crearS.length) {
    const body = {
      blocks: p.crearB.map((b, i) => ({ ref: i + 1, fecha: b.fecha, nombre: b.nombre, inicio: b.inicio, dur_min: b.dur_min, unico: Boolean(b.unico) })),
      sessions: p.crearS.map((s) => {
        const ref = nuevosB.has(s.block_id) ? p.crearB.findIndex((b) => b.id === s.block_id) + 1 : null;
        return {
          fecha: s.fecha, block_ref: ref, block_id: ref ? null : rb(s.block_id), template_id: s.template_id, type_id: s.type_id,
          work_min_plan: s.work_min_plan, break_min_plan: s.break_min_plan, sin_limite: Boolean(s.sin_limite), hora: s.hora, task_ids: s.task_ids,
        };
      }),
    };
    const r = await api.post('/agenda/paste', body);
    p.crearB.forEach((b, i) => { alias.b[b.id] = r.bloques[i]; });
    p.crearS.forEach((s, i) => { alias.s[s.id] = r.sesiones[i]; });
    // Un bloque que quedó marcado como hecho vuelve hecho.
    for (const b of p.crearB) if (b.hecho) await api.patch(`/blocks/${rb(b.id)}`, { hecho: true });
  }
  for (const e of p.editarB) if (Object.keys(e.patch).length) await api.patch(`/blocks/${rb(e.id)}`, e.patch);
  for (const e of p.editarS) {
    const patch = { ...e.patch };
    if ('block_id' in patch) patch.block_id = rb(patch.block_id);
    if (Object.keys(patch).length) await api.patch(`/sessions/${rs(e.id)}`, patch);
    for (const t of e.sumar) await api.put(`/sessions/${rs(e.id)}/task`, { task_id: t });
    for (const t of e.sacar) await api.del(`/sessions/${rs(e.id)}/tasks/${t}`);
  }
  if (p.borrarS.length || p.borrarB.length) {
    await api.post('/agenda/delete', { session_ids: p.borrarS.map(rs), block_ids: p.borrarB.map(rb) });
  }
}

/** Mondays (lunes) de las fechas que toca un cambio: para traer esas semanas además de la visible. */
export function semanasDe(c, mondayOf) {
  const fechas = [...Object.values(c.s), ...Object.values(c.b)].flatMap(([a, d]) => [a?.fecha, d?.fecha]).filter(Boolean);
  return [...new Set(fechas.map(mondayOf))];
}
