#!/usr/bin/env node
// Control desde el chat: opera una cuenta con las mismas reglas que la app (mismas validaciones y servicios).
// Se corre en el servidor con dw-server.sh, que carga las variables de la API en marcha y la cuenta (DW_USER).
//
//   dw semana [fecha]            la semana con horarios, bloques, sesiones y tareas
//   dw tareas [texto] [--semana] tareas pendientes (filtradas por texto o solo las de esta semana)
//   dw orden [horas]             el orden de la bandeja (puntos por hora) con un tope de horas
//   dw generica                  la semana genérica guardada
//   dw lote '<json>'             varias operaciones de una vez (o el JSON por la entrada estándar)
//
// Operaciones de lote (una lista de objetos, se ejecutan en orden; si una falla, sigue con las demás):
//   {op:'tarea', titulo, lista?, categoria?, tipo?, estimado_min?, semana?, fija?, decision?, notas?, criterio?}
//   {op:'editar', id, ...campos}            {op:'completar', id, min?}        {op:'borrar-tarea', id}
//   {op:'sesion', fecha, hora?, min?, descanso?, cantidad?, bloque?, plantilla?, tipo?, tareas?:[id]}
//   {op:'mover', id, fecha?, hora?}         hora: '10:30' fija la hora; null la suelta
//   {op:'editar-sesion', id, ...campos}     {op:'asignar', tarea, sesiones:[id]}   {op:'quitar', sesion, tarea?}
//   {op:'bloque', fecha, nombre, desde?, hasta?, sesiones?, unico?}   {op:'editar-bloque', id, nombre?, fecha?, desde?, hasta?}
//   {op:'borrar', sesiones?:[id], bloques?:[id]}   {op:'pegar', blocks, sessions}   {op:'pasar', semana?, horas?}
//   {op:'ajustes', ...campos}
//   {op:'generica', dias:{lunes:[{nombre, desde, hasta, sesiones?, tipo?, descanso?, plantilla?}], ...}, auto?, saltar?:['esta','proxima']}
//     arma la semana genérica de cero. sesiones: cantidad (de la duración por defecto) o lista de minutos ([60,60,90]);
//     sin sesiones es un evento. saltar marca semanas como ya copiadas, para que la genérica no se meta en ellas.
// Fechas: 'hoy', 'mañana', 'lunes'…'domingo' (el próximo, hoy incluido), '24/12' o '2026-12-24'.
import { createDb } from '../src/db/knex.js';
import { clock } from '../src/lib/clock.js';
import { addDays, localDate, mondayOf } from '../src/lib/dates.js';
import * as S from '../src/validators/schemas.js';
import * as agenda from '../src/services/agenda.service.js';
import * as blocks from '../src/services/blocks.service.js';
import * as catalog from '../src/services/catalog.service.js';
import * as sessions from '../src/services/sessions.service.js';
import * as stats from '../src/services/stats.service.js';
import { templatesRepo, typesRepo } from '../src/repositories/catalog.repo.js';
import { genericRepo } from '../src/repositories/blocks.repo.js';
import { MAX_SESSIONS_PER_DAY } from '../src/services/sessions.service.js';
import { usersRepo } from '../src/repositories/users.repo.js';
import { horario } from '../../frontend/src/agenda.js';
import { calcular } from '../../frontend/src/priorities.js';
import { predecir } from '../../frontend/src/prediction.js';
import { norm } from '../../frontend/src/lib-puro.js';

