-- ============================================================================
-- Multicliente del Agente de WhatsApp · paso 1: de quién es cada conversación
--
-- Hoy la Agenda es de un solo negocio: una fila de configuración, un número en los secretos y
-- `wa_id` como clave de las conversaciones. Eso último no es solo un problema de permisos: si el
-- mismo consumidor le escribe a dos negocios atendidos desde aquí, **es la misma fila**, con el
-- mismo historial y los dos negocios mezclados, sin que nadie se equivoque en nada. Esta migración
-- cierra eso: cada fila dice de qué cliente es.
--
-- **Es invisible en producción, a propósito.** Lima Retail entra como cliente cero, todo lo que ya
-- existe queda suyo, cada columna nueva tiene como valor por defecto ese cliente y las políticas no
-- se tocan: `is_lr_suite_pending_user()` sigue dejando al equipo de la agencia ver todo. El día que
-- se aplique, nada cambia de comportamiento.
--
-- Lo que NO hace, y es deliberado: no crea políticas por cliente (eso va con el panel del cliente,
-- cuando haya a quién dárselas), no toca `lr_suite_agenda_resumen` ni `_chat` (son del panel) y no
-- cambia la restricción anti-choque de citas, que necesita la extensión `btree_gist` y por eso va en
-- su propia migración, `20261209093100_agente_multicliente_choque_por_cliente.sql`. Aplicar las dos
-- en orden.
--
-- Se aplica con el workflow «Aplicar una migración». Es idempotente.
-- El archivo del módulo, src/modules/agenda/BBDD/agenda.sql, dice lo mismo que esto a propósito:
-- es el que alguien ejecuta a mano al reinstalar, y si los dos no coinciden, reinstalar deshace
-- esto en silencio.
-- ============================================================================

-- ── 1. Los clientes ────────────────────────────────────────────────────────
-- Todo en una transacción, como las otras 60 migraciones del repositorio. Aquí no es una
-- formalidad: este archivo cambia la clave primaria de las conversaciones, suelta y recrea la llave
-- foránea de los mensajes y borra lr_suite_agenda_huecos para recrearla con el cliente dentro. Si se
-- cortara a medio camino quedaría una Agenda a medias, y el bot sin poder ofrecer horarios **también
-- para Lima Retail**, que es el cliente que está en producción.
--
-- Que lo de dentro se deshace **está comprobado**, no supuesto: corriendo este archivo con un fallo
-- metido a mitad, la base queda exactamente como estaba —ni la tabla nueva, ni tenant_id en las
-- citas, ni rastro—. Nada de esto es CONCURRENTLY, VACUUM, REINDEX ni ALTER SYSTEM, que son las
-- sentencias que no admiten ir en transacción; si algún día hiciera falta una, ese trozo va en su
-- propio archivo con su orden, como la restricción de btree_gist en 20261209093100.
--
-- Dónde sirve de verdad la envoltura, para que nadie la quite pensando que sobra: el workflow manda
-- el archivo entero como una sola consulta a la API de Supabase, y desde aquí no se puede ver si ese
-- endpoint lo envuelve por su cuenta. Con BEGIN/COMMIT la atomicidad es una propiedad de este
-- archivo y no una suposición sobre un servicio ajeno.
BEGIN;

create table if not exists public.lr_agente_tenants (
  id uuid primary key default gen_random_uuid(),
  -- La clave es estable y legible: es la que se escribe en un secreto o en una consulta a mano.
  clave text not null unique check (clave ~ '^[a-z0-9-]{2,40}$'),
  nombre text not null,
  activo boolean not null default true,
  created_at timestamptz not null default now()
);

-- Lima Retail es el cliente cero: lo que ya existe es suyo y es el respaldo de todo lo que
-- todavía no sabe de clientes.
insert into public.lr_agente_tenants (clave, nombre)
values ('lima-retail', 'Lima Retail')
on conflict (clave) do nothing;

-- El respaldo, en una función para no repetir el literal en veinte sitios. Es lo que hace que
-- esta migración no cambie nada: toda columna nueva nace apuntando aquí.
create or replace function public.lr_agente_tenant_cero()
returns uuid
language sql
stable
security definer
set search_path = public
as $cero$
  select id from public.lr_agente_tenants where clave = 'lima-retail'
$cero$;

revoke all on function public.lr_agente_tenant_cero() from public, anon;
grant execute on function public.lr_agente_tenant_cero() to authenticated, service_role;

