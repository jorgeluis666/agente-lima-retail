-- 100-suscripciones.sql — las suscripciones se crean por la API, y esto es lo que las ancla.
--
-- ── Por qué hace falta una tabla ───────────────────────────────────────────────
--
-- Hasta ahora el plan que alguien había comprado salía del `preapproval_plan_id` que devolvía
-- Mercado Pago. Eso solo existe en las suscripciones «con plan asociado», y esas, por la API,
-- exigen el token de la tarjeta —o sea, recoger tarjetas en nuestra propia página—. Así que las
-- creamos sin plan asociado: pedimos la suscripción, Mercado Pago nos da un enlace, y el cliente
-- pone su tarjeta en Mercado Pago. Lo que se pierde por el camino es justo el campo que nos decía
-- qué plan era.
--
-- La sustitución no es `external_reference`. Es esta tabla: una fila que escribimos NOSOTROS antes
-- de devolverle el enlace al cliente, con el plan que pidió y el precio que le vamos a cobrar.
-- Cuando llegue la notificación del cobro, el plan sale de aquí, no de un campo ajeno.
--
-- `external_reference` va de todas formas —y vale el `tenant_id`—, pero como segunda cuerda: si la
-- fila no llegó a escribirse, al menos sabremos de quién era el dinero. No sirve para saber qué
-- plan compró, y a propósito no se deduce del importe: subir precios o hacer un descuento dejaría
-- de reconocer el plan sin un solo error, que es la misma trampa que `_compartido/planes.js` ya
-- evita.
--
-- Se aplica pegándolo entero en el editor SQL de Supabase. Es idempotente: pasarlo dos veces no
-- hace nada la segunda. Si algo no queda como debe, el bloque final lo dice y el `begin/commit`
-- deshace todo.

begin;


-- ── 1. La tabla ────────────────────────────────────────────────────────────────
--
-- La clave primaria es el identificador de Mercado Pago, que es lo que trae la notificación y lo
-- que permite emparejar sin ambigüedad. Lo sabemos en la misma llamada que crea la suscripción, así
-- que no hace falta una fila a medias esperando un id.
--
-- `external_reference` NO es único: un cliente que cambie de plan tendrá dos suscripciones con el
-- mismo `tenant_id` dentro. Lo que es único es la suscripción.
create table if not exists public.lr_agente_suscripciones (
  mp_preapproval_id  text primary key,
  tenant_id          uuid not null references public.lr_agente_tenants(id) on delete cascade,
  plan               text not null,
  precio             numeric(10,2) not null,
  moneda             text not null default 'PEN',
  entorno            text not null default 'produccion',
  estado             text not null default 'pendiente',
  external_reference text not null,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

-- El entorno decide con qué token de Mercado Pago se pregunta por esta suscripción. Un valor
-- inventado ahí dejaría una suscripción imposible de consultar, así que la base no lo acepta.
do $entorno$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'lr_agente_suscripciones_entorno'
       and conrelid = 'public.lr_agente_suscripciones'::regclass) then
    alter table public.lr_agente_suscripciones
      add constraint lr_agente_suscripciones_entorno
      check (entorno in ('produccion', 'prueba'));
  end if;
end $entorno$;

create index if not exists lr_agente_suscripciones_tenant_idx
  on public.lr_agente_suscripciones (tenant_id);

-- Para la segunda cuerda: recuperar la cuenta desde el `external_reference` de un pago que llegó
-- sin fila. Sin índice, eso es un recorrido de tabla en el camino de un cobro.
create index if not exists lr_agente_suscripciones_referencia_idx
  on public.lr_agente_suscripciones (external_reference);

comment on table public.lr_agente_suscripciones is
  'Lo que pidió cada cliente antes de ir a pagar. El webhook saca de aquí el plan de un cobro.';


-- ── 2. Quién puede verla: nadie desde el navegador ─────────────────────────────
--
-- El panel no la lee nunca. El estado del plan se ve en `lr_agente_tenants`, igual que antes, y
-- eso no cambia. Una tabla que nadie necesita abrir no se abre: la clave anónima es pública por
-- diseño y aquí dentro está el rastro de lo que paga cada cliente.
alter table public.lr_agente_suscripciones enable row level security;
revoke all on table public.lr_agente_suscripciones from anon, authenticated;
grant all privileges on table public.lr_agente_suscripciones to service_role;


-- ── 3. `updated_at`, sin acordarse ─────────────────────────────────────────────
--
-- Lo pone la base. Si dependiera de que cada `update` del código lo incluya, el día que falte no
-- fallaría nada: solo mentiría la fecha, que es peor.
create or replace function public.lr_agente_suscripciones_tocar()
returns trigger
language plpgsql
as $tocar$
begin
  new.updated_at = now();
  return new;
end $tocar$;

revoke all on function public.lr_agente_suscripciones_tocar() from public, anon, authenticated;

drop trigger if exists lr_agente_suscripciones_tocar_t on public.lr_agente_suscripciones;
create trigger lr_agente_suscripciones_tocar_t
  before update on public.lr_agente_suscripciones
  for each row execute function public.lr_agente_suscripciones_tocar();


-- ── 4. El modo prueba, que es de la casa ───────────────────────────────────────
--
-- Marca una cuenta para que `crear-suscripcion` use el token de prueba de Mercado Pago en vez del
-- de producción. Solo se pone a mano por SQL: es la diferencia entre probar cobros y regalarlos.
alter table public.lr_agente_tenants
  add column if not exists mp_prueba boolean not null default false;

comment on column public.lr_agente_tenants.mp_prueba is
  'true = las suscripciones de esta cuenta se crean en el Mercado Pago de prueba. Solo por SQL.';


