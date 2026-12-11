-- ════════════════════════════════════════════════════════════════════════════
-- Paso 10 · Lo que el panel del cliente necesita en la base
--
-- DÓNDE VA ESTE ARCHIVO: el instalador del producto vive en el otro repositorio, en
-- `producto/BBDD/`, y es ahí donde esto tiene que acabar, como Paso 10, antes de `99-comprobar`.
-- Está aquí porque la sesión que lo escribió no podía escribir en aquella carpeta. Mientras no se
-- mueva, una instalación nueva se queda sin estas columnas y el agente de cada cliente se presenta
-- como Lima Retail: no es opcional, es el paso que falta.
--
-- QUÉ ARREGLA, que son dos cosas y la primera es un agujero del producto:
--
--   1. El motor lee de `lr_suite_agenda_config` doce columnas que en el producto NO EXISTEN.
--      No falla: `leerConfig` escribe `fila.negocio_nombre || ""` y cae a un valor por omisión. El
--      problema es cuál. Las cuatro que dicen quién es el negocio —nombre, servicios, asesor, cómo
--      se llama la cita— vacías dejan las frases que lleva el código, y esas frases son las de Lima
--      Retail. O sea que hoy el agente de cualquier cliente se presentaría como Lima Retail, sin un
--      solo error en la bitácora y sin forma de arreglarlo desde el panel.
--      Esas columnas vinieron de migraciones de la Suite que el instalador del producto nunca
--      recogió. Aquí se añaden todas, con los mismos valores por omisión que ya usa el motor, para
--      que lo que el código supone y lo que la base guarda digan lo mismo.
--
--   2. Una cuenta nueva no tiene fila de configuración: no la crea ni el alta ni la activación del
--      plan. El motor lo aguanta —`maybeSingle()` y valores por omisión—, pero `bot_activo` cae a
--      `true`, así que el interruptor de apagado del panel no apagaría nada hasta que el cliente
--      guarde algo. Se siembra con un disparador al crear el cliente, que es el único momento en
--      que se sabe con certeza que hace falta.
--
-- Se aplica entero. Si algo falla, el `begin … commit` deja la base como estaba.
-- ════════════════════════════════════════════════════════════════════════════

begin;

-- ── 1. Las columnas que el motor lee y la base no tenía ────────────────────
-- Todas con `not null default`, y el default es exactamente el que `leerConfig` usa cuando la
-- columna falta. Así añadirlas no cambia el comportamiento de ningún cliente que ya exista: lo que
-- cambia es que ahora se pueden editar.

alter table public.lr_suite_agenda_config
  -- Quién dice ser el agente. Las cuatro que importan.
  add column if not exists negocio_nombre     text    not null default '',
  add column if not exists negocio_servicios  text    not null default '',
  add column if not exists asesor_nombre      text    not null default '',
  add column if not exists cita_nombre        text    not null default '',
  -- Por qué la cita le sirve a quien escribe. Sin esto, «eso lo vemos en la cita» suena a negativa.
  add column if not exists motivo_reunion     text    not null default '',
  -- Lista blanca de pruebas y tope de respuestas por conversación. No se exponen en el panel: una
  -- lista blanca mal entendida deja al agente mudo para todo el mundo sin un solo error visible.
  add column if not exists numeros_permitidos jsonb   not null default '[]'::jsonb,
  add column if not exists tope_respuestas    integer not null default 0,
  -- Respuesta gancho: contesta corto y propone la llamada.
  add column if not exists modo_gancho        boolean not null default false,
  add column if not exists largo_gancho       integer not null default 320,
  -- El recordatorio antes de que caduque la ventana de 24 horas de WhatsApp.
  add column if not exists seguimiento_activo boolean not null default false,
  add column if not exists seguimiento_horas  integer not null default 4,
  add column if not exists seguimiento_max    integer not null default 1;

alter table public.lr_suite_agenda_estandares
  -- Las tres que el motor lee de los estándares y tampoco estaban.
  add column if not exists saludo           text not null default '',
  add column if not exists mensaje_traspaso text not null default '',
  add column if not exists ejemplos         text not null default '';

comment on column public.lr_suite_agenda_config.negocio_nombre is
  'Cómo se presenta el agente. Vacío deja la frase del código, que es la de Lima Retail: en el producto eso es un fallo, no un valor por omisión.';

comment on column public.lr_suite_agenda_config.numeros_permitidos is
  'Lista blanca para pruebas. NO se expone en el panel del cliente: con un número mal escrito el agente deja de contestar a todo el mundo y no hay ningún error que lo diga.';


