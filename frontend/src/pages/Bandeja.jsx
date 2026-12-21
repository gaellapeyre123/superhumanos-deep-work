import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api.js';
import { addDays, fmtDay, fmtMin, mondayOf, todayStr, weekday } from '../lib.js';
import { calcular, fmtH, fmtN, horasDecididas, leerNum, norm, parseLista, partes, pasos } from '../priorities.js';
import TaskEditor, { useComplete } from '../components/TaskEditor.jsx';

const EJEMPLO = `Eventos

* Miércoles 13hs Charla

Mi proyecto:

* Escribir la oferta
* Anuncios
   * Probar tres ángulos

Rutina:

* Entrenamiento`;
const PASO = { mvp: 'MVP', subir: 'Subir a Max', todo: 'Max directo' };

/** Agrupa por lista respetando el orden en que aparecieron. */
function agrupar(tasks) {
  const map = new Map();
  for (const t of [...tasks].sort((a, b) => a.id - b.id)) {
    const k = t.lista || 'Sin lista';
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(t);
  }
  return [...map.entries()];
}

// ── 1 · Lista ─────────────────────────────────────────────────
function Pegar({ types, onDone, abierto }) {
  const [open, setOpen] = useState(abierto);
  const [texto, setTexto] = useState('');
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const grupos = useMemo(() => parseLista(texto), [texto]);
  const total = grupos.reduce((a, g) => a + g.tareas.length, 0);
  async function agregar() {
    setBusy(true);
    setMsg(null);
    const hoy = todayStr();
    const activos = types.filter((t) => !t.archivado);
    const tasks = [];
    const blocks = [];
    for (const g of grupos) {
      const tipo = activos.find((t) => norm(t.nombre) === norm(g.nombre)) || activos[0];
      for (const t of g.tareas) {
        // Con día y hora es un compromiso: va directo al calendario, en la próxima fecha que caiga ese día.
        if (t.dia != null) blocks.push({ fecha: addDays(hoy, (t.dia - weekday(hoy) + 7) % 7), nombre: t.titulo, inicio: t.inicio, dur_min: Math.min(60, 1440 - t.inicio) });
        else tasks.push({ titulo: t.titulo, lista: g.nombre.slice(0, 80), notas: t.notas.join('\n').slice(0, 5000) || null, fija: g.fijo, type_id: g.fijo ? null : tipo?.id ?? null });
      }
    }
    try {
      const r = await api.post('/tasks/bulk', { tasks, blocks });
      setTexto('');
      setOpen(false);
      setMsg({ ok: `Agregué ${r.creadas} tareas${r.bloques ? ` y ${r.bloques} eventos en tu semana` : ''}.${r.repetidas ? ` ${r.repetidas} ya estaban.` : ''} Lo que sigue es puntuarlas.` });
      onDone();
    } catch (e) { setMsg({ error: e.message }); }
    setBusy(false);
  }
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Pegá tu lista</h2>
        <button className="link muted" onClick={() => setOpen(!open)}>{open ? 'Ocultar' : 'Abrir'}</button>
      </div>
      {open && (
        <div className="stack">
          <textarea rows={10} value={texto} onChange={(e) => setTexto(e.target.value)} placeholder={EJEMPLO} aria-label="Lista de tareas" />
          <p className="muted small">Un título por grupo y las tareas con viñetas. Lo que tenga día y hora va directo a tu semana; las rutinas y obligatorias quedan fijas y no se puntúan.</p>
          {total > 0 && <p className="small">{grupos.map((g) => `${g.nombre} (${g.tareas.length})`).join(' · ')}</p>}
          <div><button className="btn primary" disabled={!total || busy} onClick={agregar}>{total ? `Dividir en ${total} tareas` : 'Dividir'}</button></div>
        </div>
      )}
      {msg?.ok && <p className="ok" role="status">{msg.ok}</p>}
      {msg?.error && <p className="error" role="alert">{msg.error}</p>}
    </section>
  );
}

