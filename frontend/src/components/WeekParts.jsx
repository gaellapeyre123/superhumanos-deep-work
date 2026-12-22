// Piezas de la pantalla Semana: tarjetas, sesiones, bloques, días y panel de tareas.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useDraggable, useDroppable } from '@dnd-kit/core';
import { api } from '../api.js';
import { DIAS, ESTADOS, fmtDay, fmtMin, toTime } from '../lib.js';
import { faltaTotal, predecir } from '../prediction.js';
import { claseBloque, claseSesion } from '../agenda.js';

const LOCKED = ['cerrada', 'omitida'];

export function TaskCard({ task, type, dragging, pred, porAgendar }) {
  const p = predecir(task, pred);
  const avance = [
    task.wicked ? 'wicked' : p ? `≈ ${fmtMin(p.min)}` : null,
    task.hecho_min ? `hecho ${fmtMin(task.hecho_min)}` : null,
    task.agendado_min ? `agendado ${fmtMin(task.agendado_min)}` : null,
    porAgendar > 0 ? `faltan ${fmtMin(porAgendar)} por agendar` : null,
  ].filter(Boolean).join(' · ');
  return (
    <div className={`task-card${dragging ? ' dragging' : ''}`}>
      <span className="dot" style={{ background: type?.color || '#666' }} />
      <div className="task-main">
        <span className="task-title">{task.titulo}</span>
        <span className="task-meta">
          {task.nivel ? `${task.nivel === 'max' ? 'Max' : 'MVP'} · ` : ''}{type?.nombre || 'Sin tipo'}{avance ? ` · ${avance}` : ''}
          {task.veces_movida >= 3 && <span className="badge warn" title="Se movió de sesión varias veces">movida {task.veces_movida}×</span>}
        </span>
      </div>
    </div>
  );
}

function DraggableTask({ task, type, pred, porAgendar, onToggle, onEdit }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: `task-${task.id}`, data: { task_id: task.id } });
  return (
    <div className="task-row" style={{ opacity: isDragging ? 0.35 : 1 }}>
      <input type="checkbox" checked={false} onChange={() => onToggle(task)} aria-label={`Completar ${task.titulo}`} title="Completar" />
      <div ref={setNodeRef} {...listeners} {...attributes} className="draggable" data-drag><TaskCard task={task} type={type} pred={pred} porAgendar={porAgendar} /></div>
      <button className="link muted" onClick={() => onEdit(task)} aria-label={`Editar ${task.titulo}`} title="Editar">⋯</button>
    </div>
  );
}

function SlotTask({ session, task, type, locked, onUnassign }) {
  const drag = useDraggable({ id: `stask-${session.id}-${task.id}`, disabled: locked, data: { task_id: task.id, from_session_id: session.id } });
  return (
    <div className="slot-task-row" style={{ opacity: drag.isDragging ? 0.35 : 1 }}>
      <div ref={drag.setNodeRef} {...drag.listeners} {...drag.attributes} className="slot-task" data-drag>
        <span className="dot" style={{ background: type?.color || '#666' }} />
        <span className={`slot-task-title${task.estado === 'completada' ? ' tachada' : ''}`}>{task.titulo}</span>
      </div>
      {!locked && <button className="link muted" onClick={() => onUnassign(session, task)} aria-label={`Quitar ${task.titulo}`}>×</button>}
    </div>
  );
}

function SessionSlot({ session: s, typeById, tplById, onOpen, onUnassign, onEdit, index, h, selected, onSelect }) {
  const locked = LOCKED.includes(s.estado);
  const { setNodeRef, isOver } = useDroppable({ id: `session-${s.id}`, disabled: s.estado === 'omitida', data: { session_id: s.id } });
  const conTarea = s.tasks.length > 0;
  const type = typeById[s.type_id ?? tplById[s.template_id]?.type_id];
  return (
    <div ref={setNodeRef} data-sel={`s:${s.id}`} onClick={(e) => !e.target.closest('button, a, input') && onSelect(`s:${s.id}`, e)}
      className={['slot', `k-${claseSesion(s, typeById)}`, conTarea ? 'has-task' : 'no-task', `st-${s.estado}`, isOver ? 'over' : '', selected ? 'sel' : '', h?.fuera ? 'fuera' : ''].join(' ')}>
      <div className="slot-head">
        <span className="slot-n">S{index + 1}{h && <span className="slot-hora" title={h.fija ? 'Hora fija' : 'Hora calculada'}> · {toTime(h.inicio)}</span>}</span>
        <span className="slot-state">{s.estado !== 'planificada' ? ESTADOS[s.estado] : conTarea ? 'Con tarea' : type?.nombre || 'Sin tarea'}</span>
        <span className="slot-plan">{s.estado === 'cerrada' ? '' : s.sin_limite ? 'sin límite' : `${s.work_min_plan}/${s.break_min_plan}`}</span>
      </div>
      {s.tasks.map((t) => <SlotTask key={t.id} session={s} task={t} type={typeById[t.type_id]} locked={locked} onUnassign={onUnassign} />)}
      {!conTarea && <div className="slot-empty">{locked ? type?.nombre || '—' : 'Arrastrá una tarea acá'}</div>}
      {s.estado === 'cerrada' && <div className="slot-done">✓ {fmtMin(s.real_min)}</div>}
      <div className="slot-actions">
        {s.estado !== 'omitida' && (
          <button className="link" onClick={() => onOpen(s)}>{s.estado === 'planificada' ? 'Abrir' : s.estado === 'cerrada' ? 'Ver' : 'Ir al timer'}</button>
        )}
        <button className="link muted" onClick={() => onEdit(s)}>Editar</button>
      </div>
    </div>
  );
}

