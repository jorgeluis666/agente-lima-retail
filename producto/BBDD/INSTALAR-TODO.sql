-- INSTALAR-TODO.sql — los pasos de INSTALAR.md, en orden, en un solo archivo.
--
-- ⚠️ ESTE ARCHIVO NO SE APLICA AL PROYECTO DE LA AGENCIA. ⚠️
-- Va al proyecto de Supabase de agente.limaretail.com y a ninguno más. Aplicado al de
-- suite.limaretail.com reemplazaría las políticas de la Suite por otras que preguntan por una
-- pertenencia que ahí no existe, y la Suite se quedaría sin ver sus propios datos.
--
-- GENERADO por armar-instalacion.mjs. No lo edites a mano: cambia el .sql que corresponda y vuelve
-- a correr  node armar-instalacion.mjs  desde producto/BBDD/.
--
-- Cómo se ejecuta: pégalo ENTERO en el editor SQL y córrelo sin nada seleccionado. El editor
-- ejecuta solo la selección si hay una, así que una selección a medias instala a medias y contesta
-- «Success» igual. El último paso es lo que convierte ese silencio en un error.


-- ═══════════════════════════════════════════════════════════════════════════
-- Paso 1
-- ═══════════════════════════════════════════════════════════════════════════
-- ── Paso 1: el portero provisional ─────────────────────────────────────────
-- Viven solo durante esta instalación. `agenda.sql` se niega a instalarse sin las tres llaves de
-- LR Suite (is_lr_suite_pending_user y las dos lr_suite_tiene_modulo, que añadieron los permisos
-- por módulo) y la migración del multicliente usa la primera en sus políticas. Devuelven false
-- para que una instalación a medias deje la base cerrada: no funciona nada, que es el fallo
-- correcto.
create or replace function public.is_lr_suite_pending_user() returns boolean
  language sql stable as $provisional$ select false $provisional$;
create or replace function public.lr_suite_tiene_modulo(p_modulo text) returns boolean
  language sql stable as $provisional$ select false $provisional$;
create or replace function public.lr_suite_tiene_modulo(p_modulos text[]) returns boolean
  language sql stable as $provisional$ select false $provisional$;


-- ═══════════════════════════════════════════════════════════════════════════
-- Paso 2  (agenda/agenda.sql)
-- ═══════════════════════════════════════════════════════════════════════════
-- ============================================================================
-- Agenda con asistente de WhatsApp
-- Proyecto: el de la agencia (plan gratuito)
--
-- Qué guarda:
--   · config        horario de atención, tipos de reunión y reglas de reserva
--   · estandares    cómo debe responder el asistente (lo escribe la agencia en el panel)
--   · conocimiento  lo que el asistente sabe y usa para asesorar (servicios, precios, casos…)
--   · conversaciones + mensajes   la memoria de cada chat de WhatsApp
--   · citas         las reuniones, con el id del evento de Google Calendar
--   · revisiones    cada respuesta: borrador, veredicto del filtro y lo que se envió
--   · solicitudes   lo que el asistente no resuelve solo (reprogramar, cancelar, dudas)
--
-- Quién escribe: la Edge Function "whatsapp" con la service_role key (salta RLS y nunca sale
-- del servidor). Quién lee: el módulo «Agenda» del index.html con la sesión de alguien
-- del equipo de la agencia, con la misma puerta que el resto de la Suite: public.is_lr_suite_pending_user().
--
-- Ningún dato del negocio vive en el repositorio, que es público: los textos, precios y
-- horarios se escriben desde el panel.
--
-- Ejecutar completo en Supabase > SQL Editor. Es idempotente.
--
-- Multicliente: este archivo describe la Agenda de UN negocio, que es como nació. Lo que la hace
-- por cliente son dos migraciones, 20261209093000_agente_multicliente.sql y
-- 20261209093100_agente_multicliente_choque_por_cliente.sql, y hay tres sitios de aquí que saben
-- de ellas y se apartan si ya corrieron: la restricción anti-choque de citas y las funciones
-- `lr_suite_agenda_huecos` y `lr_suite_agenda_reservar`. Sin esos tres guardas, reinstalar el
-- módulo dejaría la restricción global otra vez —una cita de un cliente bloqueando la hora de
-- todos— y dos versiones de la misma función. Lo comprueba tests/acrm/agente-multicliente.mjs,
-- que ejecuta este archivo, las migraciones y este archivo otra vez.
-- ============================================================================

-- ── 1. Configuración: horario, tipos de reunión y reglas ───────────────────
-- Una sola fila: una sola agenda de la agencia.
--   horario: { "1": [["09:00","13:00"],["15:00","18:00"]], … } por día ISO (1 lunes … 7 domingo)
--   tipos:   [{ "id": "diagnostico", "nombre": "…", "duracion_min": 30, "modalidad": "Meet",
--              "descripcion": "…", "requisitos": ["marca", "rubro"] }]
create table if not exists public.lr_suite_agenda_config (
  app_id text primary key default 'lr-suite-agenda' check (app_id = 'lr-suite-agenda'),
  zona_horaria text not null default 'America/Lima',
  horario jsonb not null default '{}'::jsonb,
  tipos jsonb not null default '[]'::jsonb,
  duracion_default_min integer not null default 30 check (duracion_default_min between 10 and 480),
  granularidad_min integer not null default 30 check (granularidad_min between 5 and 120),
  anticipacion_min integer not null default 120 check (anticipacion_min >= 0),
  tope_dia integer not null default 4 check (tope_dia > 0),
  feriados jsonb not null default '[]'::jsonb,
  calendar_id text,
  bot_activo boolean not null default true,
  -- Se puede cambiar de modelo desde el panel sin desplegar nada: Haiku para conversar y
  -- validar, Sonnet si hace falta más criterio en la asesoría.
  modelo_conversacion text not null default 'claude-haiku-5-5',
  modelo_validacion text not null default 'claude-haiku-5-5',
  updated_at timestamptz not null default now()
);

-- Migración para una instalación anterior del módulo.
alter table public.lr_suite_agenda_config
  add column if not exists modelo_conversacion text not null default 'claude-haiku-5-5';

alter table public.lr_suite_agenda_config
  add column if not exists modelo_validacion text not null default 'claude-haiku-5-5';

insert into public.lr_suite_agenda_config (app_id) values ('lr-suite-agenda')
on conflict (app_id) do nothing;

-- ── 2. Estándares de respuesta: el input de la agencia ─────────────────────
-- Alimenta la redacción y, sobre todo, la validación del borrador antes de enviarlo.
create table if not exists public.lr_suite_agenda_estandares (
  app_id text primary key default 'lr-suite-agenda' check (app_id = 'lr-suite-agenda'),
  tono text not null default '',
  idioma text not null default 'es-PE',
  largo_max integer not null default 700 check (largo_max between 120 and 4000),
  siempre jsonb not null default '[]'::jsonb,
  nunca jsonb not null default '[]'::jsonb,
  limites jsonb not null default '{}'::jsonb,
  derivar_si jsonb not null default '[]'::jsonb,
  requisitos_cita jsonb not null default '[]'::jsonb,
  respuesta_segura text not null default 'Lo reviso con el equipo y te confirmo en un momento.',
  updated_at timestamptz not null default now()
);

insert into public.lr_suite_agenda_estandares (app_id) values ('lr-suite-agenda')
on conflict (app_id) do nothing;

-- ── 3. Conocimiento del negocio ────────────────────────────────────────────
create table if not exists public.lr_suite_agenda_conocimiento (
  id uuid primary key default gen_random_uuid(),
  tipo text not null default 'faq'
    check (tipo in ('servicio', 'precio', 'caso', 'objecion', 'diagnostico', 'faq', 'regla')),
  titulo text not null,
  contenido text not null default '',
  orden integer not null default 100,
  activo boolean not null default true,
  updated_at timestamptz not null default now()
);

create index if not exists lr_suite_agenda_conocimiento_orden_idx
  on public.lr_suite_agenda_conocimiento(activo, tipo, orden);