function Fila({ t, type, hoyLunes, onToggle, onEdit, onSplit }) {
  const p = t.estado === 'pendiente' ? partes({ titulo: t.titulo, notas: t.notas ? t.notas.split('\n').filter(Boolean) : [] }) : [];
  const meta = [
    type?.nombre, t.categoria, t.estimado_min && !t.wicked ? `estimado ${fmtMin(t.estimado_min)}` : null,
    t.hecho_min ? `hecho ${fmtMin(t.hecho_min)}` : null, t.agendado_min ? `agendado ${fmtMin(t.agendado_min)}` : null,
  ].filter(Boolean).join(' · ');
  return (
    <li className={`in-row${t.estado === 'completada' ? ' done' : ''}`}>
      <input type="checkbox" checked={t.estado === 'completada'} onChange={() => onToggle(t)} aria-label={`Completar ${t.titulo}`} />
      <button className="in-main" onClick={() => onEdit(t)}>
        <span className="in-title"><span className="dot" style={{ background: type?.color || '#666' }} />{t.titulo}</span>
        <span className="task-meta">{meta}</span>
      </button>
      <span className="in-tags">
        {t.wicked && <span className="badge">wicked</span>}
        {t.fija && <span className="badge">fija</span>}
        {t.semana && t.estado === 'pendiente' && <span className="badge solid">{t.semana === hoyLunes ? 'esta semana' : `semana del ${fmtDay(t.semana)}`}{t.nivel ? ` · ${t.nivel === 'max' ? 'Max' : 'MVP'}` : ''}</span>}
        {p.length > 1 && <button className="link muted" title={p.join('\n')} onClick={() => onSplit(t, p)}>Separar en {p.length}</button>}
      </span>
    </li>
  );
}

function Lista({ tasks, types, onReload, onError, onEdit, onToggle }) {
  const [q, setQ] = useState('');
  const [ver, setVer] = useState('pendiente');
  const [nuevo, setNuevo] = useState('');
  const typeById = Object.fromEntries(types.map((t) => [t.id, t]));
  const hoyLunes = mondayOf(todayStr());
  const list = tasks.filter((t) => t.estado === ver && (!q || norm(`${t.titulo} ${t.lista || ''} ${t.categoria || ''}`).includes(norm(q))));
  const run = async (fn) => { try { await fn(); } catch (e) { onError(e.message); } onReload(); };
  const split = (t, p) => run(async () => {
    await api.post('/tasks/bulk', { tasks: p.map((titulo) => ({ titulo: titulo.slice(0, 200), lista: t.lista, type_id: t.type_id, categoria: t.categoria, fija: t.fija })) });
    await api.del(`/tasks/${t.id}`);
  });
  return (
    <>
      <Pegar types={types} abierto={tasks.length === 0} onDone={onReload} />
      <section className="panel">
        <form className="row in-new" onSubmit={(e) => {
          e.preventDefault();
          if (nuevo.trim()) run(async () => { await api.post('/tasks', { titulo: nuevo, type_id: types.find((t) => !t.archivado)?.id ?? null }); setNuevo(''); });
        }}>
          <input value={nuevo} onChange={(e) => setNuevo(e.target.value)} placeholder="Agregar una tarea…" aria-label="Nueva tarea" maxLength={200} />
          <button className="btn small">Agregar</button>
          <button type="button" className="btn small ghost" onClick={() => onEdit({ titulo: nuevo })}>Con detalle</button>
        </form>
        <div className="row in-filter">
          <div className="choice">
            <button className={ver === 'pendiente' ? 'on' : ''} onClick={() => setVer('pendiente')}>Pendientes</button>
            <button className={ver === 'completada' ? 'on' : ''} onClick={() => setVer('completada')}>Completadas</button>
          </div>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar…" aria-label="Buscar tareas" />
        </div>
        {list.length === 0 && <p className="muted">{q ? 'Nada coincide con la búsqueda.' : ver === 'pendiente' ? 'La bandeja está vacía.' : 'Todavía no completaste tareas.'}</p>}
        {agrupar(list).map(([nombre, items]) => {
          const fijas = items.every((t) => t.fija);
          return (
            <div key={nombre} className="in-group">
              <div className="in-group-head">
                <h3>{nombre} <span className="muted small">{items.length}</span></h3>
                {ver === 'pendiente' && <button className="link muted" onClick={() => run(() => Promise.all(items.map((t) => api.patch(`/tasks/${t.id}`, { fija: !fijas }))))}>{fijas ? 'Puntuar este grupo' : 'No puntuar este grupo'}</button>}
              </div>
              <ul className="in-list">
                {items.map((t) => <Fila key={t.id} t={t} type={typeById[t.type_id]} hoyLunes={hoyLunes} onToggle={onToggle} onEdit={onEdit} onSplit={split} />)}
              </ul>
            </div>
          );
        })}
      </section>
    </>
  );
}