-- ── 5. Las columnas del cobro no se escriben desde un navegador ────────────────
--
-- Hoy `authenticated` solo tiene una política de SELECT sobre `lr_agente_tenants`, así que esto no
-- arregla nada que esté roto. Está porque RLS filtra FILAS, no COLUMNAS: el día que alguien añada
-- una política de UPDATE para que el cliente se cambie el nombre del negocio, con ella llegaría
-- gratis la posibilidad de escribirse `plan_activo = true`. Y eso no se descubre con una prueba:
-- se descubre cuando nadie paga.
--
-- Se bloquean `anon` y `authenticated` por su nombre, en vez de «todo lo que no sea service_role»,
-- porque por aquí también escriben `postgres` y el editor SQL —o sea, nosotros arreglando algo a
-- mano— y no quiero que esta guarda se interponga en eso. Esos dos son los roles que llegan desde
-- un navegador con la clave pública; no hay un tercero.
create or replace function public.lr_agente_cobro_solo_del_servidor()
returns trigger
language plpgsql
as $cobro$
begin
  if current_user in ('anon', 'authenticated') then
    if new.plan              is distinct from old.plan
    or new.plan_activo       is distinct from old.plan_activo
    or new.limite_leads      is distinct from old.limite_leads
    or new.limite_tokens     is distinct from old.limite_tokens
    or new.vigente_hasta     is distinct from old.vigente_hasta
    or new.mp_preapproval_id is distinct from old.mp_preapproval_id
    or new.mp_prueba         is distinct from old.mp_prueba
    then
      raise exception
        'Las columnas del cobro las escribe el servidor, no el navegador (rol %).', current_user
        using errcode = '42501';
    end if;
  end if;
  return new;
end $cobro$;

revoke all on function public.lr_agente_cobro_solo_del_servidor() from public, anon, authenticated;

drop trigger if exists lr_agente_cobro_solo_del_servidor_t on public.lr_agente_tenants;
create trigger lr_agente_cobro_solo_del_servidor_t
  before update on public.lr_agente_tenants
  for each row execute function public.lr_agente_cobro_solo_del_servidor();


-- ── 6. Que se note si algo de esto no quedó ────────────────────────────────────
--
-- Lo mismo que en los cinco anteriores: una migración que falla a medias y no lo dice es peor que
-- una que no se aplica. Aquí no se puede comprobar que el disparador REALMENTE rechace la
-- escritura —haría falta hacerse pasar por `authenticated`, y entonces RLS no dejaría tocar
-- ninguna fila y el disparador no llegaría a correr—, así que se comprueba que existe y que
-- vigila las siete columnas, una por una.
do $comprobar$
declare
  v_abiertos int;
  v_cuerpo   text;
  v_col      text;
  v_faltan   text := '';
begin
  if not exists (
    select 1 from pg_tables
     where schemaname = 'public' and tablename = 'lr_agente_suscripciones') then
    raise exception 'No se creó public.lr_agente_suscripciones.';
  end if;

  if not exists (
    select 1 from pg_tables
     where schemaname = 'public' and tablename = 'lr_agente_suscripciones' and rowsecurity) then
    raise exception 'lr_agente_suscripciones se quedó sin RLS.';
  end if;

  select count(*) into v_abiertos
    from information_schema.role_table_grants
   where table_schema = 'public'
     and table_name = 'lr_agente_suscripciones'
     and grantee in ('anon', 'authenticated');
  if v_abiertos > 0 then
    raise exception
      'lr_agente_suscripciones está al alcance de la clave pública: % permisos.', v_abiertos;
  end if;

  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'lr_agente_tenants'
       and column_name = 'mp_prueba') then
    raise exception 'Falta la columna mp_prueba en lr_agente_tenants.';
  end if;

  if not exists (
    select 1 from pg_trigger
     where tgname = 'lr_agente_cobro_solo_del_servidor_t'
       and tgrelid = 'public.lr_agente_tenants'::regclass) then
    raise exception 'Falta el disparador que protege las columnas del cobro.';
  end if;

  if not exists (
    select 1 from pg_trigger
     where tgname = 'lr_agente_suscripciones_tocar_t'
       and tgrelid = 'public.lr_agente_suscripciones'::regclass) then
    raise exception 'Falta el disparador que mantiene updated_at.';
  end if;

  select pg_get_functiondef(p.oid) into v_cuerpo
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'lr_agente_cobro_solo_del_servidor';

  foreach v_col in array array[
    'plan', 'plan_activo', 'limite_leads', 'limite_tokens',
    'vigente_hasta', 'mp_preapproval_id', 'mp_prueba'
  ] loop
    if position('new.' || v_col in v_cuerpo) = 0 then
      v_faltan := v_faltan || v_col || ' ';
    end if;
  end loop;
  if v_faltan <> '' then
    raise exception 'El disparador del cobro no vigila estas columnas: %', v_faltan;
  end if;

  raise notice 'Suscripciones por API: tabla, modo prueba y disparadores en su sitio.';
end $comprobar$;

commit;


-- ── Cómo marcar una cuenta para probar cobros ─────────────────────────────────
--
--   update public.lr_agente_tenants set mp_prueba = true where clave = 'LA_CUENTA_DE_PRUEBA';
--
-- Y para ver qué pidió cada quien antes de pagar:
--
--   select s.created_at, t.clave, s.plan, s.precio, s.entorno, s.estado, s.mp_preapproval_id
--     from public.lr_agente_suscripciones s
--     join public.lr_agente_tenants t on t.id = s.tenant_id
--    order by s.created_at desc;
