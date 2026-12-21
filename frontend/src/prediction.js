// Cuánto va a llevar una tarea, según lo que de verdad llevaron las parecidas. Funciones puras.

/**
 * pred = GET /stats/prediction. Devuelve null si no hay con qué predecir:
 * tarea wicked (sin final medible), o sin estimado y sin categoría con datos.
 */
export function predecir(task, pred) {
  if (!task || task.wicked) return null;
  const cat = task.categoria && pred?.categorias.find((c) => c.categoria.toLowerCase() === task.categoria.trim().toLowerCase());
  if (task.estimado_min) {
    const ratio = cat?.ratio ?? pred?.general.ratio ?? null;
    return { min: Math.round(task.estimado_min * (ratio ?? 1)), ratio, fuente: cat?.ratio != null ? 'categoria' : ratio != null ? 'general' : 'estimado' };
  }
  if (cat?.mediana) return { min: cat.mediana, desde: cat.desde, hasta: cat.hasta, n: cat.n, fuente: 'categoria' };
  return null;
}

/** Lo que falta de un grupo de tareas: suma de predicciones menos lo ya hecho. */
export function faltaTotal(tasks, pred) {
  let min = 0;
  let sin = 0;
  let wicked = 0;
  for (const t of tasks) {
    if (t.wicked) { wicked += 1; continue; }
    const p = predecir(t, pred);
    if (p) min += Math.max(0, p.min - (t.hecho_min || 0));
    else sin += 1;
  }
  return { min, sin, wicked };
}