// ── 2 · Puntuar ───────────────────────────────────────────────
const CAMPOS = [['mvp_h', 'MVP · horas'], ['mvp_p', 'MVP · puntos'], ['max_h', 'Max · horas'], ['max_p', 'Max · puntos']];
const txt = (n) => (n == null ? '' : String(n).replace('.', ','));

const NIVEL = { mvp: 'MVP', max: 'Max' };

function Puntaje({ t, onPatch }) {
  const [v, setV] = useState(() => Object.fromEntries(CAMPOS.map(([k]) => [k, txt(t[k])])));
  const puntuada = CAMPOS.some(([k]) => t[k] != null);
  const [abierto, setAbierto] = useState(puntuada);
  // Decidir rápido (MVP, Max o Nada) o puntuar para las decisiones difíciles.
  const modo = t.nada ? 'nada' : t.decision || (abierto ? 'puntuar' : null);
  const decidir = (d) => { setAbierto(false); onPatch(t.id, { decision: t.decision === d ? null : d, nada: false }); };
  const vivo = { id: t.id, ...Object.fromEntries(CAMPOS.map(([k]) => [k, leerNum(v[k])])) };
  const { pasos: ps, aviso } = pasos(vivo);
  const subir = ps.find((p) => p.tipo === 'subir');
  const hd = t.decision ? horasDecididas({ ...vivo, decision: t.decision }) : null;
  const guardar = (k) => { if (vivo[k] !== t[k] && (vivo[k] != null || !v[k].trim())) onPatch(t.id, { [k]: vivo[k], ...(vivo[k] ? { nada: false } : {}) }); };
  // Se guarda al salir del campo y también solo, medio segundo después de dejar de escribir.
  useEffect(() => {
    const id = setTimeout(() => CAMPOS.forEach(([k]) => guardar(k)), 500);
    return () => clearTimeout(id);
  }, [v]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <li className={`score${t.nada ? ' nada' : ''}${modo ? '' : ' undecided'}`}>
      <div className="score-title">
        <strong>{t.titulo}</strong>
        <span className="muted small">
          {t.nada ? 'No se hace esta semana.'
            : t.decision ? `${NIVEL[t.decision]}, decidido. ${hd ? `Ocupa ${fmtH(hd)}.` : 'Sin horas: no descuenta tiempo.'}`
            : !modo ? 'Sin decidir'
            : aviso || (ps.length ? ps.map((p) => (p.tipo === 'subir' ? `subir a Max suma ${fmtH(p.horas)} y ${fmtN(p.puntos)} puntos: ${fmtN(p.ratio)} por hora` : `${PASO[p.tipo]}: ${fmtN(p.ratio)} por hora`)).join(' · ') : 'Sin puntuar')}
          {!subir && ps[0]?.tipo === 'todo' && !aviso && leerNum(v.mvp_h) ? ' (rinde más por hora que el MVP)' : ''}
        </span>
      </div>
      <div className="score-pick" role="group" aria-label={`Decisión para ${t.titulo}`}>
        {[['mvp', 'MVP'], ['max', 'Max']].map(([d, l]) => (
          <button key={d} className={`chip${t.decision === d && !t.nada ? ' on' : ''}`} aria-pressed={t.decision === d && !t.nada} onClick={() => decidir(d)}>{l}</button>
        ))}
        <button className={`chip${t.nada ? ' on' : ''}`} aria-pressed={t.nada} onClick={() => { setAbierto(false); onPatch(t.id, { nada: !t.nada, decision: null }); }}>Nada</button>
        <button className={`chip${modo === 'puntuar' ? ' on' : ''}`} aria-pressed={modo === 'puntuar'} onClick={() => { setAbierto(true); if (t.decision || t.nada) onPatch(t.id, { decision: null, nada: false }); }}>Puntuar</button>
      </div>
      {(modo === 'puntuar' || t.decision) && !t.nada && <div className="score-in">
        {CAMPOS.filter(([k]) => modo === 'puntuar' || k === `${t.decision}_h`).map(([k, label]) => (
          <label key={k}><span>{label}</span>
            <input inputMode="decimal" value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} onBlur={() => guardar(k)}
              aria-label={`${label} de ${t.titulo}`} aria-invalid={Boolean(v[k].trim()) && vivo[k] == null} />
          </label>
        ))}
        {t.decision && <span className="muted small">opcional: si las ponés, se descuentan de tus horas</span>}
      </div>}
    </li>
  );
}

