import { useEffect, useRef, useState } from 'react';

/** Ventana sobre la página (elemento <dialog>: maneja el foco y Escape). */
export default function Modal({ title, onClose, children }) {
  const ref = useRef(null);
  useEffect(() => { if (!ref.current.open) ref.current.showModal(); }, []);
  return (
    <dialog ref={ref} className="modal" aria-label={title} onCancel={(e) => { e.preventDefault(); onClose(); }}
      onMouseDown={(e) => e.target === ref.current && onClose()}>
      <div className="modal-in">
        <div className="panel-head">
          <h2>{title}</h2>
          <button type="button" className="link muted" onClick={onClose}>Cerrar</button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

/** Borrar en dos toques, sin ventana extra. */
export function DeleteButton({ onDelete, label = 'Borrar', confirm = 'Sí, borrar' }) {
  const [ask, setAsk] = useState(false);
  if (!ask) return <button type="button" className="link muted" onClick={() => setAsk(true)}>{label}</button>;
  return (
    <span className="row">
      <button type="button" className="btn small" onClick={onDelete}>{confirm}</button>
      <button type="button" className="link muted" onClick={() => setAsk(false)}>No</button>
    </span>
  );
}

/** Botones de una sola elección. */
export function Pick({ label, value, onChange, options }) {
  return (
    <div className="field">
      <span className="label">{label}</span>
      <div className="chips" role="radiogroup" aria-label={label}>
        {options.map(([v, text, color]) => (
          <button type="button" key={String(v)} role="radio" aria-checked={value === v} className={`chip${value === v ? ' on' : ''}`} onClick={() => onChange(v)}>
            {color && <span className="dot" style={{ background: color }} />}{text}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Envío de formularios con error visible y sin doble envío. */
export function useSave(fn) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const save = async (e) => {
    e?.preventDefault?.();
    if (busy) return;
    setBusy(true);
    setError(null);
    try { await fn(); } catch (err) { setError(err.message); setBusy(false); }
  };
  return { save, busy, error };
}
