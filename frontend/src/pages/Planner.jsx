import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  DndContext, DragOverlay, KeyboardSensor, MouseSensor, TouchSensor, pointerWithin, rectIntersection, useSensor, useSensors,
} from '@dnd-kit/core';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { addDays, DIAS, fmtDay, toTime } from '../lib.js';
import { bloqueEn, copiar, horario, pegar, PX, rango, redondear } from '../agenda.js';
import TaskEditor, { useComplete } from '../components/TaskEditor.jsx';
import { BlockEditor, SessionCreate, SessionEditor } from '../components/SessionEditors.jsx';
import { DayColumn, Generica, TaskCard, TaskPanel } from '../components/WeekParts.jsx';
import { TimeGrid } from '../components/TimeGrid.jsx';

// El destino más chico bajo el cursor gana: sesión, después bloque, después el día (por hora o entero).
const PRIORIDAD = ['session', 'block', 'panel', 'tday', 'day'];
const nivel = (hit) => PRIORIDAD.indexOf(String(hit.id).split('-')[0]);
function collision(args) {
  const hits = pointerWithin(args);
  return [...(hits.length ? hits : rectIntersection(args))].sort((a, b) => nivel(a) - nivel(b));
}

const porId = (list) => Object.fromEntries((list || []).map((x) => [x.id, x]));
const plural = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;
const separar = (sel) => ({
  session_ids: [...sel].filter((k) => k.startsWith('s:')).map((k) => Number(k.slice(2))),
  block_ids: [...sel].filter((k) => k.startsWith('b:')).map((k) => Number(k.slice(2))),
});
const escribiendo = (el) => el?.closest?.('input, textarea, select, [contenteditable="true"]');
const anchoInicial = () => (typeof window !== 'undefined' && window.innerWidth < 900 ? 'lista' : 'horario');

