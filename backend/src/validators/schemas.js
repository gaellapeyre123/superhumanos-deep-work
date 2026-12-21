import { z } from 'zod';

const id = z.coerce.number().int().positive();
const fecha = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha con formato YYYY-MM-DD');
const minutes = z.number().int().min(1).max(600);
const realMin = z.number().min(1, 'El tiempo tiene que ser de 1 minuto o más').max(1440, 'Una sesión no puede durar más de 24 horas');
const hora = z.number().int().min(0).max(1439);
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Color hexadecimal (#RRGGBB)');

export const params = {
  id: z.object({ id }),
  idItem: z.object({ id, itemId: id }),
  idObjective: z.object({ id, objectiveId: id }),
  idTask: z.object({ id, taskId: id }),
  idQuestion: z.object({ id: z.string().regex(/^(C|A|E|S|SI|O)\d{2}$/) }),
};

export const auth = {
  register: z.object({
    nombre: z.string().trim().min(1, 'Ingresá tu nombre').max(120),
    email: z.string().trim().email('Email inválido').max(190),
    password: z.string().min(8, 'La contraseña debe tener al menos 8 caracteres').max(200),
    timezone: z.string().max(64).optional(),
  }),
  login: z.object({ email: z.string().trim().email(), password: z.string().min(1).max(200) }),
};

export const settings = z.object({
  nombre: z.string().trim().min(1).max(120),
  timezone: z.string().max(64).refine((tz) => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } }, 'Zona horaria inválida'),
  work_min: minutes,
  break_min: z.number().int().min(0).max(120),
  valor_hora: z.number().min(0).max(1_000_000),
  moneda: z.string().trim().min(1).max(8),
  min_por_distraccion: z.number().int().min(0).max(60),
  objetivo_semanal: z.number().int().min(1).max(84),
  dia_inicio: hora,
  modo_cierre: z.enum(['simple', 'periodizado']),
}).partial().strict();

export const types = {
  create: z.object({ nombre: z.string().trim().min(1).max(60), color: color.optional() }),
  update: z.object({ nombre: z.string().trim().min(1).max(60), color, archivado: z.boolean() }).partial().strict(),
};

const horas = z.number().min(0).max(1000).nullable();
const puntos = z.number().min(0).max(100_000).nullable();
const taskFields = {
  titulo: z.string().trim().min(1, 'La tarea necesita un título').max(200),
  notas: z.string().max(5000).nullable(),
  type_id: id.nullable(),
  estimado_min: z.number().int().min(1).max(60_000).nullable(),
  lista: z.string().trim().max(80).nullable(),
  categoria: z.string().trim().max(60).nullable(),
  fija: z.boolean(),
  wicked: z.boolean(),
  criterio: z.string().trim().max(500).nullable(),
  extra_min: z.number().int().min(0).max(60_000),
  mvp_h: horas,
  mvp_p: puntos,
  max_h: horas,
  max_p: puntos,
  nada: z.boolean(),
  decision: z.enum(['mvp', 'max']).nullable(),
  semana: fecha.nullable(),
};
const taskCreate = z.object(taskFields).partial().required({ titulo: true });

export const tasks = {
  query: z.object({ estado: z.enum(['pendiente', 'completada', 'archivada']).optional() }),
  create: taskCreate,
  update: z.object({ ...taskFields, estado: z.enum(['pendiente', 'completada', 'archivada']) }).partial().strict(),
  bulk: z.object({
    tasks: z.array(taskCreate).max(300).default([]),
    blocks: z.array(z.object({ fecha, nombre: z.string().trim().min(1).max(200), inicio: z.number().int().min(0).max(1439), dur_min: z.number().int().min(5).max(1440).default(60) })).max(60).default([]),
  }),
  plan: z.object({
    semana: fecha,
    tasks: z.array(z.object({ id, nivel: z.enum(['mvp', 'max']).nullable(), estimado_min: z.number().int().min(1).max(60_000).nullish() })).max(500),
  }),
};

const block = {
  fecha,
  nombre: z.string().trim().min(1, 'El bloque necesita un nombre').max(80),
  inicio: z.number().int().min(0).max(1439).nullable(),
  dur_min: z.number().int().min(5).max(1440).nullable(),
  hecho: z.boolean(),
  unico: z.boolean(),
};
export const blocks = {
  create: z.object({
    fecha: block.fecha, nombre: block.nombre, inicio: block.inicio.optional(), dur_min: block.dur_min.optional(),
    sesiones: z.number().int().min(0).max(12).default(0), template_id: id.nullish(), type_id: id.nullish(), sin_limite: z.boolean().default(false),
    unico: z.boolean().default(false),
  }),
  update: z.object(block).partial().strict(),
  generic: z.object({ monday: fecha }),
  genericAuto: z.object({ auto: z.boolean() }),
};

