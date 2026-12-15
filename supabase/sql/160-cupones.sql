-- 160 · Cupones de cortesía: activar una cuenta sin pasar por Mercado Pago.
--
-- Para pilotos y clientes de prueba reales. Un cupón dice qué plan da, por cuántos días y, si hace
-- falta controlar el costo, con qué topes de Tokens LR y conversaciones. Canjearlo deja la cuenta
-- activa y con el paso «Conectar con Meta» disponible al instante.
--
-- ── Lo que se decidió a propósito ───────────────────────────────────────────
--
--   · `mp_preapproval_id` NO se toca. `crear-suscripcion` rechaza (409) a quien tiene plan activo y
--     ese campo lleno, y el índice único impediría que dos cuentas compartieran un mismo marcador.
--     Quién entró por cupón se sabe por `lr_agente_cupones_canjes`.
--   · No se apila sobre un plan vigente (pagado o a mano). Una prueba sí se puede reemplazar.
--   · La tarifa pactada de la cuenta queda en 0: el tablero de ingresos no debe contarla como si
--     pagara el precio de lista.
--   · Los topes por defecto de cada plan NO se repiten aquí: los pasa quien llama, desde
--     `_compartido/planes.js`, que sigue siendo la única fuente.
--
-- Idempotente: se puede aplicar más de una vez.

begin;

-- ── 1. Tablas ───────────────────────────────────────────────────────────────

create table if not exists public.lr_agente_cupones (
  id               uuid primary key default gen_random_uuid(),
  codigo           text not null unique,
  descripcion      text,
  plan             text not null check (plan in ('emprendedor', 'negocio', 'escala')),
  dias_vigencia    integer not null default 30 check (dias_vigencia between 1 and 365),
  tokens_asignados bigint  check (tokens_asignados is null or tokens_asignados > 0),
  leads_asignados  integer check (leads_asignados is null or leads_asignados > 0),
  max_usos         integer not null default 1 check (max_usos between 1 and 1000),
  usos_actuales    integer not null default 0,
  activo           boolean not null default true,
  expira_at        timestamptz,
  creado_por       text,
  created_at       timestamptz not null default now(),
  constraint lr_agente_cupones_codigo_ok
    check (codigo = upper(btrim(codigo)) and codigo ~ '^[A-Z0-9][A-Z0-9_-]{2,39}$')
);

create table if not exists public.lr_agente_cupones_canjes (
  id          uuid primary key default gen_random_uuid(),
  cupon_id    uuid not null references public.lr_agente_cupones (id) on delete cascade,
  tenant_id   uuid not null references public.lr_agente_tenants (id) on delete cascade,
  user_email  text not null,
  canjeado_at timestamptz not null default now(),
  unique (cupon_id, tenant_id)
);

-- Cada intento de canje, acierte o no: sirve para frenar a quien prueba códigos al azar. Se
-- escribe desde la Edge Function y no desde el RPC porque un `raise exception` deshace lo escrito.
create table if not exists public.lr_agente_cupones_intentos (
  user_id      uuid not null,
  intentado_at timestamptz not null default now()
);
create index if not exists lr_agente_cupones_intentos_idx
  on public.lr_agente_cupones_intentos (user_id, intentado_at desc);

-- ── 2. Seguridad: nada desde el navegador ──────────────────────────────────

alter table public.lr_agente_cupones          enable row level security;
alter table public.lr_agente_cupones_canjes   enable row level security;
alter table public.lr_agente_cupones_intentos enable row level security;

revoke all on table public.lr_agente_cupones          from anon, authenticated;
revoke all on table public.lr_agente_cupones_canjes   from anon, authenticated;
revoke all on table public.lr_agente_cupones_intentos from anon, authenticated;
grant all privileges on table public.lr_agente_cupones          to service_role;
grant all privileges on table public.lr_agente_cupones_canjes   to service_role;
grant all privileges on table public.lr_agente_cupones_intentos to service_role;

-- ── 3. El canje, atómico ────────────────────────────────────────────────────
--
-- Dos candados, siempre en este orden (cupón, luego cuenta): dos personas con el último uso de un
-- cupón se ponen en fila en vez de pasar las dos, y una misma cuenta que pulsa dos veces tampoco
-- canjea dos veces.