function Block({ block: b, kind, children, onAdd, onEditBlock, onToggleBlock, selected }) {
  const { setNodeRef, isOver } = useDroppable({ id: `block-${b.id}`, data: { fecha: b.fecha, block_id: b.id } });
  return (
    <div ref={setNodeRef} data-sel={`b:${b.id}`} className={`block k-${kind}${isOver ? ' over' : ''}${b.hecho ? ' done' : ''}${selected ? ' sel' : ''}`}>
      <div className="block-head" data-sel-hit>
        {!children.length && <input type="checkbox" checked={b.hecho} onChange={() => onToggleBlock(b)} aria-label={`Marcar ${b.nombre} como hecho`} />}
        <button className="block-name" onClick={() => onEditBlock(b)} title="Editar bloque">
          {b.nombre}
        </button>
      </div>
      <div className="block-foot">
        <span className="block-time">{b.inicio != null && toTime(b.inicio)}{b.inicio != null && b.dur_min ? `–${toTime((b.inicio + b.dur_min) % 1440)}` : ''}</span>
        <button className="block-add" onClick={() => onAdd(b.fecha, b)} aria-label={`Agregar sesión a ${b.nombre}`} title="Agregar sesión">+</button>
      </div>
      {children}
    </div>
  );
}

export function DayColumn({ day, idx, isToday, isPast, horario = {}, sel = new Set(), onAdd, onAddBlock, onEditBlock, onToggleBlock, ...handlers }) {
  const { setNodeRef, isOver } = useDroppable({ id: `day-${day.fecha}`, data: { fecha: day.fecha, block_id: null } });
  const sueltas = day.sessions.filter((s) => !s.block_id);
  // S1, S2… en el orden en que se ven: primero las de los bloques, después las sueltas.
  const orden = [...day.blocks.flatMap((b) => day.sessions.filter((s) => s.block_id === b.id)), ...sueltas];
  const slot = (s) => <SessionSlot key={s.id} session={s} index={orden.indexOf(s)} h={horario[s.id]} selected={sel.has(`s:${s.id}`)} {...handlers} />;
  return (
    <section ref={setNodeRef} data-fecha={day.fecha} className={`day${isToday ? ' today' : ''}${isPast ? ' past' : ''}${isOver ? ' over' : ''}`}>
      <header className="day-head">
        <span className="day-name">{DIAS[idx]}</span>
        <span className="day-date">{fmtDay(day.fecha)}</span>
      </header>
      <div className="day-body">
        {day.blocks.map((b) => (
          <Block key={b.id} block={b} kind={claseBloque(b, day.sessions, handlers.typeById)} selected={sel.has(`b:${b.id}`)} onAdd={onAdd} onEditBlock={onEditBlock} onToggleBlock={onToggleBlock}>
            {day.sessions.filter((s) => s.block_id === b.id).map(slot)}
          </Block>
        ))}
        {sueltas.map(slot)}
        <div className="day-add">
          <button className="add-slot" onClick={() => onAdd(day.fecha, null)}>+ sesión</button>
          <button className="add-slot" onClick={() => onAddBlock(day.fecha)}>+ bloque</button>
        </div>
      </div>
    </section>
  );
}