-- ── 2. Una cuenta nueva nace con su configuración ──────────────────────────
-- La plantilla es la fila de `lima-retail`, sin lo que es suyo y de nadie más: el calendario de
-- Google y las frases que dicen quién es el negocio. Copiar el calendario metería las citas de un
-- cliente en el Google de otro, que es justo lo que el motor evita al no tener respaldo de entorno;
-- copiar el nombre dejaría a un cliente presentándose como Lima Retail, que es el fallo que este
-- archivo viene a cerrar.
--
-- Lo que sí se copia son los horarios, las duraciones y los topes: son un punto de partida sensato
-- y es mejor que un formulario en blanco.
create or replace function public.lr_agente_sembrar_config()
returns trigger
language plpgsql
security definer
set search_path = public
as $sembrar$
begin
  insert into public.lr_suite_agenda_config (
    app_id, tenant_id,
    zona_horaria, horario, tipos,
    duracion_default_min, granularidad_min, anticipacion_min, tope_dia, feriados,
    bot_activo, calendar_id)
  select
    new.clave, new.id,
    p.zona_horaria, p.horario, p.tipos,
    p.duracion_default_min, p.granularidad_min, p.anticipacion_min, p.tope_dia, p.feriados,
    -- Apagado al nacer. Encenderlo es del cliente, cuando haya escrito quién es: un agente que
    -- empieza a contestar solo, con las frases de fábrica y sin que nadie lo haya encendido, gasta
    -- tokens del plan del cliente diciendo cosas que no quería decir.
    false, null
  from public.lr_suite_agenda_config p
  where p.app_id = 'lr-suite-agenda'
  on conflict (app_id) do nothing;

  insert into public.lr_suite_agenda_estandares (
    app_id, tenant_id, tono, idioma, largo_max, siempre, nunca, limites, derivar_si,
    requisitos_cita, respuesta_segura)
  select
    new.clave, new.id, p.tono, p.idioma, p.largo_max, p.siempre, p.nunca, p.limites, p.derivar_si,
    p.requisitos_cita, p.respuesta_segura
  from public.lr_suite_agenda_estandares p
  where p.app_id = 'lr-suite-agenda'
  on conflict (app_id) do nothing;

  return new;
end $sembrar$;

revoke all on function public.lr_agente_sembrar_config() from public, anon, authenticated;

drop trigger if exists lr_agente_sembrar_config_t on public.lr_agente_tenants;
create trigger lr_agente_sembrar_config_t
  after insert on public.lr_agente_tenants
  for each row execute function public.lr_agente_sembrar_config();


-- ── 3. Y las cuentas que ya existen ────────────────────────────────────────
-- El disparador solo corre de aquí en adelante. Las que ya estén creadas se siembran ahora, con el
-- mismo criterio. `lima-retail` es la plantilla y ya tiene las suyas, así que queda fuera sola.
do $alcanzar$
declare
  v_t record;
begin
  for v_t in
    select t.id, t.clave
      from public.lr_agente_tenants t
     where not exists (select 1 from public.lr_suite_agenda_config c where c.tenant_id = t.id)
  loop
    insert into public.lr_suite_agenda_config (
      app_id, tenant_id, zona_horaria, horario, tipos,
      duracion_default_min, granularidad_min, anticipacion_min, tope_dia, feriados,
      bot_activo, calendar_id)
    select v_t.clave, v_t.id, p.zona_horaria, p.horario, p.tipos,
           p.duracion_default_min, p.granularidad_min, p.anticipacion_min, p.tope_dia, p.feriados,
           false, null
      from public.lr_suite_agenda_config p
     where p.app_id = 'lr-suite-agenda'
    on conflict (app_id) do nothing;
  end loop;

  for v_t in
    select t.id, t.clave
      from public.lr_agente_tenants t
     where not exists (select 1 from public.lr_suite_agenda_estandares e where e.tenant_id = t.id)
  loop
    insert into public.lr_suite_agenda_estandares (
      app_id, tenant_id, tono, idioma, largo_max, siempre, nunca, limites, derivar_si,
      requisitos_cita, respuesta_segura)
    select v_t.clave, v_t.id, p.tono, p.idioma, p.largo_max, p.siempre, p.nunca, p.limites,
           p.derivar_si, p.requisitos_cita, p.respuesta_segura
      from public.lr_suite_agenda_estandares p
     where p.app_id = 'lr-suite-agenda'
    on conflict (app_id) do nothing;
  end loop;
end $alcanzar$;


-- ── 4. Que se note si algo de esto no quedó ────────────────────────────────
do $comprobar$
declare
  v_faltan text;
  v_sin_config int;
begin
  select string_agg(c.columna, ', ') into v_faltan
    from (values
      ('negocio_nombre'), ('negocio_servicios'), ('asesor_nombre'), ('cita_nombre'),
      ('motivo_reunion'), ('numeros_permitidos'), ('tope_respuestas'), ('modo_gancho'),
      ('largo_gancho'), ('seguimiento_activo'), ('seguimiento_horas'), ('seguimiento_max')
    ) as c(columna)
   where not exists (
     select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'lr_suite_agenda_config'
        and column_name = c.columna);
  if v_faltan is not null then
    raise exception 'A lr_suite_agenda_config le faltan columnas que el motor lee: %', v_faltan;
  end if;

  select string_agg(c.columna, ', ') into v_faltan
    from (values ('saludo'), ('mensaje_traspaso'), ('ejemplos')) as c(columna)
   where not exists (
     select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'lr_suite_agenda_estandares'
        and column_name = c.columna);
  if v_faltan is not null then
    raise exception 'A lr_suite_agenda_estandares le faltan columnas que el motor lee: %', v_faltan;
  end if;

  select count(*) into v_sin_config
    from public.lr_agente_tenants t
   where not exists (select 1 from public.lr_suite_agenda_config c where c.tenant_id = t.id);
  if v_sin_config > 0 then
    raise exception 'Quedan % cuentas sin fila de configuración: el panel no podría apagar su agente.', v_sin_config;
  end if;

  if not exists (
    select 1 from pg_trigger
     where tgname = 'lr_agente_sembrar_config_t'
       and tgrelid = 'public.lr_agente_tenants'::regclass) then
    raise exception 'Falta el disparador que siembra la configuración de una cuenta nueva.';
  end if;

  raise notice 'Paso 10 listo: el motor y la base dicen lo mismo, y una cuenta nueva nace con su configuración y el agente apagado.';
end $comprobar$;

commit;