create or replace function public.lr_agente_canjear_cupon(
  p_codigo text,
  p_tenant uuid,
  p_correo text,
  -- {"emprendedor":{"tokens":..,"leads":..}, "negocio":{...}, "escala":{...}}, desde planes.js
  p_topes  jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public
as $canje$
declare
  v_c      public.lr_agente_cupones%rowtype;
  v_t      public.lr_agente_tenants%rowtype;
  v_tokens bigint;
  v_leads  integer;
  v_hasta  timestamptz;
begin
  select * into v_c from public.lr_agente_cupones
   where codigo = upper(btrim(p_codigo))
   for update;
  if not found then
    raise exception 'Ese código no existe. Revisa que esté bien escrito.';
  end if;
  if v_c.expira_at is not null and v_c.expira_at <= now() then
    raise exception 'Ese código ya expiró.';
  end if;
  if not v_c.activo or v_c.usos_actuales >= v_c.max_usos then
    raise exception 'Ese código ya fue usado o ya no está disponible.';
  end if;

  select * into v_t from public.lr_agente_tenants where id = p_tenant for update;
  if not found then
    raise exception 'No encontramos tu cuenta.';
  end if;
  if not v_t.activo then
    raise exception 'Tu cuenta está suspendida. Escríbenos y lo revisamos.';
  end if;
  if v_t.plan_activo and v_t.vigente_hasta is not null and v_t.vigente_hasta > now()
     and v_t.plan <> 'prueba' then
    raise exception 'Tu cuenta ya tiene un plan activo.';
  end if;

  begin
    insert into public.lr_agente_cupones_canjes (cupon_id, tenant_id, user_email)
    values (v_c.id, p_tenant, lower(btrim(p_correo)));
  exception when unique_violation then
    raise exception 'Ya canjeaste este código con tu cuenta.';
  end;

  update public.lr_agente_cupones
     set usos_actuales = usos_actuales + 1,
         activo = (usos_actuales + 1) < max_usos
   where id = v_c.id;

  v_tokens := coalesce(v_c.tokens_asignados, (p_topes -> v_c.plan ->> 'tokens')::bigint);
  v_leads  := coalesce(v_c.leads_asignados,  (p_topes -> v_c.plan ->> 'leads')::integer);
  if v_tokens is null or v_leads is null then
    raise exception 'No se pudieron calcular los topes del plan.';
  end if;
  v_hasta := now() + make_interval(days => v_c.dias_vigencia);

  update public.lr_agente_tenants set
    plan              = v_c.plan,
    plan_activo       = true,
    limite_tokens     = v_tokens,
    limite_leads      = v_leads,
    vigente_hasta     = v_hasta,
    fecha_inicio      = now(),
    fecha_pago        = null,
    meses_contratados = greatest(1, ceil(v_c.dias_vigencia / 30.0)::integer),
    estado_servicio   = 'active'
   where id = p_tenant;                 -- `mp_preapproval_id` queda como estaba, a propósito

  insert into public.lr_agente_tenants_admin (tenant_id, tarifa_personalizada_pen)
  values (p_tenant, 0)
  on conflict (tenant_id) do update
    set tarifa_personalizada_pen = 0, updated_at = now();

  return jsonb_build_object('ok', true, 'plan', v_c.plan, 'vigente_hasta', v_hasta);
end $canje$;

revoke all on function public.lr_agente_canjear_cupon(text, uuid, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.lr_agente_canjear_cupon(text, uuid, text, jsonb) to service_role;

-- ── Comprobación ────────────────────────────────────────────────────────────

do $comprobar$
begin
  if exists (
    select 1 from information_schema.role_table_grants
     where table_schema = 'public'
       and table_name in ('lr_agente_cupones', 'lr_agente_cupones_canjes', 'lr_agente_cupones_intentos')
       and grantee in ('anon', 'authenticated', 'PUBLIC')
  ) then
    raise exception 'Una tabla de cupones quedó abierta a anon/authenticated';
  end if;
  if exists (
    select 1 from information_schema.role_routine_grants
     where routine_schema = 'public' and routine_name = 'lr_agente_canjear_cupon'
       and grantee in ('anon', 'authenticated', 'PUBLIC')
  ) then
    raise exception 'El canje de cupones quedó abierto a anon/authenticated';
  end if;
  if not exists (
    select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relname = 'lr_agente_cupones' and c.relrowsecurity
  ) then
    raise exception 'lr_agente_cupones no tiene RLS';
  end if;
end $comprobar$;

commit;