export function TaskPanel({ tasks, monday, typeById, pred, agendado, enCalendario = new Set(), agendadoSemana = {}, onNew, ...handlers }) {
  const { setNodeRef, isOver } = useDroppable({ id: 'panel' });
  // Primero lo que elegiste por puntaje; las fijas, al final.
  const semana = tasks.filter((t) => t.semana === monday).sort((x, y) => Number(x.fija) - Number(y.fija));
  // Lo que ya pasaste al calendario sale de la lista: queda a la vista lo que falta ubicar.
  // Una tarea con predicción sigue en la lista hasta que sus sesiones de esta semana cubren lo que falta.
  const porAgendar = (t) => {
    const p = !t.wicked && predecir(t, pred);
    return p ? Math.max(0, p.min - (t.hecho_min || 0) - (agendadoSemana[t.id] || 0)) : 0;
  };
  const ubicada = (t) => enCalendario.has(t.id) && porAgendar(t) < 15;
  const porUbicar = semana.filter((t) => !ubicada(t));
  const ubicadas = semana.filter(ubicada);
  const [todas, setTodas] = useState(null); // null = automático: la semana si hay algo elegido
  const [verUbicadas, setVerUbicadas] = useState(false);
  const verTodas = todas ?? semana.length === 0;
  const list = verTodas ? tasks : porUbicar;
  const falta = faltaTotal(semana, pred);
  const sin = [falta.sin && `${falta.sin} sin estimado`, falta.wicked && `${falta.wicked} wicked`].filter(Boolean).join(' y ');
  return (
    <aside ref={setNodeRef} className={`panel tasks-panel${isOver ? ' over' : ''}`}>
      <div className="panel-head">
        <h2>Tareas</h2>
        <button className="link muted" onClick={onNew}>+ nueva</button>
      </div>
      <div className="choice">
        <button className={verTodas ? '' : 'on'} onClick={() => setTodas(false)} title="Elegidas para esta semana que todavía no están en el calendario">Semana {porUbicar.length}</button>
        <button className={verTodas ? 'on' : ''} onClick={() => setTodas(true)}>Todas {tasks.length}</button>
      </div>
      {semana.length > 0 && !verTodas && (
        <p className="muted small pred">Faltan ≈ <strong>{fmtMin(falta.min)}</strong> y tenés {fmtMin(agendado)} agendados.{sin ? ` Sin predicción: ${sin}.` : ''}</p>
      )}
      <div className="task-list">
        {list.length === 0 && <p className="muted small">{verTodas ? 'Sin tareas pendientes.' : semana.length ? 'Todo lo de esta semana ya está en el calendario.' : <>Nada elegido para esta semana. <Link to="/bandeja">Elegí en la bandeja</Link>.</>}</p>}
        {list.map((t) => <DraggableTask key={t.id} task={t} type={typeById[t.type_id]} pred={pred} porAgendar={!verTodas && enCalendario.has(t.id) ? porAgendar(t) : 0} {...handlers} />)}
        {!verTodas && ubicadas.length > 0 && (
          <>
            <button className="link muted small ubicadas-toggle" aria-expanded={verUbicadas} onClick={() => setVerUbicadas(!verUbicadas)}>
              {verUbicadas ? '▾' : '▸'} Ya en el calendario: {ubicadas.length}
            </button>
            {verUbicadas && <div className="ubicadas">{ubicadas.map((t) => <DraggableTask key={t.id} task={t} type={typeById[t.type_id]} pred={pred} {...handlers} />)}</div>}
          </>
        )}
      </div>
      <p className="muted small hint">Arrastrá una tarea a una sesión, a un bloque o a un día. Soltala sobre una sesión elegida y va a todas las elegidas. Con Ctrl, se copia en vez de moverse. Soltala acá para sacarla.</p>
    </aside>
  );
}

export function Generica({ g, monday, onRun, onMsg }) {
  const [open, setOpen] = useState(false);
  const run = (fn, msg) => onRun(async () => { const r = await fn(); onMsg(msg(r)); setOpen(false); });
  return (
    <div className="generica">
      <button className="btn ghost small" onClick={() => setOpen(!open)} aria-expanded={open}>Semana genérica</button>
      {open && (
        <div className="menu">
          <p className="muted small">Una semana modelo con tus bloques y sesiones, sin tareas ni compromisos de una sola vez.</p>
          <button className="btn small" onClick={() => run(() => api.put('/generic-week', { monday }), (r) => `Guardada como genérica: ${r.bloques} bloques y ${r.sesiones} sesiones.`)}>
            {g.existe ? 'Reemplazarla por esta semana' : 'Guardar esta semana como genérica'}
          </button>
          {g.existe && (
            <>
              <button className="btn small ghost" onClick={() => run(() => api.post('/generic-week/apply', { monday }), (r) => (
                r.bloques + r.sesiones ? `Copié ${r.bloques} bloques y ${r.sesiones} sesiones.` : 'Esta semana ya tenía todo lo de la genérica, o sus días ya pasaron.'
              ))}>Copiarla en esta semana</button>
              <label className="check"><input type="checkbox" checked={g.auto} onChange={(e) => onRun(() => api.patch('/generic-week', { auto: e.target.checked }))} />
                <span>Copiarla sola al abrir cada semana nueva</span></label>
            </>
          )}
        </div>
      )}
    </div>
  );
}
