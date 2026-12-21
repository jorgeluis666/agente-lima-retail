-- Las políticas del producto: cada fila se compara contra los clientes de los que eres miembro.
--
-- ⚠️ ESTE ARCHIVO NO SE APLICA AL PROYECTO DE LA AGENCIA. ⚠️ Ver la cabecera de 00-portero.sql.
--
-- Es el port del bucle de `agenda.sql:295-322`, con la misma forma —el mismo bucle, las mismas
-- cuatro políticas por tabla— y un predicado distinto. Se conserva la forma a propósito: así la
-- diferencia entre la Suite y el producto cabe en una línea y se puede leer de un vistazo, en vez de
-- ser dos ficheros que divergen poco a poco.
--
-- Se ejecuta DESPUÉS de crear las tablas y DESPUÉS de 00-portero.sql.
begin;

do $politicas$
declare
  -- Las nueve de la agenda. Las de `lr_acrm_*` entran aquí cuando se porten; están aparte porque
  -- hoy sus políticas no salen de este bucle sino de sus propias migraciones.
  v_tablas text[] := array[
    'lr_suite_agenda_config',
    'lr_suite_agenda_estandares',
    'lr_suite_agenda_conocimiento',
    'lr_suite_agenda_conversaciones',
    'lr_suite_agenda_mensajes',
    'lr_suite_agenda_citas',
    'lr_suite_agenda_revisiones',
    'lr_suite_agenda_solicitudes',
    'lr_suite_agenda_log'
  ];
  v_tabla text;
begin
  -- La guarda que en la Suite exige `is_lr_suite_pending_user()`. Aquí exige el portero del
  -- producto, y este cambio es la mitad que se olvida: cambiar solo el predicado de abajo deja esto
  -- pidiendo una función que en este proyecto no debe existir, y el instalador aborta en la primera
  -- línea sin haber creado nada.
  if to_regprocedure('public.lr_agente_mis_tenants()') is null then
    raise exception 'Falta public.lr_agente_mis_tenants(). Ejecuta antes producto/BBDD/00-portero.sql';
  end if;

  foreach v_tabla in array v_tablas loop
    execute format('alter table public.%I enable row level security', v_tabla);
    -- Supabase concede privilegios a anon y authenticated por defecto: anon se queda sin nada y
    -- authenticated pasa además por las políticas de abajo.
    execute format('revoke all on public.%I from anon', v_tabla);
    execute format('grant select, insert, update, delete on public.%I to authenticated', v_tabla);

    -- Las de la Suite se quitan por nombre: si este archivo corriera sobre una base que ya tuvo el
    -- esquema de la agencia, dejarlas vivas sería dejar una segunda puerta. Dos políticas de SELECT
    -- sobre la misma tabla se suman con OR, así que la permisiva gana: basta una política vieja
    -- olvidada para que el aislamiento no exista, y no daría ningún error.
    execute format('drop policy if exists "agenda lee" on public.%I', v_tabla);
    execute format('drop policy if exists "agenda inserta" on public.%I', v_tabla);
    execute format('drop policy if exists "agenda actualiza" on public.%I', v_tabla);
    execute format('drop policy if exists "agenda borra" on public.%I', v_tabla);
    execute format('drop policy if exists "producto lee" on public.%I', v_tabla);
    execute format('drop policy if exists "producto inserta" on public.%I', v_tabla);
    execute format('drop policy if exists "producto actualiza" on public.%I', v_tabla);
    execute format('drop policy if exists "producto borra" on public.%I', v_tabla);

    execute format(
      'create policy "producto lee" on public.%I for select to authenticated
         using (tenant_id in (select public.lr_agente_mis_tenants()))', v_tabla);
    -- En el insert se comprueba lo mismo: sin esto, un cliente podría escribir filas CON el
    -- tenant_id de otro —mensajes en la conversación ajena— aunque no pudiera leerlas. Escribir en
    -- casa de otro es tan grave como leer en ella, y se olvida más.
    execute format(
      'create policy "producto inserta" on public.%I for insert to authenticated
         with check (tenant_id in (select public.lr_agente_mis_tenants()))', v_tabla);
    -- El update lleva las dos mitades. `using` decide qué filas puede tocar; `with check`, cómo
    -- pueden quedar. Sin la segunda, un cliente podría coger una fila suya y cambiarle el tenant_id
    -- al de otro: regalarle —o colarle— una conversación.
    execute format(
      'create policy "producto actualiza" on public.%I for update to authenticated
         using (tenant_id in (select public.lr_agente_mis_tenants()))
         with check (tenant_id in (select public.lr_agente_mis_tenants()))', v_tabla);
    execute format(
      'create policy "producto borra" on public.%I for delete to authenticated
         using (tenant_id in (select public.lr_agente_mis_tenants()))', v_tabla);
  end loop;
end $politicas$;

commit;