const DIAS = ['lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado', 'domingo'];
const CORTO = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];
const hm = (m) => (m == null ? '' : `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
const dur = (min) => (min >= 60 ? `${Math.floor(min / 60)} h${min % 60 ? ` ${Math.round(min % 60)} min` : ''}` : `${Math.round(min)} min`);
const dm = (f) => `${f.slice(8, 10)}/${f.slice(5, 7)}`;

const userId = Number(process.env.DW_USER);
if (!userId) { console.error('Falta DW_USER (el id de la cuenta).'); process.exit(1); }
const db = createDb();
const user = await usersRepo.findById(db, userId);
if (!user) { console.error('No existe esa cuenta.'); process.exit(1); }
process.env.TZ = user.timezone; // las horas de inicio reales se leen en la zona de la cuenta
const hoy = localDate(clock.now(), user.timezone);
const [types, templates] = await Promise.all([typesRepo.list(db, userId), templatesRepo.list(db, userId)]);

function fecha(v) {
  if (v == null || v === '') return hoy;
  const n = norm(v).replace(/^(el|este|esta) /, '');
  if (n === 'hoy') return hoy;
  if (n === 'manana') return addDays(hoy, 1);
  if (n === 'ayer') return addDays(hoy, -1);
  const i = DIAS.indexOf(n);
  if (i >= 0) { const d = addDays(mondayOf(hoy), i); return d < hoy ? addDays(d, 7) : d; }
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  const m = String(v).match(/^(\d{1,2})\/(\d{1,2})$/);
  if (m) {
    let d = `${hoy.slice(0, 4)}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    if (d < addDays(hoy, -180)) d = `${Number(hoy.slice(0, 4)) + 1}${d.slice(4)}`;
    return d;
  }
  throw new Error(`No entiendo la fecha «${v}».`);
}
const semanaDe = (v) => (v == null || norm(v) === 'esta' ? mondayOf(hoy) : norm(v) === 'proxima' ? addDays(mondayOf(hoy), 7) : mondayOf(fecha(v)));
function minutos(v) {
  if (v === null) return null;
  if (v === undefined || v === '') return undefined;
  if (typeof v === 'number') return v;
  const m = String(v).match(/^(\d{1,2})(?:[:.h](\d{2}))?\s*(hs|h)?$/i);
  if (!m || Number(m[1]) > 23 || Number(m[2] || 0) > 59) throw new Error(`No entiendo la hora «${v}».`);
  return Number(m[1]) * 60 + Number(m[2] || 0);
}
function porNombre(lista, v, que) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return v;
  const x = lista.find((t) => norm(t.nombre) === norm(v)) || lista.find((t) => norm(t.nombre).includes(norm(v)));
  if (!x) throw new Error(`No hay ${que} «${v}». Hay: ${lista.map((t) => t.nombre).join(', ')}.`);
  return x.id;
}
const tipo = (v) => porNombre(types, v, 'un tipo');
const plantilla = (v) => porNombre(templates, v, 'una plantilla');
const sinUndef = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

/** Campos de tarea del lote → los de la API ('tipo' por nombre, 'semana' como 'esta'/'proxima'/fecha). */
function campos({ op, id, tipo: t, semana, ...resto }) {
  const out = { ...resto };
  if (t !== undefined) out.type_id = tipo(t);
  if (semana !== undefined) out.semana = semana === null ? null : semanaDe(semana);
  return out;
}

async function semana(arg) {
  const w = await sessions.getWeek(db, userId, arg ? fecha(arg) : hoy);
  const typeById = Object.fromEntries(types.map((t) => [t.id, t]));
  console.log(`Semana del ${dm(w.monday)} al ${dm(addDays(w.monday, 6))} · hoy ${dm(w.today)} · el día arranca ${hm(user.dia_inicio)}`);
  w.days.forEach((d, i) => {
    const h = horario(d, { diaInicio: user.dia_inicio });
    const filas = [];
    for (const b of d.blocks) {
      const vacio = !d.sessions.some((s) => s.block_id === b.id);
      filas.push([b.inicio ?? -1, `${b.inicio == null ? 'sin hora   ' : `${hm(b.inicio)}–${hm(b.inicio + (b.dur_min || 60))}`}  ${vacio ? 'evento' : 'bloque'} «${b.nombre}» [b${b.id}]${b.hecho ? ' ✓' : ''}`]);
    }
    const orden = d.sessions.filter((s) => h[s.id]).sort((a, b) => h[a.id].inicio - h[b.id].inicio);
    orden.forEach((s, n) => {
      const x = h[s.id];
      const tareas = s.tasks.map((t) => `${t.titulo} (#${t.id})`).join(' + ') || typeById[s.type_id]?.nombre || 'sin tarea';
      const estado = s.estado === 'planificada' ? '' : s.estado === 'cerrada' ? ` · hecha ${dur(s.real_min)}` : ` · ${s.estado}`;
      const notas = [x.fija && s.estado === 'planificada' ? 'fija' : '', x.fuera ? 'no entra en su bloque' : '', s.block_id ? `en b${s.block_id}` : ''].filter(Boolean).join(', ');
      filas.push([x.inicio, `${hm(x.inicio)}–${hm(x.fin)}  S${n + 1} [s${s.id}] ${s.sin_limite ? 'sin límite' : `${s.work_min_plan}/${s.break_min_plan}`} · ${tareas}${estado}${notas ? ` (${notas})` : ''}`]);
    });
    console.log(`\n${CORTO[i]} ${dm(d.fecha)}${d.fecha === w.today ? ' · hoy' : ''}`);
    if (!filas.length) console.log('  (vacío)');
    for (const [, txt] of filas.sort((a, b) => a[0] - b[0])) console.log(`  ${txt}`);
  });
}

