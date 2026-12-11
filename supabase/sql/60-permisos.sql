-- ════════════════════════════════════════════════════════════════════════════
-- Paso 11 · Los permisos: quién puede tocar qué
--
-- Va después de 50-panel.sql, y por eso es 60 y no 50: el instalador aplica los archivos en orden
-- y dos pasos con el mismo número es cómo se acaba aplicando solo uno de los dos.
--
-- ── De dónde sale este archivo ─────────────────────────────────────────────
--
-- De dos fallos reales, y los dos son el mismo descuido con el signo cambiado:
--
--   1. `42501 permission denied for table …` en el motor. El rol `service_role` —el que usan las
--      Edge Functions— no tenía GRANT sobre las tablas. No es cosa del RLS: `service_role` lo
--      ignora por definición (tiene BYPASSRLS). Lo que le faltaba eran los privilegios de toda la
--      vida, los que concede `grant`.
--
--   2. Arreglar lo anterior a lo bruto, con un `grant all … to anon, authenticated` y un
--      `disable row level security` sobre `lr_agente_numeros`, dejó el token de WhatsApp de cada
--      cliente legible con la clave pública, que está publicada en `lr-config.js`. Medido, no
--      supuesto: un GET a `/rest/v1/lr_agente_numeros?select=token` lo devolvía en claro.
--
-- Por eso este archivo hace tres cosas que conviene no deshacer:
--
--   · `service_role` lo puede todo, hoy y en las tablas que se creen mañana.
--   · `anon` no puede nada. Ni una tabla.
--   · `authenticated` puede SELECT, INSERT, UPDATE y DELETE, y SOLO en las tablas del panel. No
--     `all`: `all` incluye TRUNCATE, y **TRUNCATE se salta el RLS**. Con `grant all`, cualquiera
--     con una sesión podía vaciar la tabla de conversaciones de todos los clientes de golpe, y
--     ninguna política lo habría impedido.
--
-- El RLS se queda ENCENDIDO en todas, `lr_agente_numeros` incluida. Apagarlo no arregla nada del
-- motor —`service_role` no lo mira— y quita la segunda línea: con el RLS puesto, un `grant`
-- equivocado todavía no abre la tabla; sin él, un `grant` equivocado la abre entera. Hoy ha pasado
-- exactamente eso.
--
-- Es idempotente: se puede aplicar las veces que haga falta.
-- ════════════════════════════════════════════════════════════════════════════

begin;

-- ── 1. El motor: service_role lo puede todo ────────────────────────────────
grant usage on schema public to service_role;
grant all privileges on all tables    in schema public to service_role;
grant all privileges on all sequences in schema public to service_role;
grant all privileges on all functions in schema public to service_role;

-- Y en lo que se cree a partir de ahora, para que la próxima tabla no repita el 42501. Se fija para
-- el dueño del esquema, que es quien crea las tablas cuando se aplican estas migraciones.
alter default privileges in schema public grant all privileges on tables    to service_role;
alter default privileges in schema public grant all privileges on sequences to service_role;
alter default privileges in schema public grant all privileges on functions to service_role;
alter default privileges for role postgres in schema public grant all privileges on tables    to service_role;
alter default privileges for role postgres in schema public grant all privileges on sequences to service_role;
alter default privileges for role postgres in schema public grant all privileges on functions to service_role;

-- A propósito NO se fijan privilegios por omisión para `authenticated`: así es como una tabla nueva
-- —la próxima que guarde algo delicado— aparece abierta sin que nadie lo haya decidido. Abrir una
-- tabla al cliente es una decisión, y se escribe abajo, a mano.


-- ── 2. anon no puede nada ──────────────────────────────────────────────────
-- La clave anónima es pública por diseño: está en lr-config.js, que cualquiera lee. Lo único que
-- debe poder hacer es entrar al login.
do $sin_anon$
declare v_tabla text;
begin
  for v_tabla in select tablename from pg_tables where schemaname = 'public' loop
    execute format('revoke all on table public.%I from anon', v_tabla);
  end loop;
end $sin_anon$;


-- ── 3. El panel: solo sus tablas, y solo las cuatro operaciones ────────────
-- Esta lista es la del panel del cliente, y es corta a propósito. Lo que no está aquí, el navegador
-- no lo toca ni con sesión: el token de WhatsApp, el contador del gasto, el historial de consumo,
-- los leads del periodo y la bitácora de las corridas.
do $panel$
declare
  v_tabla text;
  v_del_panel text[] := array[
    'lr_agente_tenants',
    'lr_agente_miembros',
    'lr_agente_pagos_huerfanos',
    'lr_suite_agenda_config',
    'lr_suite_agenda_estandares',
    'lr_suite_agenda_conocimiento',
    'lr_suite_agenda_criterio',
    'lr_suite_agenda_conversaciones',
    'lr_suite_agenda_mensajes',
    'lr_suite_agenda_citas',
    'lr_suite_agenda_solicitudes',
    'lr_suite_agenda_revisiones',
    'lr_suite_agenda_log'
  ];