function Puntuar({ tasks, onPatch, onNext }) {
  const list = tasks.filter((t) => t.estado === 'pendiente' && !t.fija);
  const faltan = list.filter((t) => !t.nada && !t.decision && !pasos(t).pasos.length).length;
  const decididas = list.filter((t) => t.nada || t.decision).length;
  return (
    <section className="panel">
      <p className="muted small score-help">Si ya sabés la respuesta, marcá <strong>MVP</strong>, <strong>Max</strong> o <strong>Nada</strong>: entra así, sin puntaje. Usá <strong>Puntuar</strong> para las decisiones difíciles y poné los <strong>totales</strong> de cada nivel; la diferencia la calcula la app. Si el MVP lleva 1 h y vale 10, y el Max lleva 10 h y vale 25, escribí 1, 10, 10 y 25. Para los puntos sirve la escala 1, 3, 10, 30, 100. Se guarda solo.</p>
      {list.length === 0 && <p className="muted">No hay tareas para puntuar. Agregalas en Lista.</p>}
      {agrupar(list).map(([nombre, items]) => (
        <div key={nombre} className="in-group">
          <div className="in-group-head"><h3>{nombre}</h3></div>
          <ul className="in-list">{items.map((t) => <Puntaje key={t.id} t={t} onPatch={onPatch} />)}</ul>
        </div>
      ))}
      <div className="sticky-foot">
        <button className="btn primary" disabled={!list.length} onClick={onNext}>Calcular</button>
        <span className="muted small">{decididas ? `${decididas} decididas · ` : ''}{faltan ? `${faltan} sin decidir ni puntuar: no entran` : 'Todo listo'}</span>
      </div>
    </section>
  );
}