async function tareas(args) {
  const soloSemana = args.includes('--semana');
  const texto = args.filter((a) => !a.startsWith('--')).join(' ');
  const pred = await stats.prediccion(db, userId);
  const lunes = mondayOf(hoy);
  let list = await catalog.listTasks(db, userId, { estado: 'pendiente' });
  if (soloSemana) list = list.filter((t) => t.semana === lunes);
  if (texto) list = list.filter((t) => norm(`${t.titulo} ${t.lista || ''} ${t.categoria || ''}`).includes(norm(texto)));
  const typeById = Object.fromEntries(types.map((t) => [t.id, t]));
  for (const t of list) {
    const p = predecir(t, pred);
    const partes = [
      t.lista, typeById[t.type_id]?.nombre,
      t.semana ? `semana ${dm(t.semana)}${t.nivel ? ` (${t.nivel === 'max' ? 'Max' : 'MVP'})` : ''}` : null,
      t.decision ? `decidida ${t.decision === 'max' ? 'Max' : 'MVP'}` : null,
      t.fija ? 'fija' : null, t.wicked ? 'wicked' : p ? `≈ ${dur(p.min)}` : null,
      t.hecho_min ? `hecho ${dur(t.hecho_min)}` : null, t.agendado_min ? `agendado ${dur(t.agendado_min)}` : null,
    ].filter(Boolean);
    console.log(`#${t.id} ${t.titulo}${partes.length ? ` · ${partes.join(' · ')}` : ''}`);
  }
  console.log(`(${list.length} pendientes${soloSemana ? ' de esta semana' : ''}${texto ? ` con «${texto}»` : ''})`);
}

async function calcularOrden(horas) {
  const pend = await catalog.listTasks(db, userId, { estado: 'pendiente' });
  return { pend, r: calcular(pend.map((t) => ({ ...t, fijo: t.fija })), horas ? Number(horas) : null) };
}

async function orden(horas) {
  const { pend, r } = await calcularOrden(horas);
  const byId = Object.fromEntries(pend.map((t) => [t.id, t]));
  console.log(`Tope: ${horas ? `${horas} h` : 'sin tope'} · usadas ${Number(r.usadas.toFixed(2))} h · ${Math.round(r.puntos)} puntos`);
  for (const d of r.decididas) console.log(`  decidida ${d.tipo.toUpperCase()}  #${d.item_id} ${byId[d.item_id].titulo}${d.horas ? ` · ${d.horas} h` : ' · sin horas'}`);
  for (const f of r.filas) console.log(`  ${f.entra ? 'entra' : 'afuera'} ${f.tipo.padEnd(5)} #${f.item_id} ${byId[f.item_id].titulo} · ${f.horas} h · ${Number(f.ratio.toFixed(2))} pts/h`);
  if (r.sinPuntuar.length) console.log(`  sin puntuar: ${r.sinPuntuar.length}`);
}