// Selección del calendario y control desde el chat: varias cosas en un solo pedido.
export const agenda = {
  paste: z.object({
    blocks: z.array(z.object({
      ref: z.number().int(), fecha, nombre: block.nombre, inicio: hora.nullish(), dur_min: z.number().int().min(5).max(1440).nullish(), unico: z.boolean().default(false),
    })).max(60).default([]),
    sessions: z.array(z.object({
      fecha, block_ref: z.number().int().nullish(), block_id: id.nullish(), template_id: id.nullish(), type_id: id.nullish(),
      work_min_plan: minutes.optional(), break_min_plan: z.number().int().min(0).max(120).optional(), sin_limite: z.boolean().default(false),
      hora: hora.nullish(), task_ids: z.array(id).max(20).default([]),
    })).max(120).default([]),
  }),
  remove: z.object({ session_ids: z.array(id).max(300).default([]), block_ids: z.array(id).max(100).default([]) }),
  assign: z.object({ task_id: id, session_ids: z.array(id).min(1).max(84), from_session_id: id.nullish() }),
};

export const templates = {
  create: z.object({
    nombre: z.string().trim().min(1).max(80),
    work_min: minutes,
    break_min: z.number().int().min(0).max(120),
    type_id: id.nullish(),
    items: z.array(z.string().trim().min(1).max(200)).max(30).default([]),
  }),
  update: z.object({
    nombre: z.string().trim().min(1).max(80),
    work_min: minutes,
    break_min: z.number().int().min(0).max(120),
    type_id: id.nullable(),
    items: z.array(z.string().trim().min(1).max(200)).max(30),
  }).partial().strict(),
};

export const metrics = {
  create: z.object({ nombre: z.string().trim().min(1).max(60), tipo: z.enum(['escala', 'sino', 'numero', 'texto']) }),
  update: z.object({
    nombre: z.string().trim().min(1).max(60),
    tipo: z.enum(['escala', 'sino', 'numero', 'texto']),
    activa: z.boolean(),
    posicion: z.number().int().min(0).max(1000),
  }).partial().strict(),
};

export const sessions = {
  week: z.object({ start: fecha.optional() }),
  create: z.object({ fecha, template_id: id.nullish(), cantidad: z.number().int().min(1).max(12).default(1), block_id: id.nullish(), task_id: id.nullish(), type_id: id.nullish(), sin_limite: z.boolean().default(false),
    work_min_plan: minutes.optional(), break_min_plan: z.number().int().min(0).max(120).optional(), hora: hora.nullish() }),
  update: z.object({
    fecha, template_id: id.nullable(), work_min_plan: minutes, break_min_plan: z.number().int().min(0).max(120),
    block_id: id.nullable(), type_id: id.nullable(), sin_limite: z.boolean(), hora: hora.nullable(),
    real_min: realMin, resumen: z.string().max(5000).nullable(), sesion_completada: z.boolean(),
  }).partial().strict(),
  manual: z.object({
    fecha, real_min: realMin, task_ids: z.array(id).max(20).default([]), block_id: id.nullish(), type_id: id.nullish(),
    inicio: z.number().int().min(0).max(1439).nullish(), resumen: z.string().max(5000).nullish(), sesion_completada: z.boolean().default(true),
  }),
  assign: z.object({ task_id: id, from_session_id: id.nullish() }),
  postit: z.object({
    objetivo: z.string().trim().max(1000).nullish(),
    estimado_min: z.number().int().min(1).max(600).nullish(),
  }),
  checklist: z.object({ hecho: z.boolean() }),
  objective: z.object({ texto: z.string().trim().min(1).max(300) }),
  objectiveUpdate: z.object({ texto: z.string().trim().min(1).max(300), logrado: z.boolean() }).partial().strict(),
  distraction: z.object({ nota: z.string().trim().max(300).nullish() }),
  distractionUpdate: z.object({ nota: z.string().trim().max(300).nullable(), volvio: z.boolean() }).partial().strict(),
};

const commonClose = {
  sesion_completada: z.boolean({ required_error: 'Indicá si completaste la sesión' }),
  tarea_completada: z.enum(['si', 'no', 'parcial']).nullish(),
  tareas: z.array(z.object({ id, estado: z.enum(['si', 'no', 'parcial']) })).max(20).optional(),
  resumen: z.string().max(5000).nullish(),
  objetivos: z.array(z.object({ id, logrado: z.boolean() })).default([]),
  metricas: z.array(z.object({ metric_id: id, valor: z.union([z.string().max(500), z.number(), z.boolean()]).nullable() })).default([]),
  ajuste: z.string().max(1000).nullish(),
};

export const closures = {
  simple: z.object(commonClose),
  open: z.object({ session_id: id }),
  answer: z.object({
    respuesta: z.enum(['si', 'no', 'na']).nullable(),
    dato: z.object({ estimado_min: z.number().min(1).max(600) }).nullish(),
  }),
  confirm: z.object({
    ...commonClose,
    respuestas: z.array(z.object({
      item_id: id,
      respuesta: z.enum(['si', 'no', 'na']).nullish(),
      dato: z.object({ estimado_min: z.number().min(1).max(600) }).nullish(),
    })).default([]),
    por_que: z.string().max(2000).nullish(),
  }),
};

export const bank = { update: z.object({ activa: z.boolean() }).strict() };
export const weekQuery = z.object({ start: fecha.optional() });
