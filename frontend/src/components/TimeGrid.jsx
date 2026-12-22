// Vista por horario de la semana: cada día dividido en horas, con bloques, eventos y sesiones en su lugar.
import { useEffect, useState } from 'react';
import { useDraggable, useDroppable } from '@dnd-kit/core';
import { DIAS, ESTADOS, fmtDay, toTime } from '../lib.js';
import { bloqueEn, claseBloque, claseSesion, minutosDe, PX, redondear } from '../agenda.js';

function useAhora() {
  const [ahora, setAhora] = useState(() => minutosDe(Date.now()));
  useEffect(() => {
    const t = setInterval(() => setAhora(minutosDe(Date.now())), 60000);
    return () => clearInterval(t);
  }, []);
  return ahora;
}

function TimeSession({ s, h, desde, index, enBloque, typeById, tplById, selected, onSelect, onOpen, onEdit }) {
  const drop = useDroppable({ id: `session-${s.id}`, disabled: s.estado === 'omitida', data: { session_id: s.id } });
  const drag = useDraggable({ id: `smove-${s.id}`, disabled: s.estado !== 'planificada', data: { move_session_id: s.id } });
  const ref = (n) => { drop.setNodeRef(n); drag.setNodeRef(n); };
  const t = drag.transform;
  const alto = Math.max(22, (h.fin - h.inicio) * PX);
  const descanso = (h.finDescanso - h.fin) * PX;
  const type = typeById[s.type_id ?? tplById[s.template_id]?.type_id];
  return (
    <div ref={ref} {...drag.listeners} {...drag.attributes} data-sel={`s:${s.id}`}
      className={['tg-session', `k-${claseSesion(s, typeById)}`, s.tasks.length ? 'has-task' : 'no-task', `st-${s.estado}`, selected ? 'sel' : '', drop.isOver ? 'over' : '',
        h.fuera ? 'fuera' : '', enBloque ? 'en-bloque' : '', drag.isDragging ? 'dragging' : ''].join(' ')}
      style={{ top: (h.inicio - desde) * PX, height: alto, transform: t ? `translate3d(${t.x}px, ${t.y}px, 0)` : undefined }}
      onClick={(e) => !e.target.closest('button') && onSelect(`s:${s.id}`, e)}
      onDoubleClick={(e) => { e.stopPropagation(); onEdit(s); }}
      title={h.fuera ? 'No entra en el horario de su bloque' : h.fija ? 'Hora fija' : 'Se acomoda sola: arrastrala para fijarle la hora'}>
      <div className="tg-s-head">
        <span className="slot-n">S{index + 1}</span>
        <span className="tg-time">{toTime(h.inicio)}–{toTime(h.fin % 1440)}{h.fija && s.estado === 'planificada' ? ' · fija' : ''}</span>
        {s.estado !== 'omitida' && (
          <button className="tg-open" onClick={() => onOpen(s)} aria-label={`Abrir sesión ${index + 1}`} title={s.estado === 'cerrada' ? 'Ver' : 'Abrir'}>›</button>
        )}
      </div>
      {s.tasks.length
        ? s.tasks.map((x) => (
          <div key={x.id} className={`tg-s-task${x.estado === 'completada' ? ' tachada' : ''}`}>
            <span className="dot" style={{ background: typeById[x.type_id]?.color || '#666' }} />{x.titulo}
          </div>
        ))
        : <div className="tg-s-task muted">{s.estado !== 'planificada' ? ESTADOS[s.estado] : type?.nombre || 'Sin tarea'}</div>}
      {descanso > 3 && <div className="tg-break" style={{ height: descanso }} aria-hidden="true" />}
    </div>
  );
}

