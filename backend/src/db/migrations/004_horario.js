// Calendario por horario: una sesión puede tener una hora fija y cada usuario dice a qué hora arranca su día.
// Solo agrega columnas; no cambia datos existentes.

export async function up(knex) {
  await knex.schema.alterTable('dw_sessions', (t) => {
    t.integer('hora'); // minutos desde las 00:00; null = se acomoda sola en el horario
  });
  await knex.schema.alterTable('users', (t) => {
    t.integer('dia_inicio').notNullable().defaultTo(540); // 09:00: desde ahí se acomodan las sesiones sueltas
  });
}

export async function down(knex) {
  await knex.schema.alterTable('dw_sessions', (t) => { t.dropColumn('hora'); });
  await knex.schema.alterTable('users', (t) => { t.dropColumn('dia_inicio'); });
}