-- ── 2. Los números: de qué cliente es el WhatsApp que recibió el mensaje ───
-- `phone_number_id` es el identificador que Meta manda en cada webhook
-- (entry[].changes[].value.metadata.phone_number_id). Es la llave del enrutado: con una app de
-- Meta y una WABA por cliente, es lo único que distingue a quién le escribieron.
--
-- El token es el del cliente (rol Tech Provider: cada cliente pone su método de pago en su propia
-- cuenta). Vive aquí y no en los secretos de las Edge Functions porque los secretos son del
-- proyecto entero: no hay forma de tener uno por cliente. Solo lo lee la service_role.
create table if not exists public.lr_agente_numeros (
  phone_number_id text primary key,
  tenant_id uuid not null references public.lr_agente_tenants(id) on delete cascade,
  waba_id text,
  -- Para mostrar en el panel: +51 999 888 777. No se usa para enrutar.
  numero text,
  token text,
  activo boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists lr_agente_numeros_tenant_idx
  on public.lr_agente_numeros(tenant_id);

-- ── 3. Quién entra al panel de qué cliente ─────────────────────────────────
-- Todavía no la usa ninguna política: el panel del cliente es un paso posterior. Se crea ahora
-- para que la forma la decida este archivo y no la invente cada quien a su manera.
create table if not exists public.lr_agente_miembros (
  user_id uuid not null,
  tenant_id uuid not null references public.lr_agente_tenants(id) on delete cascade,

  -- Tres valores, y cada uno tiene que significar algo distinto porque de aquí van a salir
  -- permisos:
  --   · 'admin'    — la persona del cliente que contrató. Compra créditos, recibe los avisos del
  --                  tope y da de alta al segundo usuario. Hay exactamente uno por cuenta.
  --   · 'miembro'  — el segundo usuario del cliente. Atiende conversaciones y nada más: no compra
  --                  ni cambia la configuración.
  --   · 'agencia'  — personal de Lima Retail, que ve más de un cliente.
  --
  -- NO hay un valor 'cliente', y es a propósito: sería el conjunto de 'admin' + 'miembro', así que
  -- una fila con ese valor querría decir «alguien del cliente, rango desconocido» y la pregunta
  -- «¿este puede comprar créditos?» se contestaría con un quizá. Eso no es flexibilidad.
  --
  -- Y NO hay valor por defecto, también a propósito: esta columna concede permisos y no debe
  -- rellenarse en silencio. Un defecto 'admin' regalaría la cuenta entera por un insert
  -- distraído; un defecto 'miembro' dejaría al primer usuario sin poder comprar. Quien inserte
  -- tiene que decir cuál es.
  rol text not null check (rol in ('admin', 'miembro', 'agencia')),

  created_at timestamptz not null default now(),
  primary key (user_id, tenant_id)
);

-- El cliente de la sesión, o null si quien entra es personal de Lima Retail (que ve todo).
--
-- `is_lr_suite_pending_user()` NO se toca ni cambia de significado: sigue queriendo decir «es
-- personal de Lima Retail», que es lo que quiere decir hoy, y sigue viviendo en sus seis archivos.
-- Reescribirla sería tener que auditar de golpe todas las políticas de todos los módulos.
create or replace function public.lr_agente_tenant_actual()
returns uuid
language sql
stable
security definer
set search_path = public, auth
as $actual$
  select case
    when public.is_lr_suite_pending_user() then null
    else (
      -- El `order by` no es adorno: sin él, una persona que perteneciera a dos clientes resolvería
      -- a uno u otro según le diera a Postgres, y eso en una función que decide qué datos se ven
      -- es la clase de fallo que aparece una vez cada mil sesiones y no se reproduce. Así, al
      -- menos, es siempre el mismo.
      --
      -- Dicho lo cual, elegir por antigüedad es una respuesta arbitraria a una pregunta que esta
      -- función no puede contestar. La buena, el día que alguien atienda a dos clientes, es que el
      -- panel le deje elegir con cuál está trabajando y lo mande en la petición. Hoy no pasa: los
      -- de la agencia salen por la rama de arriba y los del cliente pertenecen a uno solo.
      select m.tenant_id from public.lr_agente_miembros m
      where m.user_id = auth.uid()
      order by m.created_at, m.tenant_id
      limit 1
    )
  end
$actual$;

revoke all on function public.lr_agente_tenant_actual() from public, anon;
grant execute on function public.lr_agente_tenant_actual() to authenticated, service_role;

-- Las tres tablas nuevas: cerradas. `anon` sin nada, `authenticated` solo lectura de los clientes
-- a los que pertenece, y el token de los números no lo lee nadie que no sea la service_role.
do $permisos_tenants$
declare
  v_tabla text;
begin
  foreach v_tabla in array array['lr_agente_tenants', 'lr_agente_numeros', 'lr_agente_miembros'] loop
    execute format('alter table public.%I enable row level security', v_tabla);
    execute format('revoke all on public.%I from anon, authenticated', v_tabla);
  end loop;

  -- Lima Retail ve el catálogo entero desde el panel; el cliente, solo el suyo.
  grant select on public.lr_agente_tenants to authenticated;
  drop policy if exists "tenants lee" on public.lr_agente_tenants;
  create policy "tenants lee" on public.lr_agente_tenants for select to authenticated
    using (public.is_lr_suite_pending_user() or id = public.lr_agente_tenant_actual());

  grant select on public.lr_agente_miembros to authenticated;
  drop policy if exists "miembros lee" on public.lr_agente_miembros;
  create policy "miembros lee" on public.lr_agente_miembros for select to authenticated
    using (public.is_lr_suite_pending_user() or tenant_id = public.lr_agente_tenant_actual());
end $permisos_tenants$;

-- ── 4. tenant_id en las tablas de la Agenda ────────────────────────────────
-- Nullable, se rellena, y después not null con el cliente cero por defecto. Ese default es lo que
-- deja pasar sin romperse a cualquier escritura que todavía no sepa de clientes (el panel, una RPC
-- que no se haya tocado). Se quita el día que no quede ninguna: mientras esté, una escritura sin
-- cliente aterriza en Lima Retail en vez de fallar, y eso solo es aceptable mientras Lima Retail
-- sea el único cliente de verdad.
do $tenant_en_agenda$
declare
  v_tabla text;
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
begin
  foreach v_tabla in array v_tablas loop
    if to_regclass('public.' || v_tabla) is null then
      raise exception 'Falta public.% . Ejecuta antes src/modules/agenda/BBDD/agenda.sql', v_tabla;
    end if;

    execute format(
      'alter table public.%I add column if not exists tenant_id uuid references public.lr_agente_tenants(id)',
      v_tabla);
    execute format(
      'update public.%I set tenant_id = public.lr_agente_tenant_cero() where tenant_id is null',
      v_tabla);
    execute format(
      'alter table public.%I alter column tenant_id set default public.lr_agente_tenant_cero()',
      v_tabla);
    execute format('alter table public.%I alter column tenant_id set not null', v_tabla);
    execute format(
      'create index if not exists %I on public.%I(tenant_id)',
      v_tabla || '_tenant_idx', v_tabla);
  end loop;
end $tenant_en_agenda$;

-- ── 5. Una configuración por cliente, no una sola ──────────────────────────
-- `config` y `estandares` tenían `app_id` como clave con un CHECK que lo fijaba a un único valor:
-- literalmente «una sola agenda». Se quita ese CHECK y se añade `tenant_id` único, que es por donde
-- se lee desde ahora.
--
-- `app_id` se queda tal cual, clave primaria: cambiar la clave de una tabla viva para ganar
-- elegancia no vale el riesgo. La fila de Lima Retail conserva su valor histórico
-- («lr-suite-agenda») y la de cada cliente nuevo lleva su clave («clinica-sur»). Lo que de verdad
-- identifica la fila es `tenant_id`.
do $config_por_cliente$
declare
  v_tabla text;
  v_check text;
begin
  foreach v_tabla in array array['lr_suite_agenda_config', 'lr_suite_agenda_estandares'] loop
    -- El nombre del CHECK lo pone Postgres, así que se busca en vez de adivinarse.
    for v_check in
      select c.conname
      from pg_constraint c
      where c.conrelid = ('public.' || v_tabla)::regclass
        and c.contype = 'c'
        and pg_get_constraintdef(c.oid) ilike '%app_id%lr-suite-agenda%'
    loop
      execute format('alter table public.%I drop constraint %I', v_tabla, v_check);
    end loop;

    execute format(
      'create unique index if not exists %I on public.%I(tenant_id)',
      v_tabla || '_tenant_uk', v_tabla);
  end loop;
end $config_por_cliente$;

-- ── 6. La conversación es del cliente, no del número que escribe ───────────
-- Aquí estaba el error que no necesitaba ningún fallo de permisos para ocurrir: `wa_id` era la
-- clave primaria, global. Pasa a ser `(tenant_id, wa_id)`, y el mensaje apunta a las dos columnas.
do $clave_conversacion$
declare
  v_nombre text;
begin
  -- El mensaje suelta su referencia vieja mientras se cambia la clave de la conversación.
  for v_nombre in
    select c.conname
    from pg_constraint c
    where c.conrelid = 'public.lr_suite_agenda_mensajes'::regclass
      and c.contype = 'f'
      and confrelid = 'public.lr_suite_agenda_conversaciones'::regclass
  loop
    execute format('alter table public.lr_suite_agenda_mensajes drop constraint %I', v_nombre);
  end loop;

  if exists (
    select 1 from pg_constraint
    where conrelid = 'public.lr_suite_agenda_conversaciones'::regclass
      and contype = 'p'
      and array_length(conkey, 1) = 1
  ) then
    for v_nombre in
      select conname from pg_constraint
      where conrelid = 'public.lr_suite_agenda_conversaciones'::regclass and contype = 'p'
    loop
      execute format('alter table public.lr_suite_agenda_conversaciones drop constraint %I', v_nombre);
    end loop;
    alter table public.lr_suite_agenda_conversaciones
      add constraint lr_suite_agenda_conversaciones_pkey primary key (tenant_id, wa_id);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.lr_suite_agenda_mensajes'::regclass
      and conname = 'lr_suite_agenda_mensajes_conversacion_fkey'
  ) then
    alter table public.lr_suite_agenda_mensajes
      add constraint lr_suite_agenda_mensajes_conversacion_fkey
      foreign key (tenant_id, wa_id)
      references public.lr_suite_agenda_conversaciones(tenant_id, wa_id)
      on delete cascade;
  end if;
