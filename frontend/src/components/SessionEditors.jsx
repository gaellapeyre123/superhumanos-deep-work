import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { fmtDay, fromTime, todayStr, toTime } from '../lib.js';
import Modal, { DeleteButton, Pick, useSave } from './Modal.jsx';

const MODOS = [[false, 'Cuenta regresiva'], [true, 'Cronómetro (sin límite)']];
const tipos = (types, actual) => types.filter((t) => !t.archivado || t.id === actual).map((t) => [t.id, t.nombre, t.color]);
const recordar = (k, v) => localStorage.setItem(`dw.${k}`, JSON.stringify(v));
const recordado = (k) => { try { return JSON.parse(localStorage.getItem(`dw.${k}`)); } catch { return null; } };

/** Tareas de una sesión: puede tener varias, y una tarea puede estar en varias sesiones. */
function TaskPicker({ ids, onChange, tasks }) {
  const byId = Object.fromEntries(tasks.map((t) => [t.id, t]));
  const libres = tasks.filter((t) => t.estado === 'pendiente' && !ids.includes(t.id));
  return (
    <div className="field">
      <span className="label">Tareas (opcional, podés poner varias)</span>
      {ids.length > 0 && (
        <ul className="picked">
          {ids.map((id) => (
            <li key={id}>
              <span>{byId[id]?.titulo || 'Tarea'}</span>
              <button type="button" className="link muted" onClick={() => onChange(ids.filter((x) => x !== id))}>Quitar</button>
            </li>
          ))}
        </ul>
      )}
      <select value="" onChange={(e) => e.target.value && onChange([...ids, Number(e.target.value)])} aria-label="Agregar tarea a la sesión">
        <option value="">Agregar una tarea…</option>
        {libres.map((t) => <option key={t.id} value={t.id}>{t.lista ? `${t.lista} · ` : ''}{t.titulo}</option>)}
      </select>
    </div>
  );
}

function BlockSelect({ blocks, value, onChange }) {
  if (!blocks.length) return null;
  return (
    <label>Bloque
      <select value={value ?? ''} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
        <option value="">Suelta en el día</option>
        {blocks.map((b) => <option key={b.id} value={b.id}>{b.nombre}</option>)}
      </select>
    </label>
  );
}