begin
  -- Primero se quita todo, incluidas las joyas que deja un `grant all`: TRUNCATE, TRIGGER y
  -- REFERENCES. TRUNCATE es el que importa, porque se salta el RLS.
  for v_tabla in select tablename from pg_tables where schemaname = 'public' loop
    execute format('revoke all on table public.%I from authenticated', v_tabla);
  end loop;

  foreach v_tabla in array v_del_panel loop
    if to_regclass('public.' || v_tabla) is null then
      raise exception 'Falta la tabla %, que el panel necesita. ¿Se aplicaron los pasos anteriores?', v_tabla;
    end if;
    execute format(
      'grant select, insert, update, delete on table public.%I to authenticated', v_tabla);
  end loop;

  -- Las secuencias de esas tablas, o un insert falla al pedir el siguiente id.
  grant usage, select on all sequences in schema public to authenticated;
end $panel$;


-- ── 4. El RLS, encendido en todas ──────────────────────────────────────────
-- Incluida `lr_agente_numeros`. No estorba al motor y es lo que convierte un `grant` equivocado en
-- un susto en vez de en una fuga.
do $rls$
declare v_tabla text;
begin
  for v_tabla in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I enable row level security', v_tabla);
  end loop;
end $rls$;


-- ── 5. Que se note si algo quedó abierto ───────────────────────────────────
do $comprobar$
declare
  v_anon int;
  v_peligro text;
  v_cerradas text;
  v_sin_rls text;
begin
  select count(*) into v_anon from information_schema.role_table_grants
   where table_schema = 'public' and grantee = 'anon';
  if v_anon > 0 then
    raise exception 'anon todavía tiene % permisos, y la clave anónima es pública.', v_anon;
  end if;

  -- TRUNCATE se salta el RLS: con él, una sesión cualquiera vacía la tabla de todos.
  select string_agg(distinct table_name, ', ') into v_peligro
    from information_schema.role_table_grants
   where table_schema = 'public' and grantee = 'authenticated'
     and privilege_type in ('TRUNCATE', 'TRIGGER', 'REFERENCES');
  if v_peligro is not null then
    raise exception 'authenticated conserva TRUNCATE/TRIGGER/REFERENCES en: %', v_peligro;
  end if;

  select string_agg(distinct table_name, ', ') into v_cerradas
    from information_schema.role_table_grants
   where table_schema = 'public' and grantee = 'authenticated'
     and table_name in ('lr_agente_numeros', 'lr_agente_consumo', 'lr_agente_leads_periodo',
                        'lr_suite_agente_uso', 'lr_agente_corridas');
  if v_cerradas is not null then
    raise exception 'Estas tablas no pueden estar abiertas a una sesión de cliente: %', v_cerradas;
  end if;

  select string_agg(tablename, ', ') into v_sin_rls
    from pg_tables where schemaname = 'public' and not rowsecurity;
  if v_sin_rls is not null then
    raise exception 'Estas tablas se quedaron sin RLS: %', v_sin_rls;
  end if;

  if (select count(*) from information_schema.role_table_grants
       where table_schema = 'public' and grantee = 'service_role') = 0 then
    raise exception 'service_role no tiene permisos: el motor daría 42501 en el primer mensaje.';
  end if;

  raise notice 'Paso 11 listo: service_role lo puede todo, anon nada, y el panel solo sus tablas.';
end $comprobar$;

commit;


-- ════════════════════════════════════════════════════════════════════════════
-- Alta manual de un número de producción
--
-- Para cuando Embedded Signup todavía no está aprobado y el número se conecta a mano. Lo que enruta
-- es `phone_number_id` —el identificador interno de Meta, un número largo como 776471372209395—, NO
-- el número de teléfono que se ve. El visible va en `numero` y es solo para mirarlo en el panel:
-- cambiarlo no cambia nada, y confundir los dos es la causa número uno de «mi bot no contesta».
--
-- El token tiene que ser de Usuario del Sistema, con caducidad «Nunca», con `whatsapp_business_
-- messaging` y `whatsapp_business_management`. El de la pestaña «API Setup» caduca en 24 horas: con
-- ese, el agente deja de contestar al día siguiente y el síntoma no dice por qué.
--
-- PEGA ESTO EN EL EDITOR SQL, no en un archivo del repositorio: el repositorio es público y el token
-- es una credencial que da acceso a mandar mensajes en nombre del cliente.
--
--   insert into public.lr_agente_numeros
--     (phone_number_id, tenant_id, waba_id, numero, token, activo)
--   values
--     ('EL_PHONE_NUMBER_ID', 'EL_TENANT_ID', 'EL_WABA_ID', '+51 9XX XXX XXX', 'EL_TOKEN', true)
--   on conflict (phone_number_id) do update set
--     tenant_id    = excluded.tenant_id,
--     waba_id      = excluded.waba_id,
--     numero       = excluded.numero,
--     token        = excluded.token,
--     activo       = true,
--     updated_at   = now();
--
--   update public.lr_agente_tenants set numero_conectado = true where id = 'EL_TENANT_ID';
--
-- Y para saber cuál es el tenant:
--
--   select id, clave, nombre, plan, plan_activo, vigente_hasta
--     from public.lr_agente_tenants order by created_at;
-- ════════════════════════════════════════════════════════════════════════════