end $clave_conversacion$;

-- `wa_message_id` sigue siendo único en toda la tabla y está bien así: el identificador de Meta es
-- único de verdad, y es la defensa contra contestar dos veces el mismo webhook reintentado.

create index if not exists lr_suite_agenda_mensajes_chat_tenant_idx
  on public.lr_suite_agenda_mensajes(tenant_id, wa_id, creado_at desc);

-- ── 7. Los huecos y la reserva, por cliente ────────────────────────────────
-- Las dos ganan `p_tenant` como último parámetro, con default null que resuelve al cliente cero.
-- Así las llamadas que ya existen —tres argumentos con nombre desde la Edge Function y el panel—
-- siguen funcionando igual y sin tocarse.
--
-- Hay que soltar la firma vieja: si no, quedan dos versiones de la misma función y una llamada con
-- tres argumentos se vuelve ambigua.
drop function if exists public.lr_suite_agenda_huecos(date, integer, integer);

create or replace function public.lr_suite_agenda_huecos(
  p_desde date default null,
  p_dias integer default 7,
  p_duracion_min integer default null,
  p_tenant uuid default null
)
returns table (inicio timestamptz, fin timestamptz)
language plpgsql
security definer
set search_path = public
stable
as $huecos$
declare
  v_cfg public.lr_suite_agenda_config;
  v_tenant uuid := coalesce(p_tenant, public.lr_agente_tenant_cero());
  v_tz text;
  v_desde date;
  v_dias integer := least(greatest(coalesce(p_dias, 7), 1), 60);
  v_dur interval;
  v_paso interval;
  v_minimo timestamptz;
  v_dia date;
  v_dow text;
  v_bloque jsonb;
  v_abre timestamptz;
  v_cierra timestamptz;
  v_slot timestamptz;
  v_del_dia integer;