-- ── 4. Conversaciones y mensajes (la memoria del chat) ─────────────────────
-- estado 'humano': alguien del equipo tomó la conversación y el asistente deja de responder.
create table if not exists public.lr_suite_agenda_conversaciones (
  wa_id text primary key,
  nombre text,
  estado text not null default 'bot' check (estado in ('bot', 'humano')),
  etapa text not null default 'nuevo'
    check (etapa in ('nuevo', 'diagnostico', 'asesoria', 'propuesta', 'datos', 'agendado', 'cerrado')),
  resumen text not null default '',
  atencion text check (atencion in ('validacion', 'solicitud', 'error')),
  mensajes_count integer not null default 0,
  ultimo_mensaje_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create index if not exists lr_suite_agenda_conversaciones_ultimo_idx
  on public.lr_suite_agenda_conversaciones(ultimo_mensaje_at desc);

-- wa_message_id: Meta reintenta el mismo webhook, así que el id del mensaje es la defensa
-- contra contestar dos veces lo mismo.
-- media_*: el adjunto, cuando el mensaje no es solo texto. media_ruta es la ruta dentro del
-- bucket privado «wa-media», nunca una URL: las firmadas caducan. Ver la migración
-- 20261207120000_agenda_media.sql, que es la que crea el bucket y añade esto a una base ya hecha.
create table if not exists public.lr_suite_agenda_mensajes (
  id bigserial primary key,
  wa_id text not null references public.lr_suite_agenda_conversaciones(wa_id) on delete cascade,
  rol text not null check (rol in ('cliente', 'asistente', 'equipo')),
  texto text not null default '',
  wa_message_id text unique,
  enviado_por text,
  media_clase text check (media_clase in ('imagen', 'sticker', 'audio', 'video', 'documento', 'otro')),
  media_ruta text,
  media_mime text,
  media_archivo text,
  media_bytes integer,
  creado_at timestamptz not null default now()
);

create index if not exists lr_suite_agenda_mensajes_chat_idx
  on public.lr_suite_agenda_mensajes(wa_id, creado_at desc);

-- ── 5. Citas ───────────────────────────────────────────────────────────────
-- diagnostico: lo que se averiguó en la conversación, para que quien atienda llegue informado.
create table if not exists public.lr_suite_agenda_citas (
  id uuid primary key default gen_random_uuid(),
  inicio timestamptz not null,
  fin timestamptz not null,
  tipo text not null default 'reunion',
  estado text not null default 'confirmada'
    check (estado in ('confirmada', 'cancelada', 'atendida', 'no_asistio')),
  nombre text not null,
  marca text,
  wa_id text,
  telefono text,
  correo text,
  motivo text,
  diagnostico jsonb not null default '{}'::jsonb,
  origen text not null default 'asistente' check (origen in ('asistente', 'equipo')),
  google_event_id text,
  meet_url text,
  notas text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint lr_suite_agenda_citas_rango check (fin > inicio)
);

-- Dos citas confirmadas no pueden pisarse: lo garantiza la base, no el código del bot.
--
-- Si la base ya sabe de clientes (migración 20261209093000), esta restricción global NO se toca:
-- la buena es la de 20261209093100, que lleva el cliente dentro. Volver a ponerla global desde aquí
-- haría que una cita de un cliente bloqueara esa hora para todos los demás, y reinstalar el módulo
-- reintroduciría el error en silencio.
do $cita_choque$
begin
  if exists (
    select 1 from pg_attribute
    where attrelid = 'public.lr_suite_agenda_citas'::regclass
      and attname = 'tenant_id' and not attisdropped
  ) then
    raise notice 'Citas: la restricción anti-choque la pone 20261209093100 (por cliente). No se toca.';
    return;
  end if;

  alter table public.lr_suite_agenda_citas
    add constraint lr_suite_agenda_citas_sin_choque
    exclude using gist ((tstzrange(inicio, fin, '[)')) with &&)
    where (estado = 'confirmada');
exception
  when duplicate_table then null;
  when duplicate_object then null;
end $cita_choque$;

create index if not exists lr_suite_agenda_citas_inicio_idx
  on public.lr_suite_agenda_citas(inicio);

create index if not exists lr_suite_agenda_citas_wa_idx
  on public.lr_suite_agenda_citas(wa_id, inicio desc);

-- ── 6. Revisiones: qué se corrigió o se frenó antes de enviar ──────────────
create table if not exists public.lr_suite_agenda_revisiones (
  id bigserial primary key,
  wa_id text,
  borrador text not null default '',
  enviado text not null default '',
  veredicto text not null check (veredicto in ('aprobado', 'corregido', 'frenado')),
  observaciones jsonb not null default '[]'::jsonb,
  intentos integer not null default 1,
  modelo text,
  creado_at timestamptz not null default now()
);

create index if not exists lr_suite_agenda_revisiones_creado_idx
  on public.lr_suite_agenda_revisiones(creado_at desc);

-- ── 7. Solicitudes: lo que el asistente no resuelve solo ───────────────────
create table if not exists public.lr_suite_agenda_solicitudes (
  id bigserial primary key,
  wa_id text,
  cita_id uuid references public.lr_suite_agenda_citas(id) on delete set null,
  tipo text not null default 'consulta'
    check (tipo in ('reprogramar', 'cancelar', 'consulta', 'otro')),
  detalle text not null default '',
  estado text not null default 'abierta' check (estado in ('abierta', 'resuelta')),
  creado_at timestamptz not null default now(),
  resuelta_at timestamptz,
  resuelta_por text
);

create index if not exists lr_suite_agenda_solicitudes_abiertas_idx
  on public.lr_suite_agenda_solicitudes(estado, creado_at desc);

-- ── 7 bis. Bitácora del asistente ──────────────────────────────────────────
-- Lo que hace la Edge Function: mensajes que entran, respuestas que salen y errores (Meta,
-- Claude, Google). Es lo que alimenta la tira de estado del módulo. Se conserva un mes.
create table if not exists public.lr_suite_agenda_log (
  id bigserial primary key,
  nivel text not null default 'info' check (nivel in ('info', 'error')),
  origen text not null constraint lr_suite_agenda_log_origen_check
    check (origen in ('webhook', 'claude', 'validacion', 'calendar', 'panel', 'datos', 'voz', 'agenda', 'push')),
  evento text not null,
  wa_id text,
  detalle jsonb not null default '{}'::jsonb,
  creado_at timestamptz not null default now()
);

-- Migración para una instalación anterior del módulo: la bitácora nació con cinco orígenes y el
-- motor escribe siete. `voz` (transcribir una nota de voz) y `datos` (leer los ejemplos de
-- criterio) llegaron después y nadie amplió la restricción, así que la base rechazaba esos cinco
-- apuntes; como anotar() se traga el error a propósito —un bot que deja de contestar porque no
-- pudo escribir su log es peor que un log incompleto—, no se escribieron nunca y nadie se enteró.
-- Faltaban justo los de cuando algo falla, que es cuando se va a mirar la bitácora.
alter table public.lr_suite_agenda_log
  drop constraint if exists lr_suite_agenda_log_origen_check;

alter table public.lr_suite_agenda_log
  add constraint lr_suite_agenda_log_origen_check
  check (origen in ('webhook', 'claude', 'validacion', 'calendar', 'panel', 'datos', 'voz', 'agenda', 'push'));

create index if not exists lr_suite_agenda_log_creado_idx
  on public.lr_suite_agenda_log(creado_at desc);

create index if not exists lr_suite_agenda_log_nivel_idx
  on public.lr_suite_agenda_log(nivel, creado_at desc);

-- Limpieza: la llama la propia función de vez en cuando, así no hace falta otro pg_cron.
create or replace function public.lr_suite_agenda_log_limpiar(p_dias integer default 30)
returns integer
language plpgsql
security definer
set search_path = public
as $limpiar$
declare
  v_borradas integer;
begin
  delete from public.lr_suite_agenda_log
  where creado_at < now() - make_interval(days => least(greatest(coalesce(p_dias, 30), 7), 365));
  get diagnostics v_borradas = row_count;
  return v_borradas;
end $limpiar$;

revoke all on function public.lr_suite_agenda_log_limpiar(integer) from public, anon, authenticated;
grant execute on function public.lr_suite_agenda_log_limpiar(integer) to service_role;

-- ── 8. Seguridad: solo el equipo de la agencia, con sesión ──────────────────────
-- is_lr_suite_pending_user() es la misma puerta del resto de la Suite
-- (src/modules/lista-pendientes/BBDD/security-hardening-2026-09.sql). La service_role de la
-- Edge Function no pasa por aquí: salta RLS por diseño.
do $politicas$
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
  v_modulos text[];
begin
  -- Sin esa función no hay puerta que valga: mejor parar aquí que dejar las tablas abiertas.
  if to_regprocedure('public.is_lr_suite_pending_user()') is null
    or to_regprocedure('public.lr_suite_tiene_modulo(text)') is null
    or to_regprocedure('public.lr_suite_tiene_modulo(text[])') is null then
    raise exception
      'Faltan las llaves de LR Suite. Ejecuta antes src/modules/usuarios-claves/BBDD/perfiles.sql';
  end if;

  foreach v_tabla in array v_tablas loop
    -- Las conversaciones, los mensajes y la configuración del bot las lee también la bandeja de
    -- WhatsApp del CRM (acrmWaCargar y acrmAvisosRevisar), que además apaga y enciende el bot desde
    -- lr_suite_agenda_config. Acotarlas a «agenda» dejaba esa bandeja vacía, y sin un error que lo
    -- explicara, a quien tuviera el CRM y no la Agenda. El resto de las tablas sí son solo de aquí.
    v_modulos := case
      when v_tabla in ('lr_suite_agenda_conversaciones', 'lr_suite_agenda_mensajes',
                       'lr_suite_agenda_config')
        then array['agenda', 'prospeccion']
      else array['agenda']
    end;

    execute format('alter table public.%I enable row level security', v_tabla);
    -- Supabase concede privilegios a anon y authenticated por defecto: anon se queda sin nada y
    -- authenticated pasa además por las políticas de abajo.
    execute format('revoke all on public.%I from anon', v_tabla);
    execute format('grant select, insert, update, delete on public.%I to authenticated', v_tabla);

    execute format('drop policy if exists "agenda lee" on public.%I', v_tabla);
    execute format('drop policy if exists "agenda inserta" on public.%I', v_tabla);
    execute format('drop policy if exists "agenda actualiza" on public.%I', v_tabla);
    execute format('drop policy if exists "agenda borra" on public.%I', v_tabla);

    execute format(
      'create policy "agenda lee" on public.%I for select to authenticated
         using (public.is_lr_suite_pending_user()
                and (select public.lr_suite_tiene_modulo(%L::text[])))', v_tabla, v_modulos);
    execute format(
      'create policy "agenda inserta" on public.%I for insert to authenticated
         with check (public.is_lr_suite_pending_user()
                     and (select public.lr_suite_tiene_modulo(%L::text[])))', v_tabla, v_modulos);
    execute format(
      'create policy "agenda actualiza" on public.%I for update to authenticated
         using (public.is_lr_suite_pending_user()
                and (select public.lr_suite_tiene_modulo(%L::text[])))
         with check (public.is_lr_suite_pending_user()
                     and (select public.lr_suite_tiene_modulo(%L::text[])))', v_tabla, v_modulos, v_modulos);
    execute format(
      'create policy "agenda borra" on public.%I for delete to authenticated
         using (public.is_lr_suite_pending_user()
                and (select public.lr_suite_tiene_modulo(%L::text[])))', v_tabla, v_modulos);
  end loop;
end $politicas$;

-- ── 9. Huecos libres ───────────────────────────────────────────────────────
-- Devuelve los huecos de p_duracion_min que caben dentro del horario de atención, respetan la
-- anticipación mínima y el tope del día, y no pisan ninguna cita confirmada. Lo ocupado en
-- Google Calendar lo descarta la Edge Function con freebusy: aquí no se sale a internet.
create or replace function public.lr_suite_agenda_huecos(
  p_desde date default null,
  p_dias integer default 7,
  p_duracion_min integer default null
)
returns table (inicio timestamptz, fin timestamptz)
language plpgsql
security definer
set search_path = public
stable
as $huecos$
declare
  v_cfg public.lr_suite_agenda_config;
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
  select * into v_cfg from public.lr_suite_agenda_config where app_id = 'lr-suite-agenda';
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

    select count(*) into v_del_dia
    from public.lr_suite_agenda_citas c
    where c.estado = 'confirmada'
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

revoke all on function public.lr_suite_agenda_huecos(date, integer, integer) from public, anon;
grant execute on function public.lr_suite_agenda_huecos(date, integer, integer) to authenticated, service_role;

-- Si la migración del multicliente (20261209093000) ya corrió, la versión buena es la suya, que
-- recibe `p_tenant`. La de aquí se suelta en el acto: con las dos puestas, una llamada de tres
-- argumentos sería ambigua y la base la rechazaría con «function is not unique».
do $huecos_una_sola$
begin
  if to_regprocedure('public.lr_suite_agenda_huecos(date, integer, integer, uuid)') is not null then
    drop function if exists public.lr_suite_agenda_huecos(date, integer, integer);
    raise notice 'Huecos: manda la versión por cliente de 20261209093000.';
  end if;
end $huecos_una_sola$;

-- ── 10. Reservar ───────────────────────────────────────────────────────────
-- Reserva atómica: si el hueco se ocupó entremedio, la restricción de solapamiento la rechaza y
-- devuelve { "ok": false, "motivo": "ocupado" } para que el asistente ofrezca otro horario.
-- p_forzar lo usa el panel para anotar algo fuera del horario de atención a propósito; el choque
-- con otra cita confirmada no se puede forzar nunca.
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
  p_forzar boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $reservar$
declare
  v_fin timestamptz;
  v_cita public.lr_suite_agenda_citas;
begin
  if p_inicio is null or coalesce(p_duracion_min, 0) <= 0 or coalesce(trim(p_nombre), '') = '' then
    return jsonb_build_object('ok', false, 'motivo', 'datos_incompletos');
  end if;

  v_fin := p_inicio + make_interval(mins => p_duracion_min);

  if not p_forzar then
    if not exists (
      select 1
      from public.lr_suite_agenda_huecos((p_inicio at time zone 'UTC')::date - 1, 3, p_duracion_min) h
      where h.inicio = p_inicio
    ) then
      return jsonb_build_object('ok', false, 'motivo', 'fuera_de_horario');
    end if;
  end if;

  begin
    insert into public.lr_suite_agenda_citas
      (inicio, fin, tipo, nombre, marca, wa_id, telefono, correo, motivo, diagnostico, origen)
    values
      (p_inicio, v_fin, coalesce(nullif(p_tipo, ''), 'reunion'), trim(p_nombre), p_marca, p_wa_id,
       p_telefono, p_correo, p_motivo, coalesce(p_diagnostico, '{}'::jsonb),
       case when p_origen = 'equipo' then 'equipo' else 'asistente' end)
    returning * into v_cita;
  exception
    when exclusion_violation then
      return jsonb_build_object('ok', false, 'motivo', 'ocupado');
  end;

  if p_wa_id is not null then
    update public.lr_suite_agenda_conversaciones
    set etapa = 'agendado'
    where wa_id = p_wa_id;
  end if;

  return jsonb_build_object('ok', true, 'cita', to_jsonb(v_cita));
end $reservar$;

revoke all on function public.lr_suite_agenda_reservar(
  timestamptz, integer, text, text, text, text, text, text, text, jsonb, text, boolean
) from public, anon;
grant execute on function public.lr_suite_agenda_reservar(
  timestamptz, integer, text, text, text, text, text, text, text, jsonb, text, boolean
) to authenticated, service_role;

-- Lo mismo que con los huecos: con el multicliente aplicado, la buena es la que recibe `p_tenant`.
do $reservar_una_sola$
begin
  if to_regprocedure('public.lr_suite_agenda_reservar(timestamptz, integer, text, text, text, text, text, text, text, jsonb, text, boolean, uuid)') is not null then
    drop function if exists public.lr_suite_agenda_reservar(
      timestamptz, integer, text, text, text, text, text, text, text, jsonb, text, boolean
    );
    raise notice 'Reservar: manda la versión por cliente de 20261209093000.';
  end if;
end $reservar_una_sola$;

-- ── 11. Mover y cancelar (las usa el panel) ────────────────────────────────
-- Devuelven el google_event_id para que la función del panel actualice o borre el evento.
create or replace function public.lr_suite_agenda_mover(
  p_cita_id uuid,
  p_inicio timestamptz,
  p_duracion_min integer default null,
  p_forzar boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $mover$
declare
  v_cita public.lr_suite_agenda_citas;
  v_dur integer;
begin
  select * into v_cita from public.lr_suite_agenda_citas where id = p_cita_id;
  if not found then
    return jsonb_build_object('ok', false, 'motivo', 'no_existe');
  end if;

  v_dur := coalesce(p_duracion_min, (extract(epoch from (v_cita.fin - v_cita.inicio)) / 60)::integer);

  if not p_forzar and not exists (
    select 1
    from public.lr_suite_agenda_huecos((p_inicio at time zone 'UTC')::date - 1, 3, v_dur) h
    where h.inicio = p_inicio
  ) then
    return jsonb_build_object('ok', false, 'motivo', 'fuera_de_horario');
  end if;

  begin
    update public.lr_suite_agenda_citas
    set inicio = p_inicio,
        fin = p_inicio + make_interval(mins => v_dur),
        updated_at = now()
    where id = p_cita_id
    returning * into v_cita;
  exception
    when exclusion_violation then
      return jsonb_build_object('ok', false, 'motivo', 'ocupado');
  end;

  return jsonb_build_object('ok', true, 'cita', to_jsonb(v_cita));
end $mover$;

revoke all on function public.lr_suite_agenda_mover(uuid, timestamptz, integer, boolean) from public, anon;
grant execute on function public.lr_suite_agenda_mover(uuid, timestamptz, integer, boolean) to authenticated, service_role;

create or replace function public.lr_suite_agenda_cancelar(
  p_cita_id uuid,
  p_motivo text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $cancelar$
declare
  v_cita public.lr_suite_agenda_citas;
begin
  update public.lr_suite_agenda_citas
  set estado = 'cancelada',
      notas = case
                when coalesce(trim(p_motivo), '') = '' then notas
                else trim(coalesce(notas || E'\n', '') || 'Cancelada: ' || trim(p_motivo))
              end,
      updated_at = now()
  where id = p_cita_id
  returning * into v_cita;

  if not found then
    return jsonb_build_object('ok', false, 'motivo', 'no_existe');
  end if;

  return jsonb_build_object('ok', true, 'cita', to_jsonb(v_cita));
end $cancelar$;

revoke all on function public.lr_suite_agenda_cancelar(uuid, text) from public, anon;
grant execute on function public.lr_suite_agenda_cancelar(uuid, text) to authenticated, service_role;

-- ── 12. Resumen para el panel ──────────────────────────────────────────────
-- Una sola lectura por pantalla: citas del rango, conversaciones recientes, solicitudes
-- abiertas y contadores. Pensada para gastar poco egress (plan gratuito).
create or replace function public.lr_suite_agenda_resumen(
  p_desde date default null,
  p_dias integer default 7,
  p_chats integer default 40
)
returns jsonb
language plpgsql
security definer
set search_path = public
stable
as $resumen$
declare
  v_cfg public.lr_suite_agenda_config;
  v_tz text;
  v_desde date;
  v_hasta date;
begin
  if not (public.is_lr_suite_pending_user() and public.lr_suite_tiene_modulo('agenda')) then
    raise exception 'sin permiso';
  end if;

  select * into v_cfg from public.lr_suite_agenda_config where app_id = 'lr-suite-agenda';
  v_tz := coalesce(nullif(v_cfg.zona_horaria, ''), 'America/Lima');
  v_desde := coalesce(p_desde, (now() at time zone v_tz)::date);
  v_hasta := v_desde + least(greatest(coalesce(p_dias, 7), 1), 60);

  return jsonb_build_object(
    'zona_horaria', v_tz,
    'bot_activo', coalesce(v_cfg.bot_activo, true),
    'desde', v_desde,
    'hasta', v_hasta,
    'citas', coalesce((
      select jsonb_agg(to_jsonb(c) order by c.inicio)
      from public.lr_suite_agenda_citas c
      where c.inicio >= (v_desde::text || ' 00:00')::timestamp at time zone v_tz
        and c.inicio < (v_hasta::text || ' 00:00')::timestamp at time zone v_tz
    ), '[]'::jsonb),
    'conversaciones', coalesce((
      select jsonb_agg(to_jsonb(t))
      from (
        select *
        from public.lr_suite_agenda_conversaciones
        order by ultimo_mensaje_at desc
        limit least(greatest(coalesce(p_chats, 40), 1), 200)
      ) t
    ), '[]'::jsonb),
    'solicitudes', coalesce((
      select jsonb_agg(to_jsonb(s) order by s.creado_at desc)
      from public.lr_suite_agenda_solicitudes s
      where s.estado = 'abierta'
    ), '[]'::jsonb),
    'salud', jsonb_build_object(
      'ultimo_entrante', (
        select max(creado_at) from public.lr_suite_agenda_mensajes where rol = 'cliente'
      ),
      'ultima_respuesta', (
        select max(creado_at) from public.lr_suite_agenda_mensajes where rol = 'asistente'
      ),
      'errores_7d', (
        select count(*)
        from public.lr_suite_agenda_log
        where nivel = 'error' and creado_at > now() - interval '7 days'
      ),
      'ultimo_error', (
        select to_jsonb(t)
        from (
          select origen, evento, detalle, creado_at
          from public.lr_suite_agenda_log
          where nivel = 'error'
          order by creado_at desc
          limit 1
        ) t
      ),
      'calendario', case when coalesce(nullif(v_cfg.calendar_id, ''), '') = '' then 'sin_configurar' else 'configurado' end
    ),
    'contadores', jsonb_build_object(
      'citas_hoy', (
        select count(*)
        from public.lr_suite_agenda_citas c
        where c.estado = 'confirmada'
          and (c.inicio at time zone v_tz)::date = (now() at time zone v_tz)::date
      ),
      'chats_atencion', (
        select count(*) from public.lr_suite_agenda_conversaciones where atencion is not null
      ),
      'chats_humano', (
        select count(*) from public.lr_suite_agenda_conversaciones where estado = 'humano'
      ),
      'revisiones_frenadas_7d', (
        select count(*)
        from public.lr_suite_agenda_revisiones
        where veredicto = 'frenado' and creado_at > now() - interval '7 days'
      )
    )
  );
end $resumen$;

revoke all on function public.lr_suite_agenda_resumen(date, integer, integer) from public, anon;
grant execute on function public.lr_suite_agenda_resumen(date, integer, integer) to authenticated;

-- ── 13. Historial de un chat ───────────────────────────────────────────────
create or replace function public.lr_suite_agenda_chat(
  p_wa_id text,
  p_limite integer default 60
)
returns jsonb
language plpgsql
security definer
set search_path = public
stable
as $chat$
begin
  if not (public.is_lr_suite_pending_user() and public.lr_suite_tiene_modulo('agenda')) then
    raise exception 'sin permiso';
  end if;

  return jsonb_build_object(
    'conversacion', (
      select to_jsonb(c) from public.lr_suite_agenda_conversaciones c where c.wa_id = p_wa_id
    ),
    'mensajes', coalesce((
      select jsonb_agg(to_jsonb(t) order by (t.creado_at))
      from (
        select *
        from public.lr_suite_agenda_mensajes
        where wa_id = p_wa_id
        order by creado_at desc
        limit least(greatest(coalesce(p_limite, 60), 1), 300)
      ) t
    ), '[]'::jsonb),
    'citas', coalesce((
      select jsonb_agg(to_jsonb(c) order by c.inicio desc)
      from public.lr_suite_agenda_citas c
      where c.wa_id = p_wa_id
    ), '[]'::jsonb),
    'revisiones', coalesce((
      select jsonb_agg(to_jsonb(t))
      from (
        select *
        from public.lr_suite_agenda_revisiones
        where wa_id = p_wa_id
        order by creado_at desc
        limit 20
      ) t
    ), '[]'::jsonb)
  );
end $chat$;

revoke all on function public.lr_suite_agenda_chat(text, integer) from public, anon;
grant execute on function public.lr_suite_agenda_chat(text, integer) to authenticated;


-- ═══════════════════════════════════════════════════════════════════════════
-- Paso 3  (agenda/20261209093000_agente_multicliente.sql)
-- ═══════════════════════════════════════════════════════════════════════════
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


-- ═══════════════════════════════════════════════════════════════════════════
-- Paso 4
-- ═══════════════════════════════════════════════════════════════════════════
-- ── Paso 4: fuera los provisionales ────────────────────────────────────────
-- A partir de aquí no deben existir en este proyecto. El cascade se lleva las políticas que los
-- usaban, que son justo las que sustituyen los pasos 5 a 7.
drop function public.lr_suite_tiene_modulo(text) cascade;
drop function public.lr_suite_tiene_modulo(text[]) cascade;
drop function public.is_lr_suite_pending_user() cascade;


-- ═══════════════════════════════════════════════════════════════════════════
-- Paso 5  (00-portero.sql)
-- ═══════════════════════════════════════════════════════════════════════════
-- El portero del producto: «¿de qué clientes eres miembro?».
--
-- ⚠️ ESTE ARCHIVO NO SE APLICA AL PROYECTO DE LA AGENCIA. ⚠️
--
-- Vive en `producto/BBDD/` y NO en `supabase/migrations/` justamente para que el workflow «Aplicar
-- una migración» no lo encuentre. Aplicado a la base de `suite.limaretail.com` reemplazaría las
-- políticas de la Suite por otras que preguntan por una pertenencia que ahí no existe, y la Suite se
-- quedaría sin ver sus propios datos. Va al proyecto de `agente.limaretail.com` y a ninguno más.
--
-- ── Qué sustituye y por qué no basta con renombrar ─────────────────────────
-- En la Suite el portero es `is_lr_suite_pending_user()`: compara el correo del usuario contra dos
-- escritos a mano, el equipo de la agencia. Eso es correcto para una herramienta de dos personas y no
-- significa nada en un producto donde los usuarios son clientes.
--
-- El atajo que hay que NO tomar, porque es el que sale solo: definir aquí una función con ese mismo
-- nombre que devuelva «es miembro de alguna cuenta». Las 83 políticas y la guarda de instalación de
-- `agenda.sql` pasarían sin tocar una línea… y cada cliente leería las conversaciones de todos los
-- demás, porque ese predicado no mira el `tenant_id`. Es el riesgo 1 del plan convertido en atajo:
-- el aislamiento tiene que estar EN la comparación, no al lado.
--
-- Por eso el portero nuevo no devuelve un sí o un no: devuelve **de qué clientes eres miembro**, y
-- la política compara el `tenant_id` de cada fila contra esa lista.
begin;

-- Devuelve los clientes de los que el usuario de la sesión es miembro. Normalmente uno; los de rol
-- 'agencia' —personal de Lima Retail— pueden ser varios.
--
-- Devuelve un conjunto y no un solo uuid a propósito. Hay una función hermana en la Suite,
-- `lr_agente_tenant_actual()`, que hace `limit 1` sobre esta misma tabla: sirve para rellenar el
-- `tenant_id` de una fila nueva, donde hay que elegir uno. Para decidir qué se puede LEER, `limit 1`
-- es un error silencioso: a alguien con dos clientes le escondería uno de los dos sin avisar, y el
-- síntoma sería «faltan conversaciones», que nadie relaciona con un portero.
create or replace function public.lr_agente_mis_tenants()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $mis$
  select m.tenant_id
  from public.lr_agente_miembros m
  where m.user_id = auth.uid()
$mis$;

-- `security definer` no es cosmético aquí, y quitarlo rompe la base entera de una forma que cuesta
-- diagnosticar: `lr_agente_miembros` también tiene RLS, y sus políticas preguntan por la pertenencia.
-- Sin `security definer`, leer la tabla llamaría a esta función, que leería la tabla, que llamaría a
-- la función: recursión infinita en la primera consulta que haga cualquiera.
--
-- Funciona porque una función `security definer` corre como su dueño, y el dueño de la tabla se
-- salta las políticas. **Lo que rompe eso es `alter table public.lr_agente_miembros force row level
-- security`**: con FORCE, ni el dueño se las salta, y vuelve la recursión. Si alguien añade esa
-- línea un día «por seguridad», esto se cae. No la añadas.
revoke all on function public.lr_agente_mis_tenants() from public, anon;
grant execute on function public.lr_agente_mis_tenants() to authenticated, service_role;

comment on function public.lr_agente_mis_tenants() is
  'Los clientes de los que el usuario de la sesión es miembro. Es el portero del producto: las políticas comparan el tenant_id de la fila contra esta lista.';

-- Y la guarda de la que depende el resto: si alguien instala las tablas antes que el portero, las
-- políticas se crearían contra una función que no existe. Postgres no se queja al crear la política
-- —comprueba la expresión al usarla—, así que el fallo aparecería en la primera consulta de un
-- cliente y no al instalar. Mejor reventar aquí.
--
-- La Suite tiene esta misma guarda para su portero en `agenda.sql:290`, y es la razón por la que
-- portar las políticas son DOS cambios y no uno: si solo se cambia el predicado del bucle y se deja
-- la guarda vieja, el instalador aborta pidiendo una función que en este proyecto no debe existir.
do $comprobar$
begin
  if to_regprocedure('public.lr_agente_mis_tenants()') is null then
    raise exception 'El portero no quedó instalado: revisa este mismo archivo antes de seguir.';
  end if;

  -- Y al revés: el portero de la Suite no pinta nada aquí. Si aparece, es que alguien ejecutó en
  -- este proyecto un archivo de la agencia, y lo que viene detrás son políticas que dejan entrar a
  -- dos correos de Lima Retail a los datos de los clientes.
  if to_regprocedure('public.is_lr_suite_pending_user()') is not null then
    raise exception 'Aquí existe is_lr_suite_pending_user(), que es el portero de la herramienta interna. Este proyecto es el del producto: revisa qué se ejecutó antes.';
  end if;
end $comprobar$;

commit;


-- ═══════════════════════════════════════════════════════════════════════════
-- Paso 6  (10-politicas.sql)
-- ═══════════════════════════════════════════════════════════════════════════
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


-- ═══════════════════════════════════════════════════════════════════════════
-- Paso 7  (20-cuentas.sql)
-- ═══════════════════════════════════════════════════════════════════════════
-- Las tablas de cuentas: quién eres y a qué cliente perteneces.
--
-- ⚠️ ESTE ARCHIVO NO SE APLICA AL PROYECTO DE LA AGENCIA. ⚠️ Ver la cabecera de 00-portero.sql.
--
-- Esto faltaba, y se descubrió construyendo la app: `10-politicas.sql` porta las nueve tablas de la
-- agenda, pero `lr_agente_tenants` y `lr_agente_miembros` se quedaron con las políticas de
-- `20261209093000_agente_multicliente.sql`, que preguntan por `is_lr_suite_pending_user()`. En este
-- proyecto esa función no existe, así que la primera pregunta que hace la app al entrar —«¿de qué
-- cuenta soy miembro?»— fallaba, y sin respuesta no sabe si enseñar la bandeja o la pantalla del
-- primer número.
--
-- Se ejecuta DESPUÉS de 00-portero.sql.
begin;

do $cuentas$
begin
  if to_regprocedure('public.lr_agente_mis_tenants()') is null then
    raise exception 'Falta public.lr_agente_mis_tenants(). Ejecuta antes producto/BBDD/00-portero.sql';
  end if;

  -- ── lr_agente_tenants ────────────────────────────────────────────────────
  -- Solo lectura, y solo de los clientes de los que eres miembro. Crear o cambiar una cuenta no es
  -- cosa del cliente: lo hace el alta, que corre en la Edge Function.
  execute 'alter table public.lr_agente_tenants enable row level security';
  execute 'revoke all on public.lr_agente_tenants from anon, authenticated';
  execute 'grant select on public.lr_agente_tenants to authenticated';

  -- La vieja se quita por nombre. Dejarla viva sería dejar una segunda puerta: dos políticas de
  -- SELECT sobre la misma tabla se suman con OR, así que basta una permisiva olvidada para que no
  -- haya aislamiento, y no daría ningún error.
  execute 'drop policy if exists "tenants lee" on public.lr_agente_tenants';
  execute 'drop policy if exists "producto tenants lee" on public.lr_agente_tenants';
  execute 'create policy "producto tenants lee" on public.lr_agente_tenants for select to authenticated
             using (id in (select public.lr_agente_mis_tenants()))';

  -- ── lr_agente_miembros ───────────────────────────────────────────────────
  -- Ves a los miembros de tu cuenta: es lo que permite mostrar quién atiende cada conversación.
  --
  -- Esta es la política que parece que se va a morder la cola —pregunta por la pertenencia leyendo
  -- la tabla de pertenencias— y no lo hace, porque `lr_agente_mis_tenants()` es `security definer`
  -- y corre como su dueño, que se salta las políticas. Lo que rompería eso es un
  -- `force row level security` sobre esta tabla: con FORCE ni el dueño se las salta y vuelve la
  -- recursión infinita, en la primera consulta que haga cualquiera. No lo pongas.
  execute 'alter table public.lr_agente_miembros enable row level security';
  execute 'revoke all on public.lr_agente_miembros from anon, authenticated';
  execute 'grant select on public.lr_agente_miembros to authenticated';

  execute 'drop policy if exists "miembros lee" on public.lr_agente_miembros';
  execute 'drop policy if exists "producto miembros lee" on public.lr_agente_miembros';
  execute 'create policy "producto miembros lee" on public.lr_agente_miembros for select to authenticated
             using (tenant_id in (select public.lr_agente_mis_tenants()))';

  -- Sin políticas de insert, update ni delete, y a propósito. Invitar al segundo usuario todavía no
  -- existe como pantalla, y una política que concede un poder que ninguna pantalla usa es un poder
  -- que nadie mira. Cuando se construya la invitación, entra aquí y con la prueba delante.

  -- ── lr_agente_numeros ────────────────────────────────────────────────────
  -- Aquí vive el `token` de WhatsApp de cada cliente, en texto. Esta tabla NO se abre a
  -- `authenticated`: ni select. Quien la necesita es el webhook, que corre como `service_role`.
  --
  -- El día que la app tenga que enseñar «tu número conectado», no se concede select a esta tabla:
  -- se hace una vista o una función que devuelva el número y deje el token fuera. Conceder select
  -- «solo para leer el número» entrega también el token, porque RLS filtra filas y no columnas.
  execute 'alter table public.lr_agente_numeros enable row level security';
  execute 'revoke all on public.lr_agente_numeros from anon, authenticated';
  execute 'drop policy if exists "numeros lee" on public.lr_agente_numeros';
end $cuentas$;

-- Y la comprobación de que lo de arriba quedó como dice. Se hace aquí y no en la prueba porque esto
-- corre contra la base de verdad: si alguien concede un permiso sobre la tabla del token, este
-- archivo se niega a terminar la próxima vez que se ejecute.
do $comprobar$
declare
  v_permisos text;
begin
  select string_agg(distinct privilege_type, ', ')
    into v_permisos
    from information_schema.role_table_grants
   where table_schema = 'public'
     and table_name = 'lr_agente_numeros'
     and grantee in ('anon', 'authenticated');

  if v_permisos is not null then
    raise exception
      'lr_agente_numeros tiene permisos para anon/authenticated (%): ahí está el token de WhatsApp de cada cliente y no debe salir de service_role.',
      v_permisos;
  end if;
end $comprobar$;

commit;


-- ═══════════════════════════════════════════════════════════════════════════
-- Paso 8  (30-planes.sql)
-- ═══════════════════════════════════════════════════════════════════════════
-- El plan de cada cliente y sus topes: lo que el freno de gasto mira antes de contestar.
--
-- ⚠️ ESTE ARCHIVO NO SE APLICA AL PROYECTO DE LA AGENCIA. ⚠️ Ver la cabecera de 00-portero.sql.
--
-- ── Qué hace y qué NO hace ─────────────────────────────────────────────────
-- Añade seis columnas a `lr_agente_tenants` y deja los permisos como ya estaban: `authenticated`
-- solo lee. El cliente ve su plan y sus topes —los necesita para entender qué compró— y no puede
-- tocar ni uno. Activar un plan es cosa del servidor, que corre como `service_role`.
--
-- Esto no cobra nada ni activa nada: solo deja dónde anotarlo.
--
-- ── Por qué `plan_activo` y no `activo` ────────────────────────────────────
-- `activo` YA EXISTE en esta tabla desde `20261209093000_agente_multicliente.sql`, con
-- `not null default true`, y significa otra cosa: «esta cuenta está habilitada». Lima Retail lo
-- tiene en true desde el primer día.
--
-- Reutilizarlo para «el plan está pagado» habría tenido dos efectos, y el segundo es grave: toda
-- cuenta que ya existe pasaría a parecer un plan pagado, y el panel le habilitaría conectar su
-- número sin haber cobrado nada. Son dos preguntas distintas —¿la cuenta está habilitada? ¿el plan
-- está al día?— y meterlas en la misma columna significa no poder volver a separarlas.
--
-- Así que son dos, y para usar el producto hacen falta las dos: una cuenta suspendida por Lima
-- Retail no trabaja aunque haya pagado, y una que no ha pagado no trabaja aunque esté habilitada.
--
-- ── Por qué el permiso y no solo la política ───────────────────────────────
-- La protección de verdad aquí es que `authenticated` **no tiene UPDATE** sobre la tabla. Una
-- política de UPDATE no habría bastado nunca: RLS filtra filas, no columnas, así que una política
-- que dejara al cliente cambiar «su» fila le dejaría cambiar `plan_activo` y `limite_leads` en esa
-- misma fila. Es decir, regalarse el plan Escala con una llamada desde el navegador.
--
-- El día que haga falta que el cliente cambie algo suyo —el nombre del negocio, por ejemplo—, el
-- UPDATE se concede **por columnas**: `grant update (nombre) on public.lr_agente_tenants to
-- authenticated`, y nunca a secas. Por eso al final hay una guarda que se niega a terminar si
-- alguien concede insert, update o delete a secas.
--
-- Se ejecuta DESPUÉS de 20-cuentas.sql.
begin;

do $planes$
begin
  if to_regclass('public.lr_agente_tenants') is null then
    raise exception 'Falta public.lr_agente_tenants. Ejecuta antes los pasos de producto/BBDD/INSTALAR.md';
  end if;

  -- `if not exists` en cada una: esto se puede correr dos veces sin romper nada, y `activo` no se
  -- toca —ni se redefine ni se le cambia el valor a nadie—, que es lo que pedía respetarla.
  execute $sql$
    alter table public.lr_agente_tenants
      add column if not exists plan             text        not null default 'sin_plan',
      add column if not exists plan_activo      boolean     not null default false,
      add column if not exists limite_leads     integer     not null default 0,
      add column if not exists limite_tokens    bigint      not null default 0,
      add column if not exists vigente_hasta    timestamptz,
      add column if not exists numero_conectado boolean     not null default false,
      add column if not exists mp_preapproval_id text
  $sql$;
end $planes$;

-- Dos clientes no pueden compartir la misma suscripción de Mercado Pago. Sin esto, un identificador
-- mal copiado activaría el plan de otro y nadie se enteraría hasta que uno de los dos se quedara
-- sin servicio.
create unique index if not exists lr_agente_tenants_mp_preapproval_id_unico
  on public.lr_agente_tenants (mp_preapproval_id)
  where mp_preapproval_id is not null;

-- ── Los pagos que no encuentran cuenta ─────────────────────────────────────
--
-- El webhook empareja por el correo del pagador, y el caso normal es que alguien pague con su
-- Mercado Pago personal habiéndose registrado con el del negocio. Entonces el dinero entra y no hay
-- a quién activarle nada.
--
-- Lo que no puede pasar es que eso se pierda. Un pago sin cuenta se anota aquí para que alguien lo
-- vea y lo resuelva; sin esta tabla la única señal sería un cliente escribiendo enfadado dos días
-- después, si es que escribe. Por eso el webhook contesta 200 y lo anota en vez de fallar: si
-- fallara, Mercado Pago reintentaría durante días un pago que ningún reintento va a arreglar.
create table if not exists public.lr_agente_pagos_huerfanos (
  id                  uuid primary key default gen_random_uuid(),
  mp_preapproval_id   text not null unique,
  payer_email         text,
  preapproval_plan_id text,
  estado              text,
  visto_at            timestamptz not null default now(),
  resuelto            boolean not null default false,
  nota                text
);

-- Aquí hay correos de personas que pagaron. No se abre al navegador ni para leer: solo el servidor,
-- que corre como service_role y se salta la RLS por definición.
alter table public.lr_agente_pagos_huerfanos enable row level security;
revoke all on public.lr_agente_pagos_huerfanos from anon, authenticated;

-- Para quien abra la tabla en el panel de Supabase dentro de seis meses y no tenga este archivo
-- delante. Cuestan nada y evitan la pregunta.
comment on column public.lr_agente_tenants.plan is
  'Clave del plan contratado: sin_plan, emprendedor, negocio o escala. Los precios y los topes que ve el cliente están en lr-config.js del repositorio del producto, y tienen que coincidir con limite_leads y limite_tokens de esta fila.';
comment on column public.lr_agente_tenants.plan_activo is
  'El plan está pagado y al día. Lo pone el servidor al confirmarse el pago, nunca el navegador. Distinto de activo, que dice si la cuenta está habilitada: para trabajar hacen falta las dos.';
comment on column public.lr_agente_tenants.activo is
  'La cuenta está habilitada por Lima Retail. No dice nada sobre el pago: eso es plan_activo.';
comment on column public.lr_agente_tenants.limite_leads is
  'Leads nuevos al mes antes de que el freno corte. 0 significa cortar siempre.';
comment on column public.lr_agente_tenants.limite_tokens is
  'Tokens al mes antes de que el freno corte. 0 significa cortar siempre.';
comment on column public.lr_agente_tenants.vigente_hasta is
  'Hasta cuándo vale el plan. Nulo es sin caducidad. Un plan vencido no está al día aunque plan_activo diga true, y la app lo trata así.';
comment on column public.lr_agente_tenants.mp_preapproval_id is
  'Identificador de la suscripción en Mercado Pago. Es por donde el webhook encuentra la cuenta en las renovaciones y las bajas, sin depender del correo del pagador. Único: dos cuentas no pueden compartir suscripción.';
comment on column public.lr_agente_tenants.numero_conectado is
  'Si el cliente ya conectó su número. Vive aquí y no se deduce de lr_agente_numeros porque esa tabla guarda el token y está cerrada al cliente: sin esta columna el panel no puede saber si ya terminó ese paso.';

-- Dos incoherencias que la base no debe poder guardar, porque las dos acaban igual —un cliente que
-- paga y no puede usar nada— y ninguna daría error en su momento.
alter table public.lr_agente_tenants drop constraint if exists lr_agente_tenants_plan_valido;
alter table public.lr_agente_tenants add constraint lr_agente_tenants_plan_valido
  check (plan in ('sin_plan', 'emprendedor', 'negocio', 'escala'));

alter table public.lr_agente_tenants drop constraint if exists lr_agente_tenants_plan_coherente;
alter table public.lr_agente_tenants add constraint lr_agente_tenants_plan_coherente
  check (
    not plan_activo
    or (plan <> 'sin_plan' and limite_leads > 0 and limite_tokens > 0)
  );

-- ── Encontrar la cuenta por el correo del pagador ──────────────────────────
--
-- El webhook necesita pasar de un correo a una cuenta, y los correos viven en `auth.users`, que no
-- se puede consultar desde fuera de la base. Esto lo resuelve dentro, en una función, en vez de
-- listar todos los usuarios por la API de administración y filtrarlos fuera —que además sacaría
-- del proyecto el correo de todo el mundo para encontrar uno—.
--
-- `security definer` porque tiene que leer `auth.users`, y por eso mismo se le quita el permiso a
-- todos menos a `service_role`: una función que traduce correo → cuenta, abierta al navegador, dice
-- si una dirección tiene cuenta aquí y de quién es. `search_path` fijo para que nadie pueda cambiar
-- qué significa `lr_agente_miembros` dentro de ella.
--
-- Si hay varios miembros, gana el admin: es quien contrató.
create or replace function public.lr_agente_tenant_por_correo(p_correo text)
returns uuid
language sql
stable
security definer
set search_path = public, auth
as $fn$
  select m.tenant_id
    from auth.users u
    join public.lr_agente_miembros m on m.user_id = u.id
   where lower(u.email) = lower(trim(p_correo))
   order by (m.rol = 'admin') desc, m.created_at
   limit 1
$fn$;

revoke all on function public.lr_agente_tenant_por_correo(text) from public, anon, authenticated;

-- Los permisos, otra vez y a propósito. 20-cuentas.sql ya los deja así; repetirlo aquí es lo que
-- hace que este archivo sea seguro de correr solo, sin depender de que el otro se ejecutara antes
-- ni de que nadie haya tocado nada por el panel desde entonces.
revoke insert, update, delete, truncate on public.lr_agente_tenants from anon, authenticated;
grant select on public.lr_agente_tenants to authenticated;

-- Y la comprobación. Igual que en 20-cuentas.sql: corre contra la base de verdad, así que si
-- alguien concede escritura sobre esta tabla, este archivo se niega a terminar la próxima vez.
do $comprobar$
declare
  v_escrituras text;
  v_faltan     text;
begin
  select string_agg(distinct privilege_type, ', ')
    into v_escrituras
    from information_schema.role_table_grants
   where table_schema = 'public'
     and table_name = 'lr_agente_tenants'
     and grantee in ('anon', 'authenticated')
     and privilege_type in ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE');

  if v_escrituras is not null then
    raise exception
      'lr_agente_tenants tiene permisos de escritura para anon/authenticated (%): con eso un cliente se pone plan_activo = true y el plan que quiera desde el navegador. Si hace falta que edite algo suyo, concede UPDATE por columnas, nunca a secas.',
      v_escrituras;
  end if;

  if not exists (
    select 1 from information_schema.role_table_grants
     where table_schema = 'public' and table_name = 'lr_agente_tenants'
       and grantee = 'authenticated' and privilege_type = 'SELECT'
  ) then
    raise exception 'authenticated no puede leer lr_agente_tenants: el panel no podría saber qué plan tiene nadie.';
  end if;

  select string_agg(c, ', ')
    into v_faltan
    from unnest(array['plan', 'plan_activo', 'limite_leads', 'limite_tokens', 'vigente_hasta',
                      'numero_conectado', 'mp_preapproval_id']) as c
   where not exists (
     select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'lr_agente_tenants' and column_name = c
   );

  if v_faltan is not null then
    raise exception 'Faltan columnas en lr_agente_tenants: %', v_faltan;
  end if;

  if to_regclass('public.lr_agente_pagos_huerfanos') is null then
    raise exception 'Falta lr_agente_pagos_huerfanos: sin ella, un pago que no encuentra cuenta se pierde sin dejar rastro.';
  end if;

  raise notice 'lr_agente_tenants lista: columnas de plan y de cobro, lectura para authenticated y ninguna escritura.';
end $comprobar$;

commit;


-- ═══════════════════════════════════════════════════════════════════════════
-- Paso 9  (40-motor.sql)
-- ═══════════════════════════════════════════════════════════════════════════
-- Lo que le falta a la base para que corra el motor del agente, y la doble llave del gasto.
--
-- ⚠️ ESTE ARCHIVO NO SE APLICA AL PROYECTO DE LA AGENCIA. ⚠️ Ver la cabecera de 00-portero.sql.
--
-- Se ejecuta DESPUÉS de 30-planes.sql. Cuatro bloques:
--
--   1. Matar al cliente cero. En la Suite es el respaldo que hace que todo siga funcionando con un
--      solo negocio; aquí es el agujero por el que los datos de un cliente acabarían en la cuenta
--      de otro. Se desarma a propósito y con ruido.
--   2. Las dos tablas que el motor lee y que el instalador no traía: los criterios del revisor y
--      la bitácora de corridas.
--   3. El historial de consumo, una fila por llamada al modelo, con su cliente.
--   4. El contador del periodo y las dos funciones que lo usan: una autoriza antes de llamar a la
--      IA y la otra anota lo gastado después.
begin;

do $guarda$
begin
  if to_regprocedure('public.lr_agente_mis_tenants()') is null then
    raise exception 'Falta public.lr_agente_mis_tenants(). Ejecuta antes producto/BBDD/00-portero.sql';
  end if;
  if to_regclass('public.lr_agente_tenants') is null then
    raise exception 'Falta public.lr_agente_tenants. Ejecuta los pasos anteriores de INSTALAR.md';
  end if;
  -- 30-planes.sql tiene que haber corrido: la doble llave lee sus columnas.
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'lr_agente_tenants' and column_name = 'plan_activo'
  ) then
    raise exception 'Falta la columna plan_activo. Ejecuta antes producto/BBDD/30-planes.sql';
  end if;
end $guarda$;

-- ═══════════════════════════════════════════════════════════════════════════
-- 1. Aquí no hay cliente cero
-- ═══════════════════════════════════════════════════════════════════════════
-- `20261209093000_agente_multicliente.sql` es una migración pensada para una base que YA estaba
-- funcionando con un solo negocio. Para no romper nada aquel día, le puso a cada tabla de la agenda
-- un `default public.lr_agente_tenant_cero()`: toda fila que no diga de quién es, es de Lima Retail.
-- En la Suite eso es exactamente lo correcto.
--
-- En el producto es lo contrario de lo correcto. Un `insert` al que se le olvide el `tenant_id` no
-- falla: acierta, y guarda la conversación de un cliente en la cuenta de otro. Es el fallo que no se
-- nota —nadie ve un error, los datos simplemente aparecen donde no son— y es justo el que un
-- producto multicliente no se puede permitir.
--
-- Así que se quita el default. A partir de aquí, una fila sin `tenant_id` revienta con una
-- violación de `not null`, que es ruidosa, inmediata y aparece en la bitácora de la función que la
-- provocó.
do $sin_default$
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
    if to_regclass('public.' || v_tabla) is not null then
      execute format('alter table public.%I alter column tenant_id drop default', v_tabla);
    end if;
  end loop;
end $sin_default$;

-- La bitácora es la excepción, y conviene entender por qué antes de "arreglarla".
--
-- Hay eventos que de verdad no son de nadie: «llegó un mensaje a un número que no está dado de
-- alta» ocurre precisamente cuando no se pudo averiguar de quién era. Con `tenant_id not null` ese
-- apunte no se puede escribir, y el único rastro del intento desaparece justo en el caso en que más
-- falta hace. Así que aquí sí se admite nulo: significa «no se supo», no «se olvidó».
do $log_sin_tenant$
begin
  if to_regclass('public.lr_suite_agenda_log') is not null then
    execute 'alter table public.lr_suite_agenda_log alter column tenant_id drop not null';
  end if;
end $log_sin_tenant$;

-- ── Un defecto que venía de la Suite y aquí se arregla ─────────────────────
-- `lr_suite_agenda_log.origen` solo admite cinco valores, y el motor escribe dos más: «datos»
-- (cuando no pudo leer los criterios o el conocimiento) y «voz» (cuando no pudo transcribir una
-- nota). El CHECK los rechaza, `anotar()` se traga el error para no cortar la conversación, y el
-- resultado es que esos dos apuntes no se escriben jamás.
--
-- O sea que el rastro desaparece exactamente en los dos casos en los que alguien iría a buscarlo.
-- No se nota porque nadie echa de menos una línea que nunca existió.
do $origenes$
declare
  v_check text;
begin
  if to_regclass('public.lr_suite_agenda_log') is null then
    return;
  end if;
  select con.conname into v_check
    from pg_constraint con
   where con.conrelid = 'public.lr_suite_agenda_log'::regclass
     and con.contype = 'c'
     and pg_get_constraintdef(con.oid) like '%origen%';
  if v_check is not null then
    execute format('alter table public.lr_suite_agenda_log drop constraint %I', v_check);
  end if;
  execute $$alter table public.lr_suite_agenda_log
              add constraint lr_suite_agenda_log_origen_valido
              check (origen in ('webhook', 'claude', 'validacion', 'calendar', 'panel', 'datos', 'voz'))$$;
end $origenes$;

-- Y la función que devolvía el respaldo deja de devolverlo.
--
-- No se borra: `lr_suite_agenda_huecos`, `lr_suite_agenda_reservar` y `lr_suite_agenda_cancelar` la
-- llaman dentro de un `coalesce(p_tenant, lr_agente_tenant_cero())`, y borrarla las rompería al
-- crearlas. Lo que se hace es que, si alguien llega hasta aquí, se entere: COALESCE no evalúa el
-- segundo argumento cuando el primero no es nulo, así que esto solo salta cuando una llamada se
-- olvidó de decir de qué cliente es. Que es exactamente cuando queremos que salte.
create or replace function public.lr_agente_tenant_cero()
returns uuid
language plpgsql
stable
security definer
set search_path = public
as $cero$
begin
  raise exception
    'En el producto no hay cliente cero: la llamada tiene que decir de qué cliente es (p_tenant). '
    'Si ves esto en la bitácora, hay una función del motor que no está pasando el tenant_id.';
end $cero$;

revoke all on function public.lr_agente_tenant_cero() from public, anon;
grant execute on function public.lr_agente_tenant_cero() to authenticated, service_role;

comment on function public.lr_agente_tenant_cero() is
  'Reventaba a propósito: en el producto no existe el cliente cero. Ver producto/BBDD/40-motor.sql.';

-- La fila `lima-retail` que creó el paso 3 se queda donde está, y no es descuido.
--
-- Borrarla arrastraría en cascada la configuración y los estándares que `agenda.sql` dejó sembrados,
-- que son la plantilla con la que se da de alta un cliente nuevo. Y es inofensiva: nadie es miembro
-- de ella, así que RLS no se la enseña a ningún cliente, y sin el default de arriba ya no le cae
-- nada nuevo encima. Lo que sí se comprueba es que no tenga conversaciones: si las tiene, es que
-- alguien atendió mensajes antes de quitar el default y hay datos mal atribuidos que mirar a mano.
do $cero_vacio$
declare
  v_cero uuid;
  v_conversaciones bigint;
begin
  select id into v_cero from public.lr_agente_tenants where clave = 'lima-retail';
  if v_cero is null then
    return;
  end if;
  select count(*) into v_conversaciones
    from public.lr_suite_agenda_conversaciones where tenant_id = v_cero;
  if v_conversaciones > 0 then
    raise exception
      'La cuenta plantilla «lima-retail» tiene % conversaciones. Son mensajes que se atendieron sin saber de qué cliente eran: revísalos antes de seguir.',
      v_conversaciones;
  end if;
end $cero_vacio$;

-- ═══════════════════════════════════════════════════════════════════════════
-- 2. Las dos tablas que el motor lee y el instalador no traía
-- ═══════════════════════════════════════════════════════════════════════════

-- ── Criterios del revisor ──────────────────────────────────────────────────
-- El asistente escribe un borrador y un segundo pase lo juzga antes de enviarlo. Lo que juzga sale
-- de aquí: una fila por criterio, por cliente. Sin esta tabla el revisor no tiene contra qué
-- comparar y el motor arranca sin su mitad de seguridad.
-- Las tres columnas son las que lee `leerCriterios` en `datos.ts`, con sus nombres exactos: la
-- pregunta que llegó, la respuesta que el equipo dejó bien escrita, y qué se corrigió. El revisor
-- los usa como ejemplos, de ahí que no sean reglas sino pares.
create table if not exists public.lr_suite_agenda_criterio (
  id bigserial primary key,
  tenant_id uuid not null references public.lr_agente_tenants(id) on delete cascade,
  pregunta text not null default '',
  respuesta_pulida text not null default '',
  criterio text not null default '',
  activo boolean not null default true,
  orden integer not null default 0,
  created_at timestamptz not null default now()
);

create index if not exists lr_suite_agenda_criterio_tenant_idx
  on public.lr_suite_agenda_criterio(tenant_id, activo, orden);

-- ── Corridas del motor ─────────────────────────────────────────────────────
-- En la Suite esto va al módulo «Control de Automatización», que son cinco tablas y sus cron. Aquí
-- no se porta ese módulo: el cliente no lo tiene y nosotros solo necesitamos poder contestar «¿este
-- cliente está siendo atendido, y cuándo fue lo último?».
--
-- Lo que sí se conserva es la FIRMA de la función, para que `base.ts` se porte sin tocar su cuerpo y
-- la diferencia entre la Suite y el producto siga cabiendo en un archivo. Lo único que se le añade
-- es el cliente, que allí no hacía falta.
create table if not exists public.lr_agente_corridas (
  id bigserial primary key,
  tenant_id uuid references public.lr_agente_tenants(id) on delete cascade,
  pieza text not null,
  estado text not null check (estado in ('ok', 'error')),
  detalle jsonb not null default '{}'::jsonb,
  error text,
  desde timestamptz,
  hasta timestamptz not null default now()
);

create index if not exists lr_agente_corridas_mirar_idx
  on public.lr_agente_corridas(tenant_id, pieza, hasta desc);

-- Una corrida correcta por pieza, por cliente y por hora; los errores, todos. Es la misma regla de
-- la Suite y por el mismo motivo: cien mensajes al día no pueden tapar lo que de verdad hay que ver
-- ni hacer crecer la tabla sin freno.
create or replace function public.lr_suite_agenda_automation_anotar(
  p_pieza text,
  p_estado text,
  p_detalle jsonb default '{}'::jsonb,
  p_error text default null,
  p_desde timestamptz default null,
  p_tenant uuid default null
)
returns bigint
language plpgsql
security definer
set search_path = public
as $anotar$
declare
  v_ultima timestamptz;
  v_id bigint;
begin
  if p_pieza not like 'asistente-%' then
    raise exception 'Esta función solo anota las piezas del asistente: %', p_pieza;
  end if;

  if p_estado = 'ok' then
    select max(c.hasta) into v_ultima
      from public.lr_agente_corridas c
     where c.pieza = p_pieza
       and c.estado = 'ok'
       and c.tenant_id is not distinct from p_tenant;
    if v_ultima is not null and v_ultima > now() - interval '1 hour' then
      return null;
    end if;
  end if;

  insert into public.lr_agente_corridas (tenant_id, pieza, estado, detalle, error, desde)
  values (p_tenant, p_pieza, p_estado, coalesce(p_detalle, '{}'::jsonb), p_error, p_desde)
  returning id into v_id;

  return v_id;
end $anotar$;

revoke all on function public.lr_suite_agenda_automation_anotar(text, text, jsonb, text, timestamptz, uuid)
  from public, anon, authenticated;
grant execute on function public.lr_suite_agenda_automation_anotar(text, text, jsonb, text, timestamptz, uuid)
  to service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- 3. El historial de consumo
-- ═══════════════════════════════════════════════════════════════════════════
-- Una fila por llamada al modelo. El costo se congela al anotarlo, no al mirarlo: los precios
-- cambian, y si se calculara al leer, el gasto de marzo se recalcularía con los precios de agosto y
-- las cifras de un mes cerrado cambiarían solas.
--
-- Esta tabla es el archivo: sirve para auditar, para discutir una factura y para ver el margen real.
-- NO es lo que se lee para frenar —eso sería un escaneo que crece, y el cliente que más paga sería
-- el que más lento responde—. Para frenar está el contador del bloque 4.
create table if not exists public.lr_suite_agente_uso (
  id bigserial primary key,
  tenant_id uuid not null references public.lr_agente_tenants(id) on delete cascade,
  agente text not null,
  llamada text not null default 'chat',
  wa_id text,
  audio_bytes integer not null default 0,
  usuario text,
  modelo text not null default 'desconocido',
  esfuerzo text,
  entrada integer not null default 0,
  salida integer not null default 0,
  cache_lee integer not null default 0,
  cache_escribe integer not null default 0,
  busquedas integer not null default 0,
  codigo integer not null default 0,
  costo_usd numeric(12, 6) not null default 0,
  creado_at timestamptz not null default now()
);

create index if not exists lr_suite_agente_uso_tenant_idx
  on public.lr_suite_agente_uso(tenant_id, creado_at desc);

-- ═══════════════════════════════════════════════════════════════════════════
-- 4. El contador del periodo y la doble llave
-- ═══════════════════════════════════════════════════════════════════════════
-- El periodo es la ventana de 30 días que termina en `vigente_hasta`, no el mes del calendario.
-- Cobramos cada 30 días desde que pagan: si el contador se reiniciara el día 1, quien paga el 20
-- estrenaría cupo dos veces en diez días. Al renovarse `vigente_hasta` el periodo se mueve solo y
-- nace una fila nueva; las viejas se quedan como historia.
create table if not exists public.lr_agente_consumo (
  tenant_id uuid not null references public.lr_agente_tenants(id) on delete cascade,
  periodo_inicio timestamptz not null,
  periodo_fin timestamptz not null,
  leads integer not null default 0,
  tokens bigint not null default 0,
  costo_usd numeric(12, 6) not null default 0,
  actualizado_at timestamptz not null default now(),
  primary key (tenant_id, periodo_inicio)
);

-- Quién contó ya como lead en este periodo.
--
-- Hace falta la lista y no solo el número: la regla es que una conversación empezada se termina.
-- Para saber si este `wa_id` ya contó hay que poder preguntarlo, y preguntarlo por su índice.
create table if not exists public.lr_agente_leads_periodo (
  tenant_id uuid not null references public.lr_agente_tenants(id) on delete cascade,
  periodo_inicio timestamptz not null,
  wa_id text not null,
  primera_vez timestamptz not null default now(),
  primary key (tenant_id, periodo_inicio, wa_id)
);

-- Ninguna de las tres se abre al navegador. El cliente ve su consumo por el panel, que lo pide a
-- una función: conceder `select` aquí sería enseñarle también el costo en dólares de cada llamada,
-- porque RLS filtra filas y no columnas.
alter table public.lr_suite_agente_uso      enable row level security;
alter table public.lr_agente_consumo        enable row level security;
alter table public.lr_agente_leads_periodo  enable row level security;
alter table public.lr_agente_corridas       enable row level security;
revoke all on public.lr_suite_agente_uso      from anon, authenticated;
revoke all on public.lr_agente_consumo        from anon, authenticated;
revoke all on public.lr_agente_leads_periodo  from anon, authenticated;
revoke all on public.lr_agente_corridas       from anon, authenticated;

-- Los criterios sí: son del cliente y los va a editar desde su panel. Van por el mismo bucle de
-- políticas que las otras nueve tablas de la agenda.
alter table public.lr_suite_agenda_criterio enable row level security;
revoke all on public.lr_suite_agenda_criterio from anon, authenticated;
grant select, insert, update, delete on public.lr_suite_agenda_criterio to authenticated;
grant usage, select on sequence public.lr_suite_agenda_criterio_id_seq to authenticated;

drop policy if exists "producto criterio lee"     on public.lr_suite_agenda_criterio;
drop policy if exists "producto criterio escribe" on public.lr_suite_agenda_criterio;
drop policy if exists "producto criterio cambia"  on public.lr_suite_agenda_criterio;
drop policy if exists "producto criterio borra"   on public.lr_suite_agenda_criterio;

create policy "producto criterio lee" on public.lr_suite_agenda_criterio
  for select to authenticated using (tenant_id in (select public.lr_agente_mis_tenants()));
create policy "producto criterio escribe" on public.lr_suite_agenda_criterio
  for insert to authenticated with check (tenant_id in (select public.lr_agente_mis_tenants()));
-- Las dos mitades del update, y la segunda es la que se olvida: sin el `with check`, un cliente
-- podría coger una fila suya y cambiarle el tenant_id para dejarla en la cuenta de otro.
create policy "producto criterio cambia" on public.lr_suite_agenda_criterio
  for update to authenticated
  using (tenant_id in (select public.lr_agente_mis_tenants()))
  with check (tenant_id in (select public.lr_agente_mis_tenants()));
create policy "producto criterio borra" on public.lr_suite_agenda_criterio
  for delete to authenticated using (tenant_id in (select public.lr_agente_mis_tenants()));

-- ── La llave que autoriza ──────────────────────────────────────────────────
-- Se llama ANTES de gastar un token, y hace dos cosas en la misma vuelta: decide y reserva.
--
-- Que reserve no es un descuido de diseño, es el diseño. Si solo decidiera, entre el «sí» y el
-- apunte del lead cabría otro mensaje, y dos conversaciones nuevas a la vez podrían pasar las dos
-- por el último hueco del plan. El `for update` sobre la fila del contador serializa eso por
-- cliente, que a este volumen no cuesta nada y hace que el tope sea un tope y no una sugerencia.
--
-- Devuelve jsonb y no un booleano porque el motivo importa: «sin tokens» y «plan vencido» se le
-- cuentan distinto al cliente, y en la bitácora son dos problemas distintos.
create or replace function public.lr_agente_abrir_atencion(
  p_tenant uuid,
  p_wa_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $abrir$
declare
  v_t public.lr_agente_tenants;
  v_inicio timestamptz;
  v_fin timestamptz;
  v_leads integer;
  v_tokens bigint;
  v_ya boolean;
begin
  select * into v_t from public.lr_agente_tenants where id = p_tenant;
  if not found then
    return jsonb_build_object('ok', false, 'motivo', 'sin_cuenta');
  end if;

  if not v_t.plan_activo then
    return jsonb_build_object('ok', false, 'motivo', 'plan_inactivo');
  end if;

  -- Sin fecha de vencimiento no hay periodo que calcular, así que tampoco hay cómo contar. Un plan
  -- activo sin `vigente_hasta` es una fila incoherente, y lo seguro es no atender.
  if v_t.vigente_hasta is null or v_t.vigente_hasta <= now() then
    return jsonb_build_object('ok', false, 'motivo', 'plan_vencido',
                              'vigente_hasta', v_t.vigente_hasta);
  end if;

  v_fin := v_t.vigente_hasta;
  v_inicio := v_fin - interval '30 days';

  insert into public.lr_agente_consumo (tenant_id, periodo_inicio, periodo_fin)
  values (p_tenant, v_inicio, v_fin)
  on conflict (tenant_id, periodo_inicio) do nothing;

  select c.leads, c.tokens into v_leads, v_tokens
    from public.lr_agente_consumo c
   where c.tenant_id = p_tenant and c.periodo_inicio = v_inicio
     for update;

  -- Si por lo que sea no hay fila, los contadores se quedarían nulos, y una comparación contra nulo
  -- no es falsa: es nula, que en un `if` pasa de largo. O sea que la llave se abriría sola. Con
  -- cero se comporta como lo que es: un periodo recién empezado.
  v_leads := coalesce(v_leads, 0);
  v_tokens := coalesce(v_tokens, 0);

  -- Los tokens cortan todo, también una conversación empezada. No hay matiz posible: sin tokens no
  -- hay modelo al que preguntar.
  if v_tokens >= v_t.limite_tokens then
    return jsonb_build_object('ok', false, 'motivo', 'sin_tokens',
                              'tokens', v_tokens, 'limite', v_t.limite_tokens);
  end if;

  select exists (
    select 1 from public.lr_agente_leads_periodo l
     where l.tenant_id = p_tenant and l.periodo_inicio = v_inicio and l.wa_id = p_wa_id
  ) into v_ya;

  if v_ya then
    -- Ya contaba este periodo: se le sigue atendiendo hasta el final aunque el cupo esté lleno. Un
    -- negocio que nos paga no puede quedarse a medias de una negociación porque entró el lead 151.
    return jsonb_build_object('ok', true, 'lead_nuevo', false, 'periodo_inicio', v_inicio);
  end if;

  if v_leads >= v_t.limite_leads then
    return jsonb_build_object('ok', false, 'motivo', 'sin_leads',
                              'leads', v_leads, 'limite', v_t.limite_leads);
  end if;

  insert into public.lr_agente_leads_periodo (tenant_id, periodo_inicio, wa_id)
  values (p_tenant, v_inicio, p_wa_id)
  on conflict do nothing;

  update public.lr_agente_consumo
     set leads = leads + 1, actualizado_at = now()
   where tenant_id = p_tenant and periodo_inicio = v_inicio;

  return jsonb_build_object('ok', true, 'lead_nuevo', true, 'periodo_inicio', v_inicio);
end $abrir$;

revoke all on function public.lr_agente_abrir_atencion(uuid, text) from public, anon, authenticated;
grant execute on function public.lr_agente_abrir_atencion(uuid, text) to service_role;

-- ── Lo que se anota después ────────────────────────────────────────────────
-- Qué cuenta como «token consumido», que es una decisión de producto y no de ingeniería:
--
--   entrada + salida + cache_escribe.  La lectura de caché NO cuenta.
--
-- El motivo es que contarla sería cobrarle al cliente por nuestra optimización. El prompt del
-- sistema va cacheado y se relee en cada llamada: con veinte mil tokens de prompt, cien mensajes
-- harían dos millones de `cache_lee` que a nosotros nos cuestan céntimos —se facturan al 10 %— y
-- se comerían dos tercios del plan Emprendedor. El cliente vería su cupo evaporarse sin haber
-- hablado con nadie, y tendría razón en quejarse.
--
-- El costo en dólares sí se acumula entero, con caché incluida: ese es nuestro número, el que dice
-- si el margen de S/ 100 se está cumpliendo. Uno es la promesa que vendimos; el otro, la verdad.
create or replace function public.lr_agente_anotar_consumo(
  p_tenant uuid,
  p_tokens bigint,
  p_costo_usd numeric default 0
)
returns void
language plpgsql
security definer
set search_path = public
as $anotar_consumo$
declare
  v_inicio timestamptz;
begin
  select vigente_hasta - interval '30 days' into v_inicio
    from public.lr_agente_tenants where id = p_tenant;

  if v_inicio is null then
    return;
  end if;

  update public.lr_agente_consumo
     set tokens = tokens + greatest(coalesce(p_tokens, 0), 0),
         costo_usd = costo_usd + greatest(coalesce(p_costo_usd, 0), 0),
         actualizado_at = now()
   where tenant_id = p_tenant and periodo_inicio = v_inicio;
end $anotar_consumo$;

revoke all on function public.lr_agente_anotar_consumo(uuid, bigint, numeric) from public, anon, authenticated;
grant execute on function public.lr_agente_anotar_consumo(uuid, bigint, numeric) to service_role;

-- ── Lo que el panel puede preguntar ────────────────────────────────────────
-- El cliente ve cuánto lleva gastado del plan, y solo eso: ni el costo en dólares, ni los de otros.
create or replace function public.lr_agente_mi_consumo()
returns table (
  leads integer,
  limite_leads integer,
  tokens bigint,
  limite_tokens bigint,
  periodo_inicio timestamptz,
  periodo_fin timestamptz
)
language sql
stable
security definer
set search_path = public
as $mio$
  select
    coalesce(c.leads, 0),
    t.limite_leads,
    coalesce(c.tokens, 0),
    t.limite_tokens,
    t.vigente_hasta - interval '30 days',
    t.vigente_hasta
  from public.lr_agente_tenants t
  left join public.lr_agente_consumo c
    on c.tenant_id = t.id
   and c.periodo_inicio = t.vigente_hasta - interval '30 days'
  where t.id in (select public.lr_agente_mis_tenants())
$mio$;

revoke all on function public.lr_agente_mi_consumo() from public, anon;
grant execute on function public.lr_agente_mi_consumo() to authenticated, service_role;

-- ── Y la comprobación de que todo lo de arriba quedó como dice ─────────────
do $comprobar$
declare
  v_faltan text[] := '{}';
  v_tabla text;
  v_con_default text;
begin
  foreach v_tabla in array array[
    'lr_suite_agenda_criterio', 'lr_agente_corridas', 'lr_suite_agente_uso',
    'lr_agente_consumo', 'lr_agente_leads_periodo'
  ] loop
    if to_regclass('public.' || v_tabla) is null then
      v_faltan := v_faltan || v_tabla;
    end if;
  end loop;
  if array_length(v_faltan, 1) is not null then
    raise exception 'No se crearon estas tablas: %', array_to_string(v_faltan, ', ');
  end if;

  if to_regprocedure('public.lr_agente_abrir_atencion(uuid, text)') is null then
    raise exception 'No se creó lr_agente_abrir_atencion';
  end if;
  if to_regprocedure('public.lr_agente_anotar_consumo(uuid, bigint, numeric)') is null then
    raise exception 'No se creó lr_agente_anotar_consumo';
  end if;

  -- Lo importante del bloque 1: que no quede ni un default apuntando al cliente cero.
  select string_agg(c.table_name, ', ') into v_con_default
    from information_schema.columns c
   where c.table_schema = 'public'
     and c.column_name = 'tenant_id'
     and c.column_default is not null;
  if v_con_default is not null then
    raise exception
      'Estas tablas siguen con un default en tenant_id (%): una fila sin cliente acabaría en la cuenta plantilla en vez de fallar.',
      v_con_default;
  end if;

  -- Y que el cliente no pueda leer el contador ni el costo por su cuenta.
  if exists (
    select 1 from information_schema.role_table_grants
     where table_schema = 'public'
       and table_name in ('lr_suite_agente_uso', 'lr_agente_consumo', 'lr_agente_leads_periodo')
       and grantee in ('anon', 'authenticated')
  ) then
    raise exception 'El contador o el historial de consumo quedaron abiertos a anon/authenticated.';
  end if;
end $comprobar$;

commit;


-- ═══════════════════════════════════════════════════════════════════════════
-- Paso 10  (50-modulos.sql)
-- ═══════════════════════════════════════════════════════════════════════════
-- Los módulos del agente: reglas «Siempre / Nunca» por módulo y un interruptor por módulo.
--
-- ⚠️ ESTE ARCHIVO NO SE APLICA AL PROYECTO DE LA AGENCIA. ⚠️ Ver la cabecera de 00-portero.sql.
--
-- Qué trae
--   1. `lr_agente_modulos_reglas`: las reglas que el dueño escribe para UN módulo del agente
--      (`catalogo`, `cobro`, `pedido`, `humano`), una fila por regla.
--   2. `lr_suite_agenda_config.modulos_activos`: qué módulos tiene encendidos cada cuenta.
--
-- Por qué el interruptor va en `lr_suite_agenda_config` y no en `lr_agente_tenants`
--   `lr_agente_tenants` es de solo lectura para el cliente (30-planes.sql), a propósito: si no, se
--   pondría `plan_activo = true` desde el navegador. Un interruptor que el dueño tiene que poder
--   mover desde «Mejora tu Agente» no puede vivir ahí. `lr_suite_agenda_config` ya es una fila por
--   cuenta, el cliente ya la escribe con sus cuatro políticas «producto …», y el bloque de
--   estándares del agente se lee de la misma cuenta.
--
-- Qué NO cambia
--   Las reglas duras del agente (no inventar precios, no confirmar pagos, no prometer «gratis») no
--   salen de aquí ni dependen de estas reglas: se aplican después, a cada borrador, sea cual sea el
--   módulo que se cargó. Una regla del dueño que las contradiga no las desactiva.
--
-- Es idempotente: sirve para el instalador y también para correrlo solo en un proyecto que ya tiene
-- el esquema. Se ejecuta DESPUÉS de 00-portero.sql y 40-motor.sql.
begin;

do $modulos$
declare
  v_politica text;
begin
  if to_regprocedure('public.lr_agente_mis_tenants()') is null then
    raise exception 'Falta public.lr_agente_mis_tenants(). Ejecuta antes producto/BBDD/00-portero.sql';
  end if;
  if to_regclass('public.lr_suite_agenda_config') is null then
    raise exception 'Falta public.lr_suite_agenda_config. Ejecuta antes los pasos 2 y 3 de INSTALAR.md';
  end if;

  -- ── 1. Las reglas por módulo ───────────────────────────────────────────────
  -- Sin default en tenant_id, igual que el resto del producto (40-motor.sql lo quitó de todas): una
  -- fila a la que se le olvide el cliente tiene que fallar, no acabar en la cuenta de otro.
  execute $t$
    create table if not exists public.lr_agente_modulos_reglas (
      id        uuid primary key default gen_random_uuid(),
      tenant_id uuid not null references public.lr_agente_tenants(id) on delete cascade,
      modulo    text not null check (modulo in ('catalogo', 'cobro', 'pedido', 'humano')),
      tipo      text not null check (tipo in ('siempre', 'nunca')),
      texto     text not null check (char_length(btrim(texto)) between 3 and 300),
      orden     integer not null default 0,
      creado_at timestamptz not null default now()
    )
  $t$;
  execute 'create index if not exists lr_agente_modulos_reglas_tenant_idx
             on public.lr_agente_modulos_reglas (tenant_id, modulo, tipo, orden)';

  -- El tope: 10 reglas por módulo y por cuenta, entre «siempre» y «nunca». Un `check` no puede
  -- contar filas, y el prompt no debe crecer sin control, así que lo hace un trigger. Va en la base y
  -- no solo en el panel: el panel es la comodidad, la base es la garantía (una llamada directa a la
  -- API se salta el panel).
  execute $f$
    create or replace function public.lr_agente_modulos_reglas_tope()
    returns trigger
    language plpgsql
    set search_path = ''
    as $fn$
    begin
      -- Dos altas simultáneas leerían las dos «nueve» y pasarían las dos: se serializan por
      -- cuenta y módulo.
      perform pg_advisory_xact_lock(hashtextextended(new.tenant_id::text || '/' || new.modulo, 0));
      if (select count(*) from public.lr_agente_modulos_reglas r
           where r.tenant_id = new.tenant_id and r.modulo = new.modulo
             and r.id is distinct from new.id) >= 10 then
        raise exception 'El módulo % ya tiene 10 reglas, que es el máximo. Borra una antes de añadir otra.', new.modulo
          using errcode = 'check_violation';
      end if;
      return new;
    end
    $fn$
  $f$;
  execute 'drop trigger if exists lr_agente_modulos_reglas_tope on public.lr_agente_modulos_reglas';
  -- En el update solo cuenta si la regla cambia de cuenta o de módulo; editar el texto no suma.
  execute 'create trigger lr_agente_modulos_reglas_tope
             before insert or update of tenant_id, modulo on public.lr_agente_modulos_reglas
             for each row execute function public.lr_agente_modulos_reglas_tope()';

  -- Las cuatro políticas del producto, con la misma forma que 10-politicas.sql.
  execute 'alter table public.lr_agente_modulos_reglas enable row level security';
  execute 'revoke all on public.lr_agente_modulos_reglas from anon';
  execute 'grant select, insert, update, delete on public.lr_agente_modulos_reglas to authenticated';
  foreach v_politica in array array['producto lee', 'producto inserta', 'producto actualiza', 'producto borra'] loop
    execute format('drop policy if exists %I on public.lr_agente_modulos_reglas', v_politica);
  end loop;
  execute 'create policy "producto lee" on public.lr_agente_modulos_reglas for select to authenticated
             using (tenant_id in (select public.lr_agente_mis_tenants()))';
  -- Insert y update comprueban el tenant_id nuevo: sin eso se podrían escribir reglas en el agente
  -- de otro cliente, o mover una propia a casa ajena.
  execute 'create policy "producto inserta" on public.lr_agente_modulos_reglas for insert to authenticated
             with check (tenant_id in (select public.lr_agente_mis_tenants()))';
  execute 'create policy "producto actualiza" on public.lr_agente_modulos_reglas for update to authenticated
             using (tenant_id in (select public.lr_agente_mis_tenants()))
             with check (tenant_id in (select public.lr_agente_mis_tenants()))';
  execute 'create policy "producto borra" on public.lr_agente_modulos_reglas for delete to authenticated
             using (tenant_id in (select public.lr_agente_mis_tenants()))';

  -- ── 2. El interruptor por módulo ───────────────────────────────────────────
  -- Por defecto los cuatro encendidos, así que ninguna cuenta existente cambia de comportamiento.
  -- El `check` evita que un valor mal escrito apague un módulo sin que nadie lo vea: una clave que
  -- no existe se rechaza en lugar de quedarse como un «activo» que no hace nada.
  execute $c$
    alter table public.lr_suite_agenda_config
      add column if not exists modulos_activos text[] not null
        default array['catalogo', 'cobro', 'pedido', 'humano']
  $c$;
  execute 'alter table public.lr_suite_agenda_config
             drop constraint if exists lr_suite_agenda_config_modulos_activos_check';
  execute $c$
    alter table public.lr_suite_agenda_config
      add constraint lr_suite_agenda_config_modulos_activos_check
      check (modulos_activos <@ array['catalogo', 'cobro', 'pedido', 'humano'])
  $c$;
end $modulos$;

commit;


-- ═══════════════════════════════════════════════════════════════════════════
-- Paso 11  (60-temas.sql)
-- ═══════════════════════════════════════════════════════════════════════════
-- Los temas propios del agente: reglas «Siempre / Nunca» que se activan solo cuando el cliente
-- escribe ciertas palabras (hasta 5 temas por cuenta).
--
-- ⚠️ ESTE ARCHIVO NO SE APLICA AL PROYECTO DE LA AGENCIA. ⚠️ Ver la cabecera de 00-portero.sql.
--
-- Qué trae
--   `lr_agente_temas`: un tema por fila. El dueño le pone un nombre (3 a 40 letras), de 1 a 10
--   palabras que lo activan (3 a 30 letras cada una) y de 1 a 10 reglas entre «Siempre» y «Nunca»
--   (3 a 300 letras cada una). Un trigger pone el tope de 5 temas por cuenta y las longitudes de
--   cada palabra y de cada regla, que un CHECK no puede mirar dentro de un arreglo: así los límites
--   valen también para quien escriba sin pasar por el panel.
--
-- Qué NO cambia
--   Las reglas duras del agente (no inventar precios, no confirmar pagos, no prometer «gratis») no
--   dependen de los temas: se aplican después, a cada borrador, sea cual sea el tema que se activó.
--
-- Es idempotente: sirve para el instalador y también para correrlo solo en un proyecto que ya tiene
-- el esquema. Se ejecuta DESPUÉS de 00-portero.sql (el portero) y de 40-motor.sql.
begin;
do $temas$
declare
  v_politica text;
begin
  if to_regprocedure('public.lr_agente_mis_tenants()') is null then
    raise exception 'Falta public.lr_agente_mis_tenants(). Ejecuta antes producto/BBDD/00-portero.sql';
  end if;
  execute $t$
    create table if not exists public.lr_agente_temas (
      id        uuid primary key default gen_random_uuid(),
      tenant_id uuid not null references public.lr_agente_tenants(id) on delete cascade,
      nombre    text not null check (char_length(btrim(nombre)) between 3 and 40),
      palabras  text[] not null check (cardinality(palabras) between 1 and 10),
      siempre   text[] not null default '{}',
      nunca     text[] not null default '{}',
      orden     integer not null default 0,
      creado_at timestamptz not null default now(),
      check (cardinality(siempre) + cardinality(nunca) between 1 and 10)
    )
  $t$;
  execute 'create index if not exists lr_agente_temas_tenant_idx on public.lr_agente_temas (tenant_id, orden)';
  execute $f$
    create or replace function public.lr_agente_temas_valida()
    returns trigger
    language plpgsql
    set search_path = ''
    as $fn$
    declare
      x text;
    begin
      foreach x in array new.palabras loop
        if x is null or char_length(btrim(x)) not between 3 and 30 then
          raise exception 'Cada palabra que activa un tema debe tener entre 3 y 30 letras.'
            using errcode = 'check_violation';
        end if;
      end loop;
      foreach x in array new.siempre || new.nunca loop
        if x is null or char_length(btrim(x)) not between 3 and 300 then
          raise exception 'Cada regla debe tener entre 3 y 300 letras.'
            using errcode = 'check_violation';
        end if;
      end loop;
      perform pg_advisory_xact_lock(hashtextextended(new.tenant_id::text || '/temas', 0));
      if (select count(*) from public.lr_agente_temas t
           where t.tenant_id = new.tenant_id and t.id is distinct from new.id) >= 5 then
        raise exception 'Ya tienes 5 temas, que es el máximo. Borra uno antes de añadir otro.'
          using errcode = 'check_violation';
      end if;
      return new;
    end
    $fn$
  $f$;
  execute 'drop trigger if exists lr_agente_temas_valida on public.lr_agente_temas';
  execute 'create trigger lr_agente_temas_valida
             before insert or update on public.lr_agente_temas
             for each row execute function public.lr_agente_temas_valida()';
  execute 'alter table public.lr_agente_temas enable row level security';
  execute 'revoke all on public.lr_agente_temas from anon';
  execute 'grant select, insert, update, delete on public.lr_agente_temas to authenticated';
  foreach v_politica in array array['producto lee', 'producto inserta', 'producto actualiza', 'producto borra'] loop
    execute format('drop policy if exists %I on public.lr_agente_temas', v_politica);
  end loop;
  execute 'create policy "producto lee" on public.lr_agente_temas for select to authenticated
             using (tenant_id in (select public.lr_agente_mis_tenants()))';
  execute 'create policy "producto inserta" on public.lr_agente_temas for insert to authenticated
             with check (tenant_id in (select public.lr_agente_mis_tenants()))';
  execute 'create policy "producto actualiza" on public.lr_agente_temas for update to authenticated
             using (tenant_id in (select public.lr_agente_mis_tenants()))
             with check (tenant_id in (select public.lr_agente_mis_tenants()))';
  execute 'create policy "producto borra" on public.lr_agente_temas for delete to authenticated
             using (tenant_id in (select public.lr_agente_mis_tenants()))';
end $temas$;
commit;


-- ═══════════════════════════════════════════════════════════════════════════
-- Paso 12  (supabase/sql/350-pedir-nombre.sql)
-- ═══════════════════════════════════════════════════════════════════════════
-- 350 · Pedir el nombre del cliente al empezar — se puede repetir sin problema.
-- Agrega dos columnas a lr_suite_agenda_config:
--   · pedir_nombre: con true, la primera respuesta de una conversación nueva es solo la pregunta del nombre.
--     Apagado por defecto: nada cambia para ningún negocio hasta que lo enciendan.
--   · pregunta_nombre: cómo lo pregunta el negocio (opcional, hasta 200 caracteres). Vacío = frase genérica.
-- Correr en el proyecto del Agente (dnoifkzzmclwlrgthojn), no en lr-suite-pendientes.

begin;

alter table public.lr_suite_agenda_config
  add column if not exists pedir_nombre boolean not null default false;
alter table public.lr_suite_agenda_config
  add column if not exists pregunta_nombre text;
alter table public.lr_suite_agenda_config
  drop constraint if exists lr_suite_agenda_config_pregunta_nombre_check;
alter table public.lr_suite_agenda_config
  add constraint lr_suite_agenda_config_pregunta_nombre_check
  check (pregunta_nombre is null or length(pregunta_nombre) <= 200);

commit;


-- ═══════════════════════════════════════════════════════════════════════════
-- Paso 13  (99-comprobar.sql)
-- ═══════════════════════════════════════════════════════════════════════════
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