// ── 3 · Orden ─────────────────────────────────────────────────
function Orden({ tasks, onError, onBack }) {
  const navigate = useNavigate();
  const [horas, setHoras] = useState(() => localStorage.getItem('dw.horas') || '');
  const [semana, setSemana] = useState(mondayOf(todayStr()));
  const pend = tasks.filter((t) => t.estado === 'pendiente');
  const byId = Object.fromEntries(pend.map((t) => [t.id, t]));
  const r = calcular(pend.map((t) => ({ ...t, fijo: t.fija })), leerNum(horas));
  const fijas = pend.filter((t) => t.fija);
  const nivel = (n) => Object.keys(r.nivel).filter((id) => r.nivel[id] === n && (n !== 'nada' || !r.sinPuntuar.includes(Number(id)))).map((id) => byId[id]);
  const elegidas = [...nivel('max'), ...nivel('mvp')];
  const esta = mondayOf(todayStr());
  async function pasar() {
    try {
      await api.put('/tasks/plan', {
        semana,
        tasks: [
          ...elegidas.map((t) => ({ id: t.id, nivel: r.nivel[t.id], ...(t.wicked || !r.plan[t.id] ? {} : { estimado_min: Math.min(60000, Math.max(1, Math.round(r.plan[t.id] * 60))) }) })),
          ...fijas.map((t) => ({ id: t.id, nivel: null })),
        ],
      });
      navigate(`/?semana=${semana}`);
    } catch (e) { onError(e.message); }
  }
  if (!r.filas.length && !r.decididas.length) return <section className="panel"><p className="muted">Todavía no hay nada puntuado.</p><button className="btn" onClick={onBack}>Ir a Puntuar</button></section>;
  const max = r.filas[0]?.ratio || 1;
  const sinHoras = r.decididas.filter((d) => !d.horas).length;
  return (
    <>
      <section className="panel">
        <div className="orden-head">
          <label>¿Cuántas horas tenés?
            <input className="num" inputMode="decimal" value={horas} placeholder="sin corte" onChange={(e) => { setHoras(e.target.value); localStorage.setItem('dw.horas', e.target.value); }} />
          </label>
          <p className="muted small">Entran <strong>{fmtH(r.usadas)}</strong>{r.decididas.length ? `: ${fmtH(r.decididasHoras)} de lo decidido` : ''}{r.filas.length ? ` y ${fmtN(r.puntos)} puntos de lo puntuado` : ''}.{sinHoras ? (sinHoras === 1 ? ' Una decidida sin horas no descuenta tiempo.' : ` ${sinHoras} decididas sin horas no descuentan tiempo.`) : ''}{fijas.length ? ` Aparte van tus ${fijas.length} fijas: descontá su tiempo de las horas.` : ''}</p>
        </div>
        {r.excedidas && <p className="warn small">Lo decidido ya ocupa {fmtH(r.decididasHoras)}, más que tus horas: no queda lugar para lo puntuado.</p>}
        {r.decididas.length > 0 && (
          <>
            <h3 className="h3">Decididas <span className="muted small">{r.decididas.length} · entran primero</span></h3>
            <ul className="orden decididas">
              {r.decididas.map((d) => (
                <li key={d.item_id}>
                  <span className="orden-n">✓</span>
                  <span className="orden-t"><strong>{byId[d.item_id].titulo}</strong><span className="task-meta">{NIVEL[d.tipo]} · {d.horas ? fmtH(d.horas) : 'sin horas'}</span></span>
                </li>
              ))}
            </ul>
          </>
        )}
        {r.filas.length > 0 && r.decididas.length > 0 && <h3 className="h3">Por puntaje <span className="muted small">llenan las horas que quedan</span></h3>}
        <ol className="orden">
          {r.filas.map((f, i) => (
            <li key={`${f.item_id}-${f.tipo}`} className={f.entra ? '' : 'out'}>
              <span className="orden-n">{i + 1}</span>
              <span className="orden-t"><strong>{byId[f.item_id].titulo}</strong>
                <span className="task-meta">{PASO[f.tipo]} · {f.tipo === 'subir' ? '+' : ''}{fmtH(f.horas)} · {f.tipo === 'subir' ? '+' : ''}{fmtN(f.puntos)} puntos{f.entra ? '' : r.nivel[f.item_id] === 'nada' && f.tipo === 'subir' ? ' · no entra sin su MVP' : ' · no entra en tus horas'}</span>
                <span className="orden-bar"><span style={{ width: `${Math.max(2, (f.ratio / max) * 100)}%` }} /></span>
              </span>
              <span className="orden-r"><strong>{fmtN(f.ratio)}</strong><span className="task-meta">por hora</span></span>
            </li>
          ))}
        </ol>
      </section>
      <section className="panel">
        <div className="resumen">
          {[['Maximizar', nivel('max')], ['MVP', nivel('mvp')], ['Nada', nivel('nada')], ['Sin puntuar', r.sinPuntuar.map((id) => byId[id])]].map(([n, l]) => (
            <div key={n}><h3 className="h3">{n} <span className="muted small">{l.length}</span></h3><ul>{l.map((t) => <li key={t.id}>{t.titulo}</li>)}</ul></div>
          ))}
        </div>
        <div className="sticky-foot">
          <button className="btn primary" disabled={!elegidas.length} onClick={pasar}>Pasar a la semana</button>
          <select value={semana} onChange={(e) => setSemana(e.target.value)} aria-label="Semana de destino">
            <option value={esta}>Esta semana ({fmtDay(esta)})</option>
            <option value={addDays(esta, 7)}>La próxima ({fmtDay(addDays(esta, 7))})</option>
          </select>
          <span className="muted small">Reemplaza las que estaban elegidas para esa semana. Las que no entran siguen en la bandeja.</span>
        </div>
      </section>
    </>
  );
}