begin
  select * into v_cfg from public.lr_suite_agenda_config where tenant_id = v_tenant;
  if not found then
    return;
  end if;

  v_tz := coalesce(nullif(v_cfg.zona_horaria, ''), 'America/Lima');
  v_desde := coalesce(p_desde, (now() at time zone v_tz)::date);
  v_dur := make_interval(mins => coalesce(p_duracion_min, v_cfg.duracion_default_min));
  v_paso := make_interval(mins => v_cfg.granularidad_min);
  v_minimo := now() + make_interval(mins => v_cfg.anticipacion_min);

  for v_dia in
    select d::date from generate_series(v_desde, v_desde + (v_dias - 1), interval '1 day') as d
  loop
    continue when v_cfg.feriados ? to_char(v_dia, 'YYYY-MM-DD');

    -- El tope del día es de este cliente: las citas de otro no le gastan cupo.
    select count(*) into v_del_dia
    from public.lr_suite_agenda_citas c
    where c.estado = 'confirmada'
      and c.tenant_id = v_tenant
      and (c.inicio at time zone v_tz)::date = v_dia;

    continue when v_del_dia >= v_cfg.tope_dia;

    v_dow := to_char(v_dia, 'ID');

    for v_bloque in
      select jsonb_array_elements(coalesce(v_cfg.horario -> v_dow, '[]'::jsonb))
    loop
      -- Un bloque mal escrito en el panel se salta en lugar de tumbar la consulta.
      continue when coalesce(v_bloque ->> 0, '') !~ '^[0-9]{1,2}:[0-9]{2}$'
        or coalesce(v_bloque ->> 1, '') !~ '^[0-9]{1,2}:[0-9]{2}$';

      v_abre := (v_dia::text || ' ' || (v_bloque ->> 0))::timestamp at time zone v_tz;
      v_cierra := (v_dia::text || ' ' || (v_bloque ->> 1))::timestamp at time zone v_tz;

      v_slot := v_abre;
      while v_slot + v_dur <= v_cierra loop
        if v_slot >= v_minimo
          and not exists (
            select 1
            from public.lr_suite_agenda_citas c
            where c.estado = 'confirmada'
              and c.tenant_id = v_tenant
              and tstzrange(c.inicio, c.fin, '[)') && tstzrange(v_slot, v_slot + v_dur, '[)')
          )
        then
          inicio := v_slot;
          fin := v_slot + v_dur;
          return next;
        end if;
        v_slot := v_slot + v_paso;
      end loop;
    end loop;
  end loop;