async function verGenerica() {
  const g = await genericRepo.get(db, userId);
  if (!g) { console.log('No hay semana genérica.'); return; }
  const typeById = Object.fromEntries(types.map((t) => [t.id, t.nombre]));
  console.log(`Semana genérica · se copia sola: ${g.auto ? 'sí' : 'no'}`);
  g.dias.forEach((d, i) => {
    console.log(`\n${CORTO[i]}`);
    if (!d.bloques.length && !d.sueltas.length) console.log('  (vacío)');
    for (const b of d.bloques) {
      const ses = b.sesiones.length ? ` · ${b.sesiones.length} × ${[...new Set(b.sesiones.map((s) => `${typeById[s.type_id] || 'sesión'} ${s.work_min_plan}/${s.break_min_plan}`))].join(', ')}` : ' · evento';
      console.log(`  ${b.inicio == null ? 'sin hora' : `${hm(b.inicio)}–${hm(b.inicio + (b.dur_min || 60))}`}  «${b.nombre}»${ses}`);
    }
    for (const s of d.sueltas) console.log(`  suelta · ${typeById[s.type_id] || 'sesión'} ${s.work_min_plan}/${s.break_min_plan}`);
  });
}

const OPS = {
  async tarea(o) {
    const t = await catalog.createTask(db, userId, S.tasks.create.parse(campos(o)));
    return `tarea #${t.id} «${t.titulo}»`;
  },
  async editar(o) {
    const t = await catalog.updateTask(db, userId, o.id, S.tasks.update.parse(campos(o)));
    return `tarea #${t.id} «${t.titulo}» editada`;
  },
  async completar({ id, min }) {
    let t = await catalog.updateTask(db, userId, id, { estado: 'completada' });
    if (min) t = await catalog.updateTask(db, userId, id, { extra_min: Math.round((t.extra_min || 0) + Number(min)) });
    return `tarea #${t.id} «${t.titulo}» completada${min ? ` (+${min} min hechos)` : ''}`;
  },
  async 'borrar-tarea'({ id }) {
    await catalog.deleteTask(db, userId, id);
    return `tarea #${id} borrada`;
  },
  async sesion(o) {
    const f = fecha(o.fecha);
    const body = S.sessions.create.parse(sinUndef({
      fecha: f, hora: minutos(o.hora) ?? null, cantidad: o.cantidad, sin_limite: o.sin_limite, type_id: tipo(o.tipo),
      template_id: o.plantilla === null ? null : plantilla(o.plantilla) ?? templates[0]?.id ?? null,
      block_id: typeof o.bloque === 'string' ? (await sessions.getWeek(db, userId, f)).days.find((d) => d.fecha === f).blocks.find((b) => norm(b.nombre) === norm(o.bloque))?.id ?? null : o.bloque,
      work_min_plan: o.min, break_min_plan: o.descanso,
    }));
    const creadas = await sessions.createSessions(db, userId, body);
    for (const id of o.tareas || []) await sessions.assignTask(db, userId, creadas[0].id, { task_id: id });
    return `${creadas.length === 1 ? 'sesión' : `${creadas.length} sesiones`} ${creadas.map((s) => `s${s.id}`).join(', ')} el ${dm(f)}${body.hora != null ? ` a las ${hm(body.hora)}` : ''}${o.tareas?.length ? ` con ${o.tareas.map((x) => `#${x}`).join(', ')}` : ''}`;
  },
  async mover({ id, fecha: f, hora }) {
    const patch = sinUndef({ fecha: f ? fecha(f) : undefined, hora: minutos(hora) });
    const s = await sessions.updateSession(db, userId, id, S.sessions.update.parse(patch));
    return `s${s.id} → ${dm(s.fecha)}${s.hora != null ? ` ${hm(s.hora)} (fija)` : ' (se acomoda sola)'}`;
  },
  async 'editar-sesion'({ op, id, ...resto }) {
    const s = await sessions.updateSession(db, userId, id, S.sessions.update.parse(resto));
    return `s${s.id} editada`;
  },
  async asignar({ tarea, sesiones: ids, desde }) {
    const r = await agenda.assignMany(db, userId, S.agenda.assign.parse({ task_id: tarea, session_ids: ids, from_session_id: desde }));
    return `#${tarea} en ${r.sesiones} ${r.sesiones === 1 ? 'sesión' : 'sesiones'}`;
  },
  async quitar({ sesion, tarea }) {
    await sessions.unassignTask(db, userId, sesion, tarea);
    return `s${sesion} sin ${tarea ? `#${tarea}` : 'tareas'}`;
  },
  async bloque(o) {
    const inicio = minutos(o.desde) ?? null;
    const fin = minutos(o.hasta);
    const body = S.blocks.create.parse(sinUndef({
      fecha: fecha(o.fecha), nombre: o.nombre, inicio, dur_min: inicio != null && fin != null ? (fin - inicio + 1440) % 1440 : o.dur_min,
      sesiones: o.sesiones, unico: o.unico ?? true, template_id: plantilla(o.plantilla) ?? templates[0]?.id ?? null, type_id: tipo(o.tipo),
    }));
    const b = await blocks.createBlock(db, userId, body);
    return `${body.sesiones ? 'bloque' : 'evento'} «${b.nombre}» [b${b.id}] el ${dm(b.fecha)}${b.inicio != null ? ` ${hm(b.inicio)}–${hm(b.inicio + (b.dur_min || 60))}` : ''}`;
  },
  async 'editar-bloque'(o) {
    const inicio = minutos(o.desde);
    const fin = minutos(o.hasta);
    const patch = sinUndef({ nombre: o.nombre, fecha: o.fecha ? fecha(o.fecha) : undefined, inicio, hecho: o.hecho, unico: o.unico,
      dur_min: inicio != null && fin != null ? (fin - inicio + 1440) % 1440 : o.dur_min });
    const b = await blocks.updateBlock(db, userId, o.id, S.blocks.update.parse(patch));
    return `b${b.id} «${b.nombre}» editado`;
  },
  async borrar({ sesiones: s = [], bloques: b = [] }) {
    const r = await agenda.removeMany(db, userId, S.agenda.remove.parse({ session_ids: s, block_ids: b }));
    return `borradas ${r.sesiones} sesiones y ${r.bloques} bloques${r.sueltas ? ` (${r.sueltas} quedaron sueltas)` : ''}`;
  },
  async pegar({ op, ...body }) {
    const r = await agenda.paste(db, userId, S.agenda.paste.parse(body));
    return `pegadas ${r.sesiones.length} sesiones (${r.sesiones.map((x) => `s${x}`).join(', ')}) y ${r.bloques.length} bloques`;
  },
  async pasar({ semana: sem, horas }) {
    const { pend, r } = await calcularOrden(horas);
    const elegidas = pend.filter((t) => r.nivel[t.id] === 'max' || r.nivel[t.id] === 'mvp');
    const lunes = semanaDe(sem);
    await catalog.planWeek(db, userId, S.tasks.plan.parse({
      semana: lunes,
      tasks: [
        ...elegidas.map((t) => ({ id: t.id, nivel: r.nivel[t.id], ...(t.wicked || !r.plan[t.id] ? {} : { estimado_min: Math.min(60000, Math.max(1, Math.round(r.plan[t.id] * 60))) }) })),
        ...pend.filter((t) => t.fija).map((t) => ({ id: t.id, nivel: null })),
      ],
    }));
    return `pasadas ${elegidas.length} tareas a la semana del ${dm(lunes)}`;
  },
  async generica({ dias, auto = true, saltar = [] }) {
    const DIAS_KEY = DIAS.map((d) => d);
    const claves = Object.keys(dias || {}).map(norm);
    const raras = claves.filter((k) => !DIAS_KEY.includes(k));
    if (raras.length) throw new Error(`Días que no entiendo: ${raras.join(', ')}.`);
    const plantillaDe = (typeId, nombre) => (nombre !== undefined ? plantilla(nombre) : templates.find((t) => t.type_id === typeId && !t.archivada)?.id ?? null);
    const tpl = (id) => templates.find((t) => t.id === id);
    const semana = DIAS.map((d) => {
      const items = Object.entries(dias).find(([k]) => norm(k) === d)?.[1] || [];
      const bloques = items.map((b) => {
        const inicio = minutos(b.desde);
        const fin = minutos(b.hasta);
        if (inicio == null || fin == null) throw new Error(`«${b.nombre}» (${d}) necesita desde y hasta.`);
        if (!b.nombre || String(b.nombre).length > 80) throw new Error(`Falta el nombre o es muy largo (${d}).`);
        const type_id = tipo(b.tipo ?? 'deep');
        const template_id = plantillaDe(type_id, b.plantilla);
        const t = tpl(template_id);
        const largos = Array.isArray(b.sesiones) ? b.sesiones : Array(Number(b.sesiones || 0)).fill(t?.work_min ?? user.work_min);
        const descanso = b.descanso ?? t?.break_min ?? user.break_min;
        return {
          nombre: String(b.nombre), inicio, dur_min: (fin - inicio + 1440) % 1440,
          sesiones: largos.map((m) => ({ template_id, type_id, work_min_plan: Number(m), break_min_plan: descanso, sin_limite: false, hora: null })),
        };
      });
      const n = bloques.reduce((a, b) => a + b.sesiones.length, 0);
      if (n > MAX_SESSIONS_PER_DAY) throw new Error(`El ${d} tiene ${n} sesiones y el máximo es ${MAX_SESSIONS_PER_DAY}.`);
      return { bloques: bloques.sort((a, b) => a.inicio - b.inicio), sueltas: [] };
    });
    await db.transaction(async (trx) => {
      await genericRepo.save(trx, userId, { dias: semana, auto: Boolean(auto) });
      for (const sem of saltar) await genericRepo.markApplied(trx, userId, semanaDe(sem));
    });
    const total = semana.reduce((a, d) => a + d.bloques.reduce((x, b) => x + b.sesiones.length, 0), 0);
    return `semana genérica guardada: ${semana.reduce((a, d) => a + d.bloques.length, 0)} bloques y eventos, ${total} sesiones${saltar.length ? ` (no se copia en: ${saltar.map((x) => dm(semanaDe(x))).join(', ')})` : ''}`;
  },
  async ajustes({ op, ...resto }) {
    if (resto.dia_inicio !== undefined) resto.dia_inicio = minutos(resto.dia_inicio);
    const u = await catalog.updateSettings(db, userId, S.settings.partial().parse(resto));
    return `ajustes: ${Object.keys(resto).map((k) => `${k}=${u[k]}`).join(', ')}`;
  },
};

