import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  DndContext, DragOverlay, KeyboardSensor, MouseSensor, TouchSensor, pointerWithin, rectIntersection, useSensor, useSensors,
} from '@dnd-kit/core';
import { api } from '../api.js';
import { addDays, fmtDay } from '../lib.js';
import TaskEditor, { useComplete } from '../components/TaskEditor.jsx';
import { BlockEditor, SessionCreate, SessionEditor } from '../components/SessionEditors.jsx';
import { DayColumn, Generica, TaskCard, TaskPanel } from '../components/WeekParts.jsx';

// El destino más chico bajo el cursor gana: sesión, después bloque, después día.
const PRIORIDAD = ['session', 'block', 'panel', 'day'];
const nivel = (hit) => PRIORIDAD.indexOf(String(hit.id).split('-')[0]);
function collision(args) {
  const hits = pointerWithin(args);
  return [...(hits.length ? hits : rectIntersection(args))].sort((a, b) => nivel(a) - nivel(b));
}

const porId = (list) => Object.fromEntries((list || []).map((x) => [x.id, x]));

export default function Planner() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const start = /^\d{4}-\d{2}-\d{2}$/.test(params.get('semana') || '') ? params.get('semana') : null;
  const setStart = (s) => setParams(s ? { semana: s } : {});
  const [data, setData] = useState(null);
  const [modal, setModal] = useState(null);
  const [dragData, setDragData] = useState(null);
  const [error, setError] = useState(null);
  const [msg, setMsg] = useState(null);
  const pedido = useRef(0);

  const load = useCallback(async () => {
    pedido.current += 1;
    const n = pedido.current;
    try {
      const q = start ? `?start=${start}` : '';
      let week = await api.get(`/week${q}`);
      if (week.generica.pendiente) {
        await api.post('/generic-week/apply', { monday: week.monday });
        week = await api.get(`/week${q}`);
      }
      const [t, ty, tp, pred] = await Promise.all([api.get('/tasks'), api.get('/types'), api.get('/templates'), api.get('/stats/prediction')]);
      if (n === pedido.current) setData({ week, tasks: t.tasks, types: ty.types, templates: tp.templates, pred }); // si cambiaste de semana, gana el último pedido
    } catch (e) {
      setError(e.message);
    }
  }, [start]);
  useEffect(() => { setMsg(null); load(); }, [load]);
  const [toggle, toast] = useComplete(load, setError);

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 8 } }),
    useSensor(KeyboardSensor),
  );
  const typeById = useMemo(() => porId(data?.types), [data]);
  const tplById = useMemo(() => porId(data?.templates), [data]);
  const taskById = useMemo(() => porId(data?.tasks), [data]);

  const run = async (fn) => {
    setError(null);
    setMsg(null);
    try { await fn(); } catch (e) { setError(e.message); }
    await load();
  };
  const cerrar = () => { setModal(null); setError(null); load(); };

  async function onDragEnd({ active, over }) {
    setDragData(null);
    if (!over) return;
    const { task_id, from_session_id = null } = active.data.current;
    if (over.id === 'panel') {
      if (from_session_id) await run(() => api.del(`/sessions/${from_session_id}/tasks/${task_id}`));
      return;
    }
    const to = over.data.current;
    if (to.session_id && to.session_id === from_session_id) return;
    await run(async () => {
      let id = to.session_id;
      if (!id) { // soltada en un bloque o un día: se crea una sesión con esa tarea
        const r = await api.post('/sessions', { fecha: to.fecha, block_id: to.block_id, template_id: data.templates[0]?.id ?? null });
        id = r.sessions[0].id;
      }
      await api.put(`/sessions/${id}/task`, { task_id, from_session_id });
    });
  }

  if (!data) return <div className="loading">{error || 'Cargando la semana…'}</div>;
  const { week, tasks, types, templates, pred } = data;
  const c = week.counts;
  const agendado = week.days.flatMap((d) => d.sessions)
    .filter((s) => s.real_min == null && s.estado !== 'omitida' && s.fecha >= week.today)
    .reduce((a, s) => a + s.work_min_plan, 0);
  // Tareas que ya están en alguna sesión de esta semana: salen de la lista de la semana.
  const enCalendario = new Set(week.days.flatMap((d) => d.sessions).filter((s) => s.estado !== 'omitida')
    .flatMap((s) => s.task_ids || (s.tasks || []).map((t) => t.id)));
  const unicos = (k) => [...new Set(tasks.map((t) => t[k]).filter(Boolean))];
  const dragged = taskById[dragData?.task_id];
  const handlers = {
    onOpen: (s) => navigate(`/sesion/${s.id}`),
    onUnassign: (s, t) => run(() => api.del(`/sessions/${s.id}/tasks/${t.id}`)),
    onEdit: (session) => setModal({ session }),
    onAdd: (fecha, block) => setModal({ add: fecha, block }),
    onAddBlock: (fecha) => setModal({ addBlock: fecha }),
    onEditBlock: (block) => setModal({ editBlock: block }),
    onToggleBlock: (b) => run(() => api.patch(`/blocks/${b.id}`, { hecho: !b.hecho })),
  };
  return (
    <DndContext sensors={sensors} collisionDetection={collision} onDragStart={({ active }) => setDragData(active.data.current)}
      onDragEnd={onDragEnd} onDragCancel={() => setDragData(null)}>
      <div className="planner-head">
        <div>
          <p className="indice">Semana</p>
          <h1 className="h1">Del {fmtDay(week.monday)} al {fmtDay(addDays(week.monday, 6))}</h1>
        </div>
        <div className="week-nav">
          <Generica g={week.generica} monday={week.monday} onRun={run} onMsg={setMsg} />
          <button className="btn ghost small" onClick={() => setStart(addDays(week.monday, -7))} aria-label="Semana anterior">←</button>
          <button className="btn ghost small" onClick={() => setStart(null)}>Hoy</button>
          <button className="btn ghost small" onClick={() => setStart(addDays(week.monday, 7))} aria-label="Semana siguiente">→</button>
        </div>
      </div>
      <div className="counters">
        <div className="counter"><span className="n">{c.agendadas}</span><span>agendadas</span></div>
        <div className="counter solid"><span className="n">{c.con_tarea}</span><span>con tarea</span></div>
        <div className="counter dashed"><span className="n">{c.sin_tarea}</span><span>sin tarea</span></div>
        <div className="counter"><span className="n">{c.cerradas}</span><span>cerradas</span></div>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {msg && <p className="ok" role="status">{msg}</p>}
      <div className="planner">
        <TaskPanel tasks={tasks.filter((t) => t.estado === 'pendiente')} monday={week.monday} typeById={typeById} pred={pred} agendado={agendado} enCalendario={enCalendario}
          onToggle={toggle} onEdit={(task) => setModal({ task })} onNew={() => setModal({ task: { semana: week.monday } })} />
        <div className="week-grid">
          {week.days.map((day, idx) => (
            <DayColumn key={day.fecha} day={day} idx={idx} isToday={day.fecha === week.today} isPast={day.fecha < week.today}
              typeById={typeById} tplById={tplById} {...handlers} />
          ))}
        </div>
      </div>
      <DragOverlay dropAnimation={null}>
        {dragged && <TaskCard task={dragged} type={typeById[dragged.type_id]} pred={pred} dragging />}
      </DragOverlay>
      {modal?.task && (
        <TaskEditor task={modal.task} types={types} listas={unicos('lista')} categorias={unicos('categoria')} pred={pred} semana={week.monday}
          onClose={() => setModal(null)} onSaved={cerrar} />
      )}
      {modal?.session && <SessionEditor session={modal.session} types={types} tasks={tasks} onClose={() => setModal(null)} onSaved={cerrar} onDeleted={cerrar} />}
      {modal?.add && (
        <SessionCreate fecha={modal.add} block={modal.block} blocks={week.days.find((d) => d.fecha === modal.add)?.blocks || []}
          types={types} templates={templates} tasks={tasks} onClose={() => setModal(null)} onSaved={cerrar} />
      )}
      {(modal?.addBlock || modal?.editBlock) && (
        <BlockEditor block={modal.editBlock} fecha={modal.addBlock} types={types} templates={templates} onClose={() => setModal(null)} onSaved={cerrar} />
      )}
      {toast}
    </DndContext>
  );
}