end $huecos$;

revoke all on function public.lr_suite_agenda_huecos(date, integer, integer, uuid) from public, anon;
grant execute on function public.lr_suite_agenda_huecos(date, integer, integer, uuid)
  to authenticated, service_role;

drop function if exists public.lr_suite_agenda_reservar(
  timestamptz, integer, text, text, text, text, text, text, text, jsonb, text, boolean
);

create or replace function public.lr_suite_agenda_reservar(
  p_inicio timestamptz,
  p_duracion_min integer,
  p_tipo text,
  p_nombre text,
  p_marca text default null,
  p_wa_id text default null,
  p_telefono text default null,
  p_correo text default null,
  p_motivo text default null,
  p_diagnostico jsonb default '{}'::jsonb,
  p_origen text default 'asistente',
  p_forzar boolean default false,
  p_tenant uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $reservar$
declare
  v_fin timestamptz;
  v_cita public.lr_suite_agenda_citas;
  v_tenant uuid := coalesce(p_tenant, public.lr_agente_tenant_cero());
begin
  if p_inicio is null or coalesce(p_duracion_min, 0) <= 0 or coalesce(trim(p_nombre), '') = '' then
    return jsonb_build_object('ok', false, 'motivo', 'datos_incompletos');
  end if;

  v_fin := p_inicio + make_interval(mins => p_duracion_min);

  if not p_forzar then
    if not exists (
      select 1
      from public.lr_suite_agenda_huecos(
        (p_inicio at time zone 'UTC')::date - 1, 3, p_duracion_min, v_tenant) h
      where h.inicio = p_inicio
    ) then
      return jsonb_build_object('ok', false, 'motivo', 'fuera_de_horario');
    end if;
  end if;

  begin
    insert into public.lr_suite_agenda_citas
      (tenant_id, inicio, fin, tipo, nombre, marca, wa_id, telefono, correo, motivo, diagnostico, origen)
    values
      (v_tenant, p_inicio, v_fin, coalesce(nullif(p_tipo, ''), 'reunion'), trim(p_nombre), p_marca,
       p_wa_id, p_telefono, p_correo, p_motivo, coalesce(p_diagnostico, '{}'::jsonb),
       case when p_origen = 'equipo' then 'equipo' else 'asistente' end)
    returning * into v_cita;
  exception
    when exclusion_violation then
      return jsonb_build_object('ok', false, 'motivo', 'ocupado');
  end;

  if p_wa_id is not null then
    update public.lr_suite_agenda_conversaciones
    set etapa = 'agendado'
    where wa_id = p_wa_id
      and tenant_id = v_tenant;
  end if;

  return jsonb_build_object('ok', true, 'cita', to_jsonb(v_cita));
end $reservar$;

revoke all on function public.lr_suite_agenda_reservar(
  timestamptz, integer, text, text, text, text, text, text, text, jsonb, text, boolean, uuid
) from public, anon;
grant execute on function public.lr_suite_agenda_reservar(
  timestamptz, integer, text, text, text, text, text, text, text, jsonb, text, boolean, uuid
) to authenticated, service_role;

COMMIT;