/** Agendar sesiones nuevas o cargar una que ya hiciste sin el timer. */
export function SessionCreate({ fecha, block, hora = null, blocks, types, templates, tasks, onClose, onSaved }) {
  const hoy = todayStr();
  const [hecha, setHecha] = useState(fecha < hoy);
  const [type, setType] = useState(() => {
    const last = recordado('tipo');
    return types.some((t) => t.id === last && !t.archivado) ? last : types.find((t) => !t.archivado)?.id ?? null;
  });
  const [sinLimite, setSinLimite] = useState(() => recordado('cronometro') === true);
  const [tpl, setTpl] = useState(templates[0]?.id ?? null);
  const plantilla = templates.find((t) => t.id === tpl);
  const [f, setF] = useState({
    cantidad: 1, work: plantilla?.work_min ?? 60, brk: plantilla?.break_min ?? 20, real: 60, inicio: toTime(hora), hora: toTime(hora), resumen: '', ids: [], block_id: block?.id ?? null,
  });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const elegirPlantilla = (e) => {
    const t = templates.find((x) => x.id === Number(e.target.value));
    setTpl(t?.id ?? null);
    if (t) setF({ ...f, work: t.work_min, brk: t.break_min });
  };
  const { save, busy, error } = useSave(async () => {
    recordar('tipo', type);
    if (hecha) {
      await api.post('/sessions/manual', {
        fecha, real_min: Number(f.real), task_ids: f.ids, type_id: type, block_id: f.block_id, inicio: fromTime(f.inicio), resumen: f.resumen || null,
      });
    } else {
      recordar('cronometro', sinLimite);
      const r = await api.post('/sessions', {
        fecha, template_id: tpl, type_id: type, block_id: f.block_id, cantidad: Number(f.cantidad), sin_limite: sinLimite,
        break_min_plan: Number(f.brk), hora: fromTime(f.hora), ...(sinLimite ? {} : { work_min_plan: Number(f.work) }),
      });
      for (const id of f.ids) await api.put(`/sessions/${r.sessions[0].id}/task`, { task_id: id });
    }
    onSaved();
  });
  return (
    <Modal title={`Nueva sesión · ${fmtDay(fecha)}${block ? ` · ${block.nombre}` : ''}`} onClose={onClose}>
      <form className="stack" onSubmit={save}>
        {fecha <= hoy && <Pick label="¿Ya la hiciste?" value={hecha} onChange={setHecha} options={[[false, 'La voy a hacer'], [true, 'Ya la hice']]} />}
        <Pick label="¿De qué es?" value={type} onChange={setType} options={tipos(types)} />
        {hecha ? (
          <div className="grid2">
            <label>Minutos trabajados<input type="number" min="1" max="1440" value={f.real} onChange={set('real')} required /></label>
            <label>Hora de inicio (opcional)<input type="time" value={f.inicio} onChange={set('inicio')} /></label>
          </div>
        ) : (
          <>
            <Pick label="Reloj" value={sinLimite} onChange={setSinLimite} options={MODOS} />
            <div className="grid2">
              {!sinLimite && <label>Trabajo (min)<input type="number" min="1" max="600" value={f.work} onChange={set('work')} required /></label>}
              <label>Descanso (min)<input type="number" min="0" max="120" value={f.brk} onChange={set('brk')} required /></label>
              <label>Cantidad<input type="number" min="1" max="12" value={f.cantidad} onChange={set('cantidad')} required /></label>
              <label>Hora fija (opcional)<input type="time" step="900" value={f.hora} onChange={set('hora')} /></label>
              {templates.length > 0 && (
                <label>Ritual de la plantilla
                  <select value={tpl ?? ''} onChange={elegirPlantilla}>
                    <option value="">Ninguno</option>
                    {templates.map((t) => <option key={t.id} value={t.id}>{t.nombre}</option>)}
                  </select>
                </label>
              )}
            </div>
          </>
        )}
        {!block && <BlockSelect blocks={blocks} value={f.block_id} onChange={(v) => setF({ ...f, block_id: v })} />}
        <TaskPicker ids={f.ids} onChange={(ids) => setF({ ...f, ids })} tasks={tasks} />
        {!hecha && Number(f.cantidad) > 1 && f.ids.length > 0 && <p className="muted small">Las tareas van en la primera de las {f.cantidad} sesiones.</p>}
        {hecha && <label>Resumen (opcional)<textarea rows={2} value={f.resumen} onChange={set('resumen')} /></label>}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="modal-foot"><button className="btn primary" disabled={busy}>{hecha ? 'Cargar sesión' : 'Agendar'}</button></div>
      </form>
    </Modal>
  );
}