export default function Planner() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const diaInicio = user?.dia_inicio ?? 540;
  const [params, setParams] = useSearchParams();
  const start = /^\d{4}-\d{2}-\d{2}$/.test(params.get('semana') || '') ? params.get('semana') : null;
  const setStart = (s) => setParams(s ? { semana: s } : {});
  const [data, setData] = useState(null);
  const [modal, setModal] = useState(null);
  const [dragData, setDragData] = useState(null);
  const [error, setError] = useState(null);
  const [msg, setMsg] = useState(null);
  const [vista, setVista] = useState(() => localStorage.getItem('dw-vista') || anchoInicial());
  const [sel, setSel] = useState(() => new Set());
  const [clip, setClip] = useState(null);
  const [confirmar, setConfirmar] = useState(null);
  const [lazo, setLazo] = useState(null);
  const pedido = useRef(0);
  const puntero = useRef({ x: null, y: null, copia: false });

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
  useEffect(() => { localStorage.setItem('dw-vista', vista); }, [vista]);

  // Dónde está el puntero y si Ctrl/Alt está apretado: para pegar bajo el mouse y para copiar al arrastrar.
  useEffect(() => {
    const mover = (e) => { puntero.current = { x: e.clientX, y: e.clientY, copia: e.ctrlKey || e.metaKey || e.altKey }; };
    const tecla = (e) => { puntero.current = { ...puntero.current, copia: e.ctrlKey || e.metaKey || e.altKey }; };
    window.addEventListener('pointermove', mover, { passive: true });
    window.addEventListener('keydown', tecla);
    window.addEventListener('keyup', tecla);
    return () => {
      window.removeEventListener('pointermove', mover);
      window.removeEventListener('keydown', tecla);
      window.removeEventListener('keyup', tecla);
    };
  }, []);

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 8 } }),
    useSensor(KeyboardSensor),
  );
  const typeById = useMemo(() => porId(data?.types), [data]);
  const tplById = useMemo(() => porId(data?.templates), [data]);
  const taskById = useMemo(() => porId(data?.tasks), [data]);
  const sessionById = useMemo(() => porId(data?.week.days.flatMap((d) => d.sessions)), [data]);
  const horarios = useMemo(
    () => Object.fromEntries((data?.week.days || []).map((d) => [d.fecha, horario(d, { diaInicio })])),
    [data, diaInicio],
  );
  const [desde, hasta] = useMemo(() => (data ? rango(data.week.days, horarios, diaInicio) : [480, 1200]), [data, horarios, diaInicio]);

  const run = async (fn) => {
    setError(null);
    setMsg(null);
    let ok = true;
    try { await fn(); } catch (e) { setError(e.message); ok = false; }
    await load();
    return ok;
  };
  const cerrar = () => { setModal(null); setError(null); load(); };

  const elegir = (key, e) => setSel((prev) => {
    if (e?.ctrlKey || e?.metaKey || e?.shiftKey) {
      const n = new Set(prev);
      if (n.has(key)) n.delete(key); else n.add(key);
      return n;
    }
    return new Set([key]);
  });
  const limpiar = () => { setSel(new Set()); setConfirmar(null); };

  // Minuto del día bajo el puntero dentro de una columna del horario.
  const minutoEn = (fecha, y) => {
    const col = document.querySelector(`[data-tday="${fecha}"]`);
    return col ? redondear(desde + (y - col.getBoundingClientRect().top) / PX) : null;
  };
  // Día (y hora, en la vista por horario) bajo el mouse: ahí se pega.
  const destino = () => {
    const { x, y } = puntero.current;
    const col = x == null ? null : document.elementFromPoint(x, y)?.closest?.('[data-fecha]');
    if (!col) return null;
    return { fecha: col.dataset.fecha, minuto: col.dataset.tday ? minutoEn(col.dataset.fecha, y) : null };
  };

  function hacerCopia() {
    const c = copiar(data.week.days, sel, horarios);
    if (c) setClip(c);
    return c;
  }
  async function pegarEn(lugar) {
    if (!clip || !lugar) {
      if (clip) setMsg('Poné el mouse sobre el día donde querés pegar y apretá Ctrl+V, o elegí el día en la barra de abajo.');
      return;
    }
    let r = null;
    const pedidoPegar = pegar(clip, lugar.fecha, lugar.minuto, data.week.days);
    const fin = addDays(data.week.monday, 6);
    const fuera = [...pedidoPegar.blocks, ...pedidoPegar.sessions].some((x) => x.fecha < data.week.monday || x.fecha > fin);
    const ok = await run(async () => { r = await api.post('/agenda/paste', pedidoPegar); });
    if (!ok || !r) return;
    setSel(new Set([...r.sesiones.map((id) => `s:${id}`), ...r.bloques.map((id) => `b:${id}`)]));
    setMsg(`Pegué ${plural(r.sesiones.length, 'sesión', 'sesiones')}${r.bloques.length ? ` y ${plural(r.bloques.length, 'bloque', 'bloques')}` : ''}${lugar.minuto != null ? ` desde las ${toTime(lugar.minuto)}` : ''} el ${fmtDay(lugar.fecha)}.${fuera ? ' Una parte quedó en otra semana: mantiene la distancia en días.' : ''}${r.tareas_omitidas.length ? ' Las tareas ya completadas no se copiaron.' : ''}`);
  }
  function pedirBorrar() {
    const { session_ids, block_ids } = separar(sel);
    if (!session_ids.length && !block_ids.length) return;
    const hechas = session_ids.filter((id) => sessionById[id]?.estado === 'cerrada').length;
    const partes = [session_ids.length && plural(session_ids.length, 'sesión', 'sesiones'), block_ids.length && plural(block_ids.length, 'bloque', 'bloques')].filter(Boolean);
    setConfirmar(`¿Borrar ${partes.join(' y ')}?${hechas ? ` ${hechas === 1 ? 'Una ya está hecha y pierde' : `${hechas} ya están hechas y pierden`} su tiempo registrado.` : ''}`);
  }
  async function borrar(keys = sel) {
    setConfirmar(null);
    const ids = separar(keys);
    let r = null;
    if (await run(async () => { r = await api.post('/agenda/delete', ids); })) {
      setSel(new Set());
      setMsg(`Borré ${plural(r.sesiones, 'sesión', 'sesiones')}${r.bloques ? ` y ${plural(r.bloques, 'bloque', 'bloques')}` : ''}.${r.sueltas ? ` ${plural(r.sueltas, 'sesión quedó suelta', 'sesiones quedaron sueltas')} porque tenía tarea o historia.` : ''}`);
    }
  }
  async function cortar() {
    if (!hacerCopia()) return;
    // Lo hecho se copia pero no se borra: su tiempo queda registrado.
    const keys = new Set([...sel].filter((k) => !k.startsWith('s:') || sessionById[Number(k.slice(2))]?.estado !== 'cerrada'));
    await borrar(keys);
    setMsg('Cortado: pegalo con Ctrl+V sobre otro día u hora.');
  }

  // Atajos de teclado, como en cualquier calendario.
  useEffect(() => {
    if (!data) return undefined;
    function onKey(e) {
      if (modal || escribiendo(e.target)) return;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (k === 'escape') { limpiar(); return; }
      if (confirmar && k === 'enter') { e.preventDefault(); borrar(); return; }
      if ((k === 'delete' || k === 'backspace') && sel.size) { e.preventDefault(); if (confirmar) borrar(); else pedirBorrar(); return; }
      if (!mod) return;
      if (k === 'c' && sel.size) { e.preventDefault(); const c = hacerCopia(); if (c) setMsg(`Copié ${plural(c.sesiones, 'sesión', 'sesiones')}${c.bloques ? ` y ${plural(c.bloques, 'bloque', 'bloques')}` : ''}. Pegalas con Ctrl+V sobre otro día u hora.`); }
      else if (k === 'x' && sel.size) { e.preventDefault(); cortar(); }
      else if (k === 'v' && clip) { e.preventDefault(); pegarEn(destino()); }
      else if (k === 'a') {
        e.preventDefault();
        setSel(new Set(data.week.days.flatMap((d) => [...d.blocks.map((b) => `b:${b.id}`), ...d.sessions.filter((s) => s.estado !== 'omitida').map((s) => `s:${s.id}`)])));
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // Lazo: arrastrar el mouse sobre el calendario elige todo lo que toca. Un bloque se elige tocando su nombre.
  function onPointerDown(e) {
    if (modal?.elegir) setModal(null);
    if (e.button !== 0 || e.pointerType !== 'mouse') return;
    const t = e.target;
    if (t.closest('button, a, input, select, textarea, label, [data-drag], .tg-session')) return;
    const el = t.closest('[data-sel]');
    if (el?.dataset.sel.startsWith('s:')) return; // la sesión se elige con su propio clic
    const sumar = e.ctrlKey || e.metaKey || e.shiftKey;
    const base = sumar ? new Set(sel) : new Set();
    const x0 = e.clientX;
    const y0 = e.clientY;
    const zona = e.currentTarget;
    let movido = false;
    const move = (ev) => {
      if (!movido && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return;
      movido = true;
      document.body.classList.add('lazo-activo');
      const r = { x0: Math.min(x0, ev.clientX), y0: Math.min(y0, ev.clientY), x1: Math.max(x0, ev.clientX), y1: Math.max(y0, ev.clientY) };
      setLazo(r);
      const next = new Set(base);
      for (const n of zona.querySelectorAll('[data-sel]')) {
        const hit = n.dataset.sel.startsWith('b:') ? n.querySelector('[data-sel-hit]') || (n.hasAttribute('data-sel-hit') ? n : null) : n;
        if (!hit) continue;
        const b = hit.getBoundingClientRect();
        if (b.right > r.x0 && b.left < r.x1 && b.bottom > r.y0 && b.top < r.y1) next.add(n.dataset.sel);
      }
      setSel(next);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.classList.remove('lazo-activo');
      setLazo(null);
      if (movido) return;
      if (el) elegir(el.dataset.sel, { ctrlKey: sumar });
      else if (!sumar) setSel(new Set());
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  async function onDragEnd({ active, over }) {
    setDragData(null);
    if (!over) return;
    const a = active.data.current;
    const to = over.data.current || {};
    const copia = puntero.current.copia;
    if (a.move_session_id) { // mover una sesión en el horario: queda con hora fija
      if (!to.tday) return;
      const s = sessionById[a.move_session_id];
      const col = document.querySelector(`[data-tday="${to.fecha}"]`);
      const arriba = active.rect.current.translated?.top;
      if (!s || !col || arriba == null) return;
      const minuto = redondear(desde + (arriba - col.getBoundingClientRect().top) / PX);
      const day = data.week.days.find((d) => d.fecha === to.fecha);
      await run(() => api.patch(`/sessions/${s.id}`, { ...(to.fecha !== s.fecha ? { fecha: to.fecha } : {}), hora: minuto, block_id: bloqueEn(day, minuto)?.id ?? null }));
      return;
    }
    const { task_id, from_session_id = null } = a;
    if (over.id === 'panel') {
      if (from_session_id) await run(() => api.del(`/sessions/${from_session_id}/tasks/${task_id}`));
      return;
    }
    const origen = copia ? null : from_session_id;
    if (to.session_id) {
      const grupo = sel.has(`s:${to.session_id}`) ? separar(sel).session_ids : [];
      if (grupo.length > 1) {
        if (await run(() => api.post('/agenda/assign', { task_id, session_ids: grupo, from_session_id: origen }))) {
          setMsg(`«${taskById[task_id]?.titulo}» quedó en ${grupo.length} sesiones.`);
        }
        return;
      }
      if (to.session_id === from_session_id) return;
      await run(() => api.put(`/sessions/${to.session_id}/task`, { task_id, from_session_id: origen }));
      return;
    }
    await run(async () => { // soltada en un bloque, un día o una hora: se crea una sesión con esa tarea
      const body = { fecha: to.fecha, block_id: to.block_id ?? null, template_id: data.templates[0]?.id ?? null };
      if (to.tday) {
        const minuto = minutoEn(to.fecha, puntero.current.y);
        Object.assign(body, { hora: minuto, block_id: bloqueEn(data.week.days.find((d) => d.fecha === to.fecha), minuto)?.id ?? null });
      }
      const r = await api.post('/sessions', body);
      await api.put(`/sessions/${r.sessions[0].id}/task`, { task_id, from_session_id: origen });
    });
  }

  if (!data) return <div className="loading">{error || 'Cargando la semana…'}</div>;
  const { week, tasks, types, templates, pred } = data;
  const c = week.counts;
  const delaSemana = week.days.flatMap((d) => d.sessions).filter((s) => s.estado !== 'omitida');
  const agendado = delaSemana.filter((s) => s.real_min == null && s.fecha >= week.today).reduce((acc, s) => acc + s.work_min_plan, 0);
  // Tareas que ya están en alguna sesión de esta semana y cuánto tiempo sin hacer tienen ahí.
  const enCalendario = new Set(delaSemana.flatMap((s) => s.task_ids || (s.tasks || []).map((t) => t.id)));
  const agendadoSemana = {};
  for (const s of delaSemana) {
    if (s.real_min != null || !s.task_ids?.length) continue;
    for (const id of s.task_ids) agendadoSemana[id] = (agendadoSemana[id] || 0) + s.work_min_plan / s.task_ids.length;
  }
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
    onSelect: elegir,
  };
  const nSel = separar(sel);
  const resumenSel = [nSel.session_ids.length && plural(nSel.session_ids.length, 'sesión', 'sesiones'), nSel.block_ids.length && plural(nSel.block_ids.length, 'bloque', 'bloques')].filter(Boolean).join(' y ');
  return (
    <DndContext sensors={sensors} collisionDetection={collision} onDragStart={({ active }) => setDragData(active.data.current)}
      onDragEnd={onDragEnd} onDragCancel={() => setDragData(null)}>
      <div className="planner-head">
        <div>
          <p className="indice">Semana</p>
          <h1 className="h1">Del {fmtDay(week.monday)} al {fmtDay(addDays(week.monday, 6))}</h1>
        </div>
        <div className="week-nav">
          <div className="choice vista" role="group" aria-label="Vista">
            <button className={vista === 'horario' ? 'on' : ''} onClick={() => setVista('horario')}>Horario</button>
            <button className={vista === 'lista' ? 'on' : ''} onClick={() => setVista('lista')}>Lista</button>
          </div>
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
      <div className={`planner${vista === 'horario' ? ' por-horario' : ''}`}>
        <TaskPanel tasks={tasks.filter((t) => t.estado === 'pendiente')} monday={week.monday} typeById={typeById} pred={pred} agendado={agendado}
          enCalendario={enCalendario} agendadoSemana={agendadoSemana}
          onToggle={toggle} onEdit={(task) => setModal({ task })} onNew={() => setModal({ task: { semana: week.monday } })} />
        <div className="cal-zona" onPointerDown={onPointerDown}>
          {vista === 'horario' ? (
            <TimeGrid week={week} horarios={horarios} desde={desde} hasta={hasta} sel={sel} typeById={typeById} tplById={tplById}
              onAddAt={(lugar) => setModal({ elegir: lugar })} {...handlers} />
          ) : (
            <div className="week-grid">
              {week.days.map((day, idx) => (
                <DayColumn key={day.fecha} day={day} idx={idx} isToday={day.fecha === week.today} isPast={day.fecha < week.today}
                  horario={horarios[day.fecha]} sel={sel} typeById={typeById} tplById={tplById} {...handlers} />
              ))}
            </div>
          )}
          <p className="muted small hint cal-hint">
            {vista === 'horario'
              ? 'Doble clic en una hora libre agrega una sesión o un evento. Arrastrá una sesión para fijarle la hora; las demás se acomodan solas alrededor de los eventos.'
              : 'Clic en una sesión la elige; con Ctrl o Shift, sumás más.'}
            {' '}Arrastrando sobre un espacio vacío elegís varias. Ctrl+C copia, Ctrl+V pega en el día bajo el mouse y Supr borra.
          </p>
        </div>
      </div>
      {lazo && <div className="lazo" style={{ left: lazo.x0, top: lazo.y0, width: lazo.x1 - lazo.x0, height: lazo.y1 - lazo.y0 }} aria-hidden="true" />}
      {(sel.size > 0 || clip) && (
        <div className="selbar" role="toolbar" aria-label="Selección">
          {confirmar ? (
            <>
              <span>{confirmar}</span>
              <button className="btn small danger" onClick={() => borrar()}>Sí, borrar</button>
              <button className="btn small ghost" onClick={() => setConfirmar(null)}>Cancelar</button>
            </>
          ) : (
            <>
              {sel.size > 0 && <span className="selbar-n">{resumenSel || plural(sel.size, 'elegida', 'elegidas')}</span>}
              {sel.size > 0 && (
                <>
                  <button className="btn small ghost" onClick={() => { const cc = hacerCopia(); if (cc) setMsg('Copiado: pegalo con Ctrl+V o con «Pegar en».'); }}>Copiar</button>
                  <button className="btn small ghost" onClick={cortar}>Cortar</button>
                  <button className="btn small ghost" onClick={pedirBorrar}>Borrar</button>
                </>
              )}
              {clip && (
                <label className="selbar-pegar">
                  <span className="muted small">{sel.size ? '' : `Copiado: ${[clip.sesiones && plural(clip.sesiones, 'sesión', 'sesiones'), clip.bloques && plural(clip.bloques, 'bloque', 'bloques')].filter(Boolean).join(' y ')} · `}Pegar en</span>
                  <select value="" onChange={(e) => e.target.value && pegarEn({ fecha: e.target.value, minuto: null })}>
                    <option value="">elegí el día…</option>
                    {week.days.map((d, i) => <option key={d.fecha} value={d.fecha}>{DIAS[i]} {fmtDay(d.fecha)}</option>)}
                  </select>
                </label>
              )}
              <button className="link muted selbar-x" onClick={() => { limpiar(); setClip(null); }} aria-label="Cerrar la selección">×</button>
            </>
          )}
        </div>
      )}
      <DragOverlay dropAnimation={null}>
        {dragged && <TaskCard task={dragged} type={typeById[dragged.type_id]} pred={pred} dragging />}
      </DragOverlay>
      {modal?.elegir && (
        <div className="menu flotante" style={{ left: Math.min(modal.elegir.x, window.innerWidth - 240), top: Math.min(modal.elegir.y, window.innerHeight - 120) }} role="dialog" aria-label="Agregar">
          <p className="muted small">{fmtDay(modal.elegir.fecha)} · {toTime(modal.elegir.minuto)}{modal.elegir.block ? ` · ${modal.elegir.block.nombre}` : ''}</p>
          <button className="btn small" onClick={() => setModal({ add: modal.elegir.fecha, block: modal.elegir.block, hora: modal.elegir.minuto })}>+ Sesión a las {toTime(modal.elegir.minuto)}</button>
          <button className="btn small ghost" onClick={() => setModal({ addBlock: modal.elegir.fecha, inicio: modal.elegir.minuto })}>+ Evento o bloque</button>
          <button className="link muted small" onClick={() => setModal(null)}>Cancelar</button>
        </div>
      )}
      {modal?.task && (
        <TaskEditor task={modal.task} types={types} listas={unicos('lista')} categorias={unicos('categoria')} pred={pred} semana={week.monday}
          onClose={() => setModal(null)} onSaved={cerrar} />
      )}
      {modal?.session && <SessionEditor session={modal.session} types={types} tasks={tasks} onClose={() => setModal(null)} onSaved={cerrar} onDeleted={cerrar} />}
      {modal?.add && (
        <SessionCreate fecha={modal.add} block={modal.block} hora={modal.hora} blocks={week.days.find((d) => d.fecha === modal.add)?.blocks || []}
          types={types} templates={templates} tasks={tasks} onClose={() => setModal(null)} onSaved={cerrar} />
      )}
      {(modal?.addBlock || modal?.editBlock) && (
        <BlockEditor block={modal.editBlock} fecha={modal.addBlock} inicio={modal.inicio} types={types} templates={templates} onClose={() => setModal(null)} onSaved={cerrar} />
      )}
      {toast}
    </DndContext>
  );
}