async function lote(texto) {
  let ops;
  try { ops = JSON.parse(texto); } catch (e) { throw new Error(`El lote no es JSON válido: ${e.message}`); }
  if (!Array.isArray(ops)) ops = [ops];
  let fallas = 0;
  for (const [i, o] of ops.entries()) {
    const fn = OPS[o.op];
    try {
      if (!fn) throw new Error(`No existe la operación «${o.op}». Hay: ${Object.keys(OPS).join(', ')}.`);
      console.log(`✓ ${await fn(o)}`);
    } catch (e) {
      fallas += 1;
      const detalle = e.issues ? e.issues.map((x) => `${x.path.join('.')}: ${x.message}`).join('; ') : e.message;
      console.log(`✗ ${i + 1} (${o.op}): ${detalle}`);
    }
  }
  if (fallas) process.exitCode = 2;
}

const leerEntrada = () => new Promise((res) => { let t = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', (c) => { t += c; }); process.stdin.on('end', () => res(t)); });

const [cmd, ...args] = process.argv.slice(2);
try {
  if (cmd === 'semana') await semana(args[0]);
  else if (cmd === 'tareas') await tareas(args);
  else if (cmd === 'orden') await orden(args[0]);
  else if (cmd === 'generica') await verGenerica();
  else if (cmd === 'lote') await lote(args.length ? args.join(' ') : await leerEntrada());
  else console.log('Comandos: semana [fecha] · tareas [texto] [--semana] · orden [horas] · generica · lote \'<json>\' (ver el encabezado de dw.js)');
} catch (e) {
  console.error(`Error: ${e.message}`);
  process.exitCode = 1;
} finally {
  await db.destroy();
}