// ── Página ────────────────────────────────────────────────────
export default function Bandeja() {
  const [tab, setTab] = useState('lista');
  const [tasks, setTasks] = useState(null);
  const [types, setTypes] = useState([]);
  const [pred, setPred] = useState(null);
  const [edit, setEdit] = useState(null);
  const [error, setError] = useState(null);
  const [guardado, setGuardado] = useState(null);
  const cola = useRef(Promise.resolve());

  const load = useCallback(async () => {
    try {
      const [t, ty, p] = await Promise.all([api.get('/tasks'), api.get('/types'), api.get('/stats/prediction')]);
      setTasks(t.tasks); setTypes(ty.types); setPred(p);
    } catch (e) { setError(e.message); setTasks((x) => x || []); }
  }, []);
  useEffect(() => { load(); }, [load]);
  const [toggle, toast] = useComplete(load, setError);

  // Puntajes: se ven al instante y se guardan en orden, uno detrás del otro.
  const patch = (id, body) => {
    setError(null);
    setTasks((l) => l.map((t) => (t.id === id ? { ...t, ...body } : t)));
    setGuardado('Guardando…');
    cola.current = cola.current.then(() => api.patch(`/tasks/${id}`, body)).then(() => setGuardado('Guardado ✓'))
      .catch((e) => { setGuardado(null); setError(`No se guardó el último cambio: ${e.message}`); load(); });
  };

  if (!tasks) return <div className="loading">{error || 'Cargando tu bandeja…'}</div>;
  const pend = tasks.filter((t) => t.estado === 'pendiente');
  const unicos = (k) => [...new Set(tasks.map((t) => t[k]).filter(Boolean))];
  return (
    <div className="bandeja">
      <div className="planner-head">
        <div>
          <p className="indice">Bandeja de entrada</p>
          <h1 className="h1">{pend.length ? <>{pend.length} tareas. <span className="glow">Pocas importan.</span></> : 'Volcá todo lo que tenés en la cabeza.'}</h1>
        </div>
        <span className="muted small" role="status">{guardado}</span>
      </div>
      <div className="tabs" role="tablist">
        {[['lista', '1 · Lista'], ['puntuar', '2 · Puntuar'], ['orden', '3 · Orden']].map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>
        ))}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {tab === 'lista' && <Lista tasks={tasks} types={types} onReload={load} onError={setError} onEdit={setEdit} onToggle={toggle} />}
      {tab === 'puntuar' && <Puntuar tasks={tasks} onPatch={patch} onNext={() => { setTab('orden'); window.scrollTo(0, 0); }} />}
      {tab === 'orden' && <Orden tasks={tasks} onError={setError} onBack={() => setTab('puntuar')} />}
      {edit && <TaskEditor task={edit} types={types} listas={unicos('lista')} categorias={unicos('categoria')} pred={pred} semana={mondayOf(todayStr())}
        onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
      {toast}
    </div>
  );
}
