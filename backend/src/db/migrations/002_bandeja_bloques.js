// Bandeja con puntaje, bloques del día, semana genérica y varias tareas por sesión.
// Solo agrega: no borra ni cambia datos existentes. `dw_sessions.task_id` queda sin uso
// (la relación vive en session_tasks) para poder volver atrás sin perder nada.

export async function up(knex) {
  await knex.schema.alterTable('tasks', (t) => {
    t.string('lista', 80); // proyecto o grupo: "The Cubing Bible"
    t.string('categoria', 60); // tipo de trabajo parecido, para predecir: "Guiones de videos"
    t.boolean('fija').notNullable().defaultTo(false); // rutina, obligatorias: no se puntúa
    t.boolean('wicked').notNullable().defaultTo(false); // sin final medible: no se predice
    t.string('criterio', 500); // cuándo se da por terminada
    t.integer('extra_min').notNullable().defaultTo(0); // tiempo real fuera de sesiones
    t.decimal('mvp_h', 8, 2); // totales de cada nivel; las diferencias se calculan
    t.decimal('mvp_p', 10, 2);
    t.decimal('max_h', 8, 2);
    t.decimal('max_p', 10, 2);
    t.boolean('nada').notNullable().defaultTo(false);
    t.string('semana', 10); // lunes de la semana elegida
    t.string('nivel', 8); // mvp | max
    t.index(['user_id', 'semana']);
  });

  await knex.schema.createTable('day_blocks', (t) => {
    t.increments('id');
    t.integer('user_id').unsigned().notNullable().references('users.id').onDelete('CASCADE');
    t.string('fecha', 10).notNullable();
    t.string('nombre', 80).notNullable();
    t.integer('inicio'); // minutos desde las 00:00
    t.integer('dur_min');
    t.boolean('hecho').notNullable().defaultTo(false);
    t.boolean('unico').notNullable().defaultTo(false); // compromiso de una sola vez: no va a la semana genérica
    t.index(['user_id', 'fecha']);
  });

  await knex.schema.alterTable('dw_sessions', (t) => {
    t.integer('block_id').unsigned().references('day_blocks.id').onDelete('SET NULL');
    t.integer('type_id').unsigned().references('task_types.id').onDelete('SET NULL'); // tipo propio, con o sin tarea
    t.boolean('sin_limite').notNullable().defaultTo(false);
    t.boolean('manual').notNullable().defaultTo(false); // cargada sin usar el timer
  });

  await knex.schema.createTable('session_tasks', (t) => {
    t.increments('id');
    t.integer('session_id').unsigned().notNullable().references('dw_sessions.id').onDelete('CASCADE');
    t.integer('task_id').unsigned().notNullable().references('tasks.id').onDelete('CASCADE');
    t.unique(['session_id', 'task_id']);
  });
  const rows = await knex('dw_sessions').whereNotNull('task_id').orderBy('id').select('id as session_id', 'task_id');
  for (let i = 0; i < rows.length; i += 200) await knex('session_tasks').insert(rows.slice(i, i + 200));

  await knex.schema.createTable('generic_weeks', (t) => {
    t.integer('user_id').unsigned().notNullable().primary().references('users.id').onDelete('CASCADE');
    t.text('dias').notNullable();
    t.boolean('auto').notNullable().defaultTo(true);
    t.bigInteger('updated_at').notNullable();
  });
  await knex.schema.createTable('generic_weeks_applied', (t) => {
    t.integer('user_id').unsigned().notNullable().references('users.id').onDelete('CASCADE');
    t.string('monday', 10).notNullable();
    t.primary(['user_id', 'monday']);
  });
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('generic_weeks_applied');
  await knex.schema.dropTableIfExists('generic_weeks');
  await knex.schema.dropTableIfExists('session_tasks');
  await knex.schema.alterTable('dw_sessions', (t) => { t.dropForeign('block_id'); t.dropForeign('type_id'); });
  await knex.schema.alterTable('dw_sessions', (t) => { t.dropColumns('block_id', 'type_id', 'sin_limite', 'manual'); });
  await knex.schema.dropTableIfExists('day_blocks');
  await knex.schema.alterTable('tasks', (t) => {
    t.dropColumns('lista', 'categoria', 'fija', 'wicked', 'criterio', 'extra_min', 'mvp_h', 'mvp_p', 'max_h', 'max_p', 'nada', 'semana', 'nivel');
  });
}
