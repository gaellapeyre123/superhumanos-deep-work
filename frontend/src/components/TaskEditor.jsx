import { useState } from 'react';
import { api } from '../api.js';
import { fmtMin } from '../lib.js';
import { predecir } from '../prediction.js';
import { leerNum } from '../priorities.js';
import Modal, { DeleteButton, useSave } from './Modal.jsx';

/** Qué dice la historia sobre cuánto va a llevar esta tarea. */
export function PredictionLine({ task, pred, onUse }) {
  if (task.wicked) return <p className="muted small">Tarea wicked: no se predice ni entra en el cálculo de tus tiempos. Se termina cuando se cumple el criterio.</p>;
  const cat = task.categoria?.trim() && pred?.categorias.find((c) => c.categoria.toLowerCase() === task.categoria.trim().toLowerCase());
  const p = predecir(task, pred);
  return (
    <p className="muted small">
      {cat?.mediana
        ? <>«{cat.categoria}» te llevó normalmente <strong>{fmtMin(cat.mediana)}</strong>, entre {fmtMin(cat.desde)} y {fmtMin(cat.hasta)} ({cat.n} tareas). </>
        : task.categoria?.trim() ? `Con ${pred?.minimo ?? 3} tareas terminadas de «${task.categoria.trim()}» empezás a ver cuánto te llevan de verdad (van ${cat?.n ?? 0}). ` : 'Con una categoría, la app aprende cuánto te llevan de verdad las tareas parecidas. '}
      {p?.ratio && task.estimado_min ? <>Tu estimado de {fmtMin(task.estimado_min)} suele terminar en <strong>{fmtMin(p.min)}</strong>. </> : null}
      {cat?.mediana && onUse && !task.estimado_min ? <button type="button" className="link" onClick={() => onUse(cat.mediana)}>Usar {fmtMin(cat.mediana)}</button> : null}
    </p>
  );
}

const CAMPOS = ['titulo', 'lista', 'type_id', 'categoria', 'estimado_min', 'extra_min', 'notas', 'fija', 'wicked', 'criterio', 'semana'];

export default function TaskEditor({ task, types, listas = [], categorias = [], pred, semana, onClose, onSaved }) {
  const nueva = !task.id;
  const [f, setF] = useState({
    titulo: '', lista: '', type_id: types.find((t) => !t.archivado)?.id ?? null, categoria: '', estimado_min: null,
    extra_min: 0, notas: '', fija: false, wicked: false, criterio: '', semana: null, ...task,
  });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const num = (k) => (e) => setF({ ...f, [k]: e.target.value === '' ? null : Math.round(leerNum(e.target.value) ?? 0) });
  const { save, busy, error } = useSave(async () => {
    const body = Object.fromEntries(CAMPOS.map((k) => [k, f[k] === '' ? null : f[k] ?? null]));
    body.type_id = f.type_id ? Number(f.type_id) : null;
    body.extra_min = f.extra_min || 0;
    if (nueva) await api.post('/tasks', body); else await api.patch(`/tasks/${task.id}`, body);
    onSaved();
  });
  return (
    <Modal title={nueva ? 'Nueva tarea' : 'Editar tarea'} onClose={onClose}>
      <form className="stack" onSubmit={save}>
        <label>Título<input value={f.titulo} onChange={set('titulo')} maxLength={200} required autoFocus={nueva} /></label>
        <div className="grid2">
          <label>Lista o proyecto<input value={f.lista || ''} onChange={set('lista')} list="listas" maxLength={80} /></label>
          <label>Tipo
            <select value={f.type_id ?? ''} onChange={set('type_id')}>
              <option value="">Sin tipo</option>
              {types.filter((t) => !t.archivado || t.id === f.type_id).map((t) => <option key={t.id} value={t.id}>{t.nombre}</option>)}
            </select>
          </label>
          <label>Categoría (para predecir)<input value={f.categoria || ''} onChange={set('categoria')} list="categorias" placeholder="Ej: Guiones de videos" maxLength={60} /></label>
          <label>Minutos estimados<input type="number" min="1" max="60000" value={f.estimado_min ?? ''} onChange={num('estimado_min')} disabled={f.wicked} /></label>
        </div>
        <datalist id="listas">{listas.map((l) => <option key={l} value={l} />)}</datalist>
        <datalist id="categorias">{categorias.map((l) => <option key={l} value={l} />)}</datalist>
        <label className="check"><input type="checkbox" checked={f.wicked} onChange={set('wicked')} />
          <span>Es wicked: su final no se puede medir y no siempre es predecible</span></label>
        {f.wicked && <label>Está terminada cuando…<input value={f.criterio || ''} onChange={set('criterio')} placeholder="Ej: estoy satisfecho con el resultado" maxLength={500} /></label>}
        <PredictionLine task={f} pred={pred} onUse={(m) => setF({ ...f, estimado_min: m })} />
        <label>Notas<textarea rows={3} value={f.notas || ''} onChange={set('notas')} maxLength={5000} /></label>
        <label className="check"><input type="checkbox" checked={f.fija} onChange={set('fija')} />
          <span>Es fija (rutina, obligatoria): no compite por puntaje</span></label>
        {semana && <label className="check"><input type="checkbox" checked={f.semana === semana} onChange={(e) => setF({ ...f, semana: e.target.checked ? semana : null })} />
          <span>Elegida para esta semana</span></label>}
        {!nueva && (
          <div className="row">
            <label>Minutos hechos fuera de sesiones<input type="number" min="0" max="60000" className="num" value={f.extra_min || ''} onChange={num('extra_min')} /></label>
            <span className="muted small">En sesiones: {fmtMin((task.hecho_min || 0) - (task.extra_min || 0))} hechos · {fmtMin(task.agendado_min || 0)} agendados</span>
          </div>
        )}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="modal-foot">
          <button className="btn primary" disabled={busy}>Guardar</button>
          {!nueva && <DeleteButton label="Borrar tarea" onDelete={async () => { await api.del(`/tasks/${task.id}`); onSaved(); }} />}
        </div>
      </form>
    </Modal>
  );
}

/** Completar o reabrir una tarea desde cualquier lista, con aviso para deshacer y cargar el tiempo. */
export function useComplete(reload, onError) {
  const [done, setDone] = useState(null);
  const [min, setMin] = useState('');
  const set = async (task, patch) => { try { await api.patch(`/tasks/${task.id}`, patch); } catch (e) { onError(e.message); } await reload(); };
  const toggle = async (task) => {
    const completar = task.estado !== 'completada';
    await set(task, { estado: completar ? 'completada' : 'pendiente' });
    setMin('');
    setDone(completar ? task : null);
  };
  const toast = done && (
    <form className="toast" role="status" onSubmit={async (e) => {
      e.preventDefault();
      const n = leerNum(min);
      if (n) await set(done, { extra_min: Math.round((done.extra_min || 0) + n) });
      setDone(null);
    }}>
      <span><strong>«{done.titulo}»</strong> completada.</span>
      {!done.wicked && <label className="row">¿Minutos fuera de sesiones?<input className="num" inputMode="numeric" value={min} onChange={(e) => setMin(e.target.value)} placeholder="opcional" /></label>}
      <button className="btn small primary">Listo</button>
      <button type="button" className="link muted" onClick={async () => { await set(done, { estado: 'pendiente' }); setDone(null); }}>Deshacer</button>
    </form>
  );
  return [toggle, toast];
}