function TimeDay({ day, isToday, isPast, horario, orden, desde, hasta, ahora, sel, onAddAt, onEditBlock, ...rest }) {
  const { setNodeRef, isOver } = useDroppable({ id: `tday-${day.fecha}`, data: { fecha: day.fecha, tday: true } });
  const conHora = day.blocks.filter((b) => b.inicio != null);
  const llenos = new Set(day.sessions.map((s) => s.block_id).filter(Boolean)); // bloques con sesiones adentro
  const top = (m) => (m - desde) * PX;
  function dobleClick(e) {
    if (e.target.closest('.tg-session, button')) return;
    if (e.target.closest('.tg-block-name')) {
      const b = day.blocks.find((x) => `b:${x.id}` === e.target.closest('[data-sel]')?.dataset.sel);
      if (b) onEditBlock(b);
      return;
    }
    const r = e.currentTarget.getBoundingClientRect();
    const min = redondear(desde + (e.clientY - r.top) / PX);
    onAddAt({ fecha: day.fecha, minuto: min, block: bloqueEn(day, min), x: e.clientX, y: e.clientY });
  }
  return (
    <div ref={setNodeRef} data-tday={day.fecha} data-fecha={day.fecha} onDoubleClick={dobleClick}
      className={`tg-day${isToday ? ' today' : ''}${isPast ? ' past' : ''}${isOver ? ' over' : ''}`}>
      {conHora.map((b) => (
        <div key={b.id} data-sel={`b:${b.id}`} className={`tg-block k-${claseBloque(b, day.sessions, rest.typeById)}${b.hecho ? ' done' : ''}${llenos.has(b.id) ? ' contenedor' : ''}${sel.has(`b:${b.id}`) ? ' sel' : ''}`}
          style={{ top: top(b.inicio), height: Math.max(18, (b.dur_min || 60) * PX) }}>
          <span className="tg-block-name" data-sel-hit title="Doble clic para editar">{b.nombre}</span>
          <span className="tg-time">{toTime(b.inicio)}–{toTime((b.inicio + (b.dur_min || 60)) % 1440)}</span>
        </div>
      ))}
      {day.sessions.filter((s) => horario[s.id]).map((s) => (
        <TimeSession key={s.id} s={s} h={horario[s.id]} desde={desde} index={orden.indexOf(s.id)} enBloque={conHora.some((b) => b.id === s.block_id)}
          selected={sel.has(`s:${s.id}`)} {...rest} />
      ))}
      {isToday && ahora >= desde && ahora <= hasta && <div className="tg-now" style={{ top: top(ahora) }} aria-hidden="true" />}
    </div>
  );
}

export function TimeGrid({ week, horarios, desde, hasta, sel, ...rest }) {
  const ahora = useAhora();
  const horas = [];
  for (let m = desde; m < hasta; m += 60) horas.push(m);
  return (
    <div className="tgrid">
      <div className="tg-row tg-head">
        <div className="tg-gutter" />
        {week.days.map((d, i) => (
          <div key={d.fecha} className={`tg-dayhead${d.fecha === week.today ? ' today' : ''}`}>
            <span className="day-name">{DIAS[i]}</span><span className="day-date">{fmtDay(d.fecha)}</span>
          </div>
        ))}
      </div>
      <div className="tg-row tg-allday">
        <div className="tg-gutter muted small">sin hora</div>
        {week.days.map((d) => (
          <div key={d.fecha} className="tg-alldaycell" data-fecha={d.fecha}>
            {d.blocks.filter((b) => b.inicio == null).map((b) => (
              <div key={b.id} data-sel={`b:${b.id}`} data-sel-hit className={`tg-chip k-${claseBloque(b, d.sessions, rest.typeById)}${sel.has(`b:${b.id}`) ? ' sel' : ''}`}
                onDoubleClick={() => rest.onEditBlock(b)} title="Bloque sin hora: sus sesiones se acomodan en el tiempo libre">{b.nombre}</div>
            ))}
          </div>
        ))}
      </div>
      <div className="tg-row tg-body" style={{ height: (hasta - desde) * PX }}>
        <div className="tg-gutter">
          {horas.map((m) => <span key={m} className="tg-hour" style={{ top: (m - desde) * PX }}>{toTime(m)}</span>)}
        </div>
        {week.days.map((d) => {
          const h = horarios[d.fecha] || {};
          // S1, S2… en orden de hora, como se ven.
          const orden = d.sessions.filter((s) => h[s.id]).sort((a, b) => h[a.id].inicio - h[b.id].inicio).map((s) => s.id);
          return (
            <TimeDay key={d.fecha} day={d} isToday={d.fecha === week.today} isPast={d.fecha < week.today} horario={h} orden={orden}
              desde={desde} hasta={hasta} ahora={ahora} sel={sel} {...rest} />
          );
        })}
      </div>
    </div>
  );
}