/** Editar cualquier sesión. Los campos dependen de en qué momento está. */
export function SessionEditor({ session: s, types, tasks, onClose, onSaved, onDeleted }) {
  const planificada = s.estado === 'planificada';
  const cerrada = s.estado === 'cerrada';
  const omitida = s.estado === 'omitida';
  const terminada = s.real_min != null;
  const antes = { ...s, resumen: s.resumen || '', sesion_completada: s.sesion_completada !== false, horaTxt: toTime(s.hora) };
  const [f, setF] = useState(antes);
  const [ids, setIds] = useState(s.task_ids);
  const [blocks, setBlocks] = useState([]);
  useEffect(() => {
    let vivo = true;
    api.get(`/week?start=${f.fecha}`)
      .then((w) => vivo && setBlocks(w.days.find((d) => d.fecha === f.fecha)?.blocks || []))
      .catch(() => {});
    return () => { vivo = false; };
  }, [f.fecha]);
  const set = (k, num) => (e) => setF({ ...f, [k]: num ? Number(e.target.value) : e.target.value });
  const { save, busy, error } = useSave(async () => {
    const keys = ['block_id', 'type_id'];
    if (planificada || cerrada) keys.push('fecha');
    if (!cerrada) keys.push('sin_limite', 'work_min_plan', 'break_min_plan');
    if (terminada) keys.push('real_min');
    if (!cerrada) keys.push('hora');
    const nuevo = { ...f, hora: cerrada ? f.hora : fromTime(f.horaTxt) };
    if (cerrada) keys.push('resumen', 'sesion_completada');
    const patch = Object.fromEntries(keys.filter((k) => nuevo[k] !== antes[k]).map((k) => [k, nuevo[k]]));
    if (Object.keys(patch).length) await api.patch(`/sessions/${s.id}`, patch);
    for (const id of s.task_ids.filter((x) => !ids.includes(x))) await api.del(`/sessions/${s.id}/tasks/${id}`);
    for (const id of ids.filter((x) => !s.task_ids.includes(x))) await api.put(`/sessions/${s.id}/task`, { task_id: id });
    onSaved();
  });
  const { save: borrar, error: errorBorrar } = useSave(async () => { await api.del(`/sessions/${s.id}`); onDeleted(); });
  return (
    <Modal title={`Editar sesión · ${fmtDay(s.fecha)}`} onClose={onClose}>
      <form className="stack" onSubmit={save}>
        {omitida ? <p className="muted">Esta sesión se omitió. Podés borrarla.</p> : (
          <>
            <Pick label="¿De qué es?" value={f.type_id} onChange={(v) => setF({ ...f, type_id: v })} options={[[null, 'Según la tarea'], ...tipos(types, s.type_id)]} />
            {!cerrada && <Pick label="Reloj" value={f.sin_limite} onChange={(v) => setF({ ...f, sin_limite: v })} options={MODOS} />}
            <div className="grid2">
              {terminada && <label>Minutos trabajados<input type="number" min="1" max="1440" step="any" value={f.real_min} onChange={set('real_min', true)} required /></label>}
              {!cerrada && !f.sin_limite && <label>Trabajo planificado (min)<input type="number" min="1" max="600" value={f.work_min_plan} onChange={set('work_min_plan', true)} required /></label>}
              {!cerrada && <label>Descanso (min)<input type="number" min="0" max="120" value={f.break_min_plan} onChange={set('break_min_plan', true)} required /></label>}
              {!cerrada && <label>Hora fija (opcional)<input type="time" step="900" value={f.horaTxt} onChange={set('horaTxt')} title="Vacío: se acomoda sola en el horario" /></label>}
              {(planificada || cerrada) && (
                <label>Día<input type="date" value={f.fecha} max={cerrada ? todayStr() : undefined} required
                  onChange={(e) => e.target.value && setF({ ...f, fecha: e.target.value, block_id: null })} /></label>
              )}
              <BlockSelect blocks={blocks} value={f.block_id} onChange={(v) => setF({ ...f, block_id: v })} />
            </div>
            <TaskPicker ids={ids} onChange={setIds} tasks={tasks} />
          </>
        )}
        {cerrada && (
          <>
            <Pick label="¿Se completó la sesión?" value={f.sesion_completada} onChange={(v) => setF({ ...f, sesion_completada: v })} options={[[true, 'Sí'], [false, 'No']]} />
            <label>Resumen<textarea rows={3} value={f.resumen} onChange={set('resumen')} /></label>
          </>
        )}
        {(error || errorBorrar) && <p className="error" role="alert">{error || errorBorrar}</p>}
        <div className="modal-foot">
          {!omitida && <button className="btn primary" disabled={busy}>Guardar</button>}
          {(planificada || cerrada || omitida) && <DeleteButton label="Borrar sesión" confirm={cerrada ? 'Sí, borrar con su tiempo' : 'Sí, borrar'} onDelete={borrar} />}
        </div>
      </form>
    </Modal>
  );
}

