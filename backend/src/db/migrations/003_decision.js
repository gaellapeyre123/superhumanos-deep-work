// Decisión rápida en la bandeja: la tarea se marca MVP o Max sin puntuarla.
// Solo agrega una columna; no cambia datos existentes.

export async function up(knex) {
  await knex.schema.alterTable('tasks', (t) => {
    t.string('decision', 4); // mvp | max | null (sin decidir: se puntúa)
  });
}

export async function down(knex) {
  await knex.schema.alterTable('tasks', (t) => { t.dropColumn('decision'); });
}
