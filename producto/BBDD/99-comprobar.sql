-- La comprobación de que la instalación quedó entera. Se ejecuta al final, y existe por una razón
-- concreta: **el editor SQL de Supabase ejecuta solo lo que está seleccionado.** Si alguien pega un
-- archivo, se deja media selección sin querer y le da a correr, el editor contesta «Success» y la
-- instalación queda a medias. Esto es lo que convierte ese silencio en un error.
--
-- No cambia nada: solo mira y revienta si falta algo.
do $comprobar$
declare
  v_faltan text[] := '{}';
  v_tabla text;
  v_politicas integer;
  v_permisos text;
begin
  -- 1. El portero del producto.
  if to_regprocedure('public.lr_agente_mis_tenants()') is null then
    v_faltan := v_faltan || 'la función lr_agente_mis_tenants() (producto/BBDD/00-portero.sql)';
  end if;

  -- 2. Y el de la agencia, que aquí no debe estar. Si aparece, alguien ejecutó en este proyecto un
  --    archivo de la herramienta interna, y lo que viene detrás son políticas que dejan entrar a
  --    dos correos de Lima Retail a los datos de los clientes.
  if to_regprocedure('public.is_lr_suite_pending_user()') is not null then
    v_faltan := v_faltan || 'QUITAR is_lr_suite_pending_user(), que es el portero de la herramienta interna';
  end if;
  -- Los permisos por módulo de la Suite también se instalan provisionales y también se quitan.
  if to_regprocedure('public.lr_suite_tiene_modulo(text)') is not null
     or to_regprocedure('public.lr_suite_tiene_modulo(text[])') is not null then
    v_faltan := v_faltan || 'QUITAR lr_suite_tiene_modulo(), la llave de módulos de la herramienta interna';
  end if;

  -- 3. Las tablas.
  foreach v_tabla in array array[
    'lr_agente_tenants', 'lr_agente_numeros', 'lr_agente_miembros',
    'lr_suite_agenda_config', 'lr_suite_agenda_estandares', 'lr_suite_agenda_conocimiento',
    'lr_suite_agenda_conversaciones', 'lr_suite_agenda_mensajes', 'lr_suite_agenda_citas',
    'lr_suite_agenda_revisiones', 'lr_suite_agenda_solicitudes', 'lr_suite_agenda_log',
    -- Lo que añade 40-motor.sql: lo que el motor lee y lo que mide el gasto.
    'lr_suite_agenda_criterio', 'lr_agente_corridas', 'lr_suite_agente_uso',
    'lr_agente_consumo', 'lr_agente_leads_periodo', 'lr_agente_modulos_reglas',
    -- Lo que añade 60-temas.sql: los temas propios.
    'lr_agente_temas'
  ] loop
    if to_regclass('public.' || v_tabla) is null then
      v_faltan := v_faltan || ('la tabla ' || v_tabla);
    end if;
  end loop;

  -- 4. Las políticas del producto. Se cuentan por nombre: las del producto empiezan por «producto»
  --    y las de la Suite no, así que una base a medio portar se ve aquí.
  select count(*) into v_politicas
    from pg_policies
   where schemaname = 'public' and policyname like 'producto %';

  -- Nueve tablas de la agenda por cuatro políticas, más las dos de cuentas: 38. Y las cuatro de
  -- lr_suite_agenda_criterio, que entra con 40-motor.sql: 42. Y las cuatro de
  -- lr_agente_modulos_reglas, que entra con 50-modulos.sql: 46. Y las cuatro de lr_agente_temas, que entra
  -- con 60-temas.sql: 50.
  if v_politicas < 50 then
    v_faltan := v_faltan ||
      ('solo hay ' || v_politicas || ' políticas «producto …» de las 50 esperadas: la instalación quedó a medias');
  end if;

  -- Los módulos del agente (50-modulos.sql). Sin la tabla el panel no guarda ninguna regla; sin el
  -- trigger, el tope de 10 reglas por módulo solo existiría en el navegador; sin la columna, no hay
  -- interruptor y los cuatro módulos quedan siempre encendidos sin que nada lo avise.
  if to_regclass('public.lr_agente_modulos_reglas') is null then
    v_faltan := v_faltan || 'la tabla lr_agente_modulos_reglas (producto/BBDD/50-modulos.sql)';
  elsif not exists (
    select 1 from pg_trigger
     where tgrelid = 'public.lr_agente_modulos_reglas'::regclass
       and tgname = 'lr_agente_modulos_reglas_tope' and not tgisinternal
  ) then
    v_faltan := v_faltan || 'el trigger lr_agente_modulos_reglas_tope, que pone el tope de 10 reglas por módulo (producto/BBDD/50-modulos.sql)';
  end if;
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'lr_suite_agenda_config' and column_name = 'modulos_activos'
  ) then
    v_faltan := v_faltan || 'la columna modulos_activos de lr_suite_agenda_config (producto/BBDD/50-modulos.sql)';
  end if;

  -- Pedir el nombre del cliente (80-pedir-nombre.sql): sin las dos columnas el panel no puede guardar el interruptor.
  if (select count(*) from information_schema.columns
       where table_schema = 'public' and table_name = 'lr_suite_agenda_config'
         and column_name in ('pedir_nombre', 'pregunta_nombre')) < 2 then
    v_faltan := v_faltan || 'las columnas pedir_nombre y pregunta_nombre de lr_suite_agenda_config (producto/BBDD/80-pedir-nombre.sql)';
  end if;

  -- Los temas propios (60-temas.sql). Sin la tabla el panel no guarda ningún tema; sin el trigger, el tope
  -- de 5 temas y las longitudes de cada palabra y de cada regla solo existirían en el navegador.
  if to_regclass('public.lr_agente_temas') is null then
    v_faltan := v_faltan || 'la tabla lr_agente_temas (producto/BBDD/60-temas.sql)';
  elsif not exists (
    select 1 from pg_trigger
     where tgrelid = 'public.lr_agente_temas'::regclass
       and tgname = 'lr_agente_temas_valida' and not tgisinternal
  ) then
    v_faltan := v_faltan || 'el trigger lr_agente_temas_valida, que pone el tope de 5 temas y las longitudes (producto/BBDD/60-temas.sql)';
  end if;

  -- 5. Las columnas del plan. Sin ellas el panel entra igual —pide de lo más completo a lo más
  -- pelado y se queda con lo que funcione— pero trata a todo el mundo como sin plan, así que nadie
  -- podría activar nada y no habría ni un error que lo delatara.
  foreach v_tabla in array array[
    'plan', 'plan_activo', 'limite_leads', 'limite_tokens', 'vigente_hasta', 'numero_conectado',
    'mp_preapproval_id'
  ] loop
    if not exists (
      select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'lr_agente_tenants' and column_name = v_tabla
    ) then
      v_faltan := v_faltan || ('la columna ' || v_tabla || ' de lr_agente_tenants (producto/BBDD/30-planes.sql)');
    end if;
  end loop;

  -- Lo que recoge un pago que no encuentra cuenta, y la función que traduce el correo del pagador
  -- a una cuenta. Sin la tabla, un pago con el correo equivocado se pierde sin dejar rastro; sin la
  -- función, el webhook no puede emparejar a nadie en un alta y TODOS los pagos caerían ahí.
  if to_regclass('public.lr_agente_pagos_huerfanos') is null then
    v_faltan := v_faltan || 'la tabla lr_agente_pagos_huerfanos (producto/BBDD/30-planes.sql)';
  end if;
  if to_regprocedure('public.lr_agente_tenant_por_correo(text)') is null then
    v_faltan := v_faltan || 'la función lr_agente_tenant_por_correo (producto/BBDD/30-planes.sql)';
  end if;

  -- Y que el cliente no pueda escribir en esa tabla. Es lo que impide que se regale el plan Escala
  -- con una llamada desde el navegador: una política de UPDATE no bastaría, porque RLS filtra filas
  -- y no columnas, y «su» fila es justo la que lleva activo y los topes.
  if exists (
    select 1 from information_schema.role_table_grants
     where table_schema = 'public' and table_name = 'lr_agente_tenants'
       and grantee in ('anon', 'authenticated')
       and privilege_type in ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE')
  ) then
    v_faltan := v_faltan ||
      'que anon/authenticated NO escriban en lr_agente_tenants: con ese permiso un cliente se pone plan_activo = true y el plan que quiera';
  end if;

  -- Y la doble llave del gasto. Sin ella el motor atendería a todo el mundo sin mirar el plan: no
  -- daría ningún error, simplemente regalaría el servicio.
  if to_regprocedure('public.lr_agente_abrir_atencion(uuid, text)') is null then
    v_faltan := v_faltan || 'la función lr_agente_abrir_atencion (producto/BBDD/40-motor.sql)';
  end if;
  if to_regprocedure('public.lr_agente_anotar_consumo(uuid, bigint, numeric)') is null then
    v_faltan := v_faltan || 'la función lr_agente_anotar_consumo (producto/BBDD/40-motor.sql)';
  end if;

  -- Y que no quede ningún default apuntando a la cuenta plantilla: una fila a la que se le olvide
  -- el tenant_id tiene que fallar, no acertar en la cuenta de otro.
  if exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and column_name = 'tenant_id' and column_default is not null
  ) then
    v_faltan := v_faltan ||
      'QUITAR el default de tenant_id (producto/BBDD/40-motor.sql): con él, una fila sin cliente acaba en la cuenta plantilla en lugar de fallar';
  end if;

  -- 6. Y que nadie haya abierto la tabla donde vive el token de WhatsApp de cada cliente.
  select string_agg(distinct privilege_type, ', ') into v_permisos
    from information_schema.role_table_grants
   where table_schema = 'public' and table_name = 'lr_agente_numeros'
     and grantee in ('anon', 'authenticated');
  if v_permisos is not null then
    v_faltan := v_faltan || ('QUITAR los permisos de lr_agente_numeros (' || v_permisos || '): ahí está el token');
  end if;

  if array_length(v_faltan, 1) is not null then
    raise exception E'La instalación NO está completa. Falta:\n  · %', array_to_string(v_faltan, E'\n  · ');
  end if;

  raise notice 'Instalación completa: portero del producto puesto, el de la agencia ausente, 19 tablas, % políticas, la doble llave del gasto en pie y la tabla del token cerrada.', v_politicas;
end $comprobar$;