/** Bloque del día: mañana, tarde, gimnasio, una reunión. Con o sin sesiones adentro. */
export function BlockEditor({ block, fecha, inicio: inicioNuevo = null, types, templates, onClose, onSaved }) {
  const nuevo = !block;
  const [f, setF] = useState({
    nombre: block?.nombre || '',
    fecha: block?.fecha || fecha,
    inicio: toTime(block ? block.inicio : inicioNuevo),
    fin: block?.inicio != null && block?.dur_min ? toTime((block.inicio + block.dur_min) % 1440) : !block && inicioNuevo != null ? toTime((inicioNuevo + 60) % 1440) : '',
    sesiones: 0,
    unico: block?.unico ?? false,
  });
  const [type, setType] = useState(types.find((t) => !t.archivado)?.id ?? null);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const { save, busy, error } = useSave(async () => {
    const inicio = fromTime(f.inicio);
    const fin = fromTime(f.fin);
    const dur = inicio != null && fin != null ? (fin - inicio + 1440) % 1440 : null; // puede cruzar la medianoche
    const body = { nombre: f.nombre, fecha: f.fecha, inicio, dur_min: dur ? Math.max(5, dur) : null, unico: f.unico };
    if (nuevo) await api.post('/blocks', { ...body, sesiones: Number(f.sesiones), type_id: type, template_id: templates[0]?.id ?? null });
    else await api.patch(`/blocks/${block.id}`, body);
    onSaved();
  });
  const { save: borrar, error: errorBorrar } = useSave(async () => { await api.del(`/blocks/${block.id}`); onSaved(); });
  return (
    <Modal title={nuevo ? `Nuevo bloque · ${fmtDay(fecha)}` : 'Editar bloque'} onClose={onClose}>
      <form className="stack" onSubmit={save}>
        <label>Nombre<input value={f.nombre} onChange={set('nombre')} list="bloques" placeholder="Ej: Mañana" maxLength={80} required autoFocus={nuevo} /></label>
        <datalist id="bloques">{['Mañana', 'Tarde', 'Noche', 'Gimnasio', 'Reunión'].map((b) => <option key={b} value={b} />)}</datalist>
        <div className="grid2">
          <label>Desde (opcional)<input type="time" value={f.inicio} onChange={set('inicio')} /></label>
          <label>Hasta (opcional)<input type="time" value={f.fin} onChange={set('fin')} disabled={!f.inicio} /></label>
          {nuevo
            ? <label>Sesiones adentro<input type="number" min="0" max="12" value={f.sesiones} onChange={set('sesiones')} /></label>
            : <label>Día<input type="date" value={f.fecha} onChange={set('fecha')} required /></label>}
        </div>
        {nuevo && Number(f.sesiones) > 0 && <Pick label="¿De qué son las sesiones?" value={type} onChange={setType} options={tipos(types)} />}
        <label className="check"><input type="checkbox" checked={f.unico} onChange={(e) => setF({ ...f, unico: e.target.checked })} />
          <span>Es de una sola vez: no va a la semana genérica</span></label>
        {(error || errorBorrar) && <p className="error" role="alert">{error || errorBorrar}</p>}
        <div className="modal-foot">
          <button className="btn primary" disabled={busy}>{nuevo ? 'Crear bloque' : 'Guardar'}</button>
          {!nuevo && <DeleteButton label="Borrar bloque" onDelete={borrar} />}
        </div>
        {!nuevo && <p className="muted small">Al borrarlo se van sus sesiones vacías. Las que tienen tarea o ya hiciste quedan sueltas en el día.</p>}
      </form>
    </Modal>
  );
}
