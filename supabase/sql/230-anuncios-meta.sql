-- 230 · Anuncios con Meta Ads (E5-a): qué anuncios traen mensajes y ventas.
--
-- Qué guarda:
--   · lr_agente_ads_conexion   la cuenta publicitaria conectada y su token (SOLO lectura, ads_read).
--                              Mismo trato que el token de WhatsApp: RLS sin políticas y sin permisos
--                              para el navegador; solo el servidor lo lee.
--   · lr_agente_ads_anuncios   un anuncio por fila (nombre y campaña).
--   · lr_agente_ads_dia        gasto, alcance, clics y mensajes de cada anuncio, por día.
--   · lr_agente_origen_anuncio de qué anuncio llegó cada cliente de WhatsApp (el `referral` que Meta
--                              manda en el primer mensaje). Es lo que permite contar VENTAS por anuncio.
--
-- Regla de atribución (la única): una venta se atribuye a un anuncio solo si ese cliente escribió
-- desde ese anuncio y la venta se confirmó dentro de los 7 días siguientes. Nada de adivinar.
--
-- Cómo aplicarlo: pegar en el editor SQL del proyecto del producto (dnoifkzzmclwlrgthojn). Después
-- correr 230-verificacion.sql (termina con «VERIFICACIÓN CORRECTA» a propósito y se deshace sola).
--
-- Rollback (comentado): al final.

begin;

do $guardas$
begin
  if to_regclass('public.lr_agente_pedidos') is null then raise exception 'Falta 180-ecommerce.sql.'; end if;
  if to_regprocedure('public.lr_agente_mis_tenants()') is null then raise exception 'Falta lr_agente_mis_tenants().'; end if;
end $guardas$;

-- ── 1. Conexión ──────────────────────────────────────────────────────────────
create table if not exists public.lr_agente_ads_conexion (
  tenant_id uuid primary key references public.lr_agente_tenants(id) on delete cascade,
  token text,                                   -- null = pendiente de elegir cuenta o desconectado
  ad_account_id text,                           -- «act_123…»
  ad_account_nombre text,
  moneda text,
  estado text not null default 'conectado' check (estado in ('conectado', 'elegir_cuenta', 'error')),
  ultimo_error text,
  conectado_por uuid,
  conectado_at timestamptz not null default now(),
  ultima_sync_at timestamptz
);

-- ── 2. Anuncios y su día a día ───────────────────────────────────────────────
create table if not exists public.lr_agente_ads_anuncios (
  tenant_id uuid not null references public.lr_agente_tenants(id) on delete cascade,
  ad_id text not null,
  nombre text not null,
  campana text,
  actualizado_at timestamptz not null default now(),
  primary key (tenant_id, ad_id)
);

create table if not exists public.lr_agente_ads_dia (
  tenant_id uuid not null references public.lr_agente_tenants(id) on delete cascade,
  ad_id text not null,
  dia date not null,
  gasto numeric(12,2) not null default 0 check (gasto >= 0),
  impresiones integer not null default 0,
  alcance integer not null default 0,
  clics integer not null default 0,
  mensajes integer not null default 0,         -- conversaciones de mensajes iniciadas, según Meta
  primary key (tenant_id, ad_id, dia)
);
create index if not exists lr_agente_ads_dia_fecha_ix on public.lr_agente_ads_dia (tenant_id, dia desc);

-- ── 3. De qué anuncio llegó cada cliente ─────────────────────────────────────
create table if not exists public.lr_agente_origen_anuncio (
  tenant_id uuid not null references public.lr_agente_tenants(id) on delete cascade,
  wa_id text not null,
  ad_id text not null,
  ctwa_clid text,
  titular text,
  visto_at timestamptz not null default now(),
  primary key (tenant_id, wa_id, ad_id)
);
create index if not exists lr_agente_origen_fecha_ix on public.lr_agente_origen_anuncio (tenant_id, visto_at desc);

-- ── 4. Quién ve qué ──────────────────────────────────────────────────────────
alter table public.lr_agente_ads_conexion enable row level security;
alter table public.lr_agente_ads_anuncios enable row level security;
alter table public.lr_agente_ads_dia enable row level security;
alter table public.lr_agente_origen_anuncio enable row level security;
revoke all on public.lr_agente_ads_conexion from anon, authenticated;       -- aquí vive el token
revoke all on public.lr_agente_origen_anuncio from anon, authenticated;     -- teléfonos de clientes
revoke all on public.lr_agente_ads_anuncios from anon, authenticated;
revoke all on public.lr_agente_ads_dia from anon, authenticated;
-- Lo que el panel necesita se lee por las funciones de abajo, que comprueban el negocio.

-- Estado para el panel: nunca devuelve el token.
create or replace function public.lr_agente_ads_estado(p_tenant uuid)
returns jsonb language plpgsql security definer set search_path = public as $f$
declare c record;
begin
  -- auth.uid() es null solo para el servidor (service_role) y el editor SQL; el navegador siempre trae uno.
  if auth.uid() is not null and p_tenant not in (select public.lr_agente_mis_tenants()) then raise exception 'Sin acceso'; end if;
  select * into c from public.lr_agente_ads_conexion where tenant_id = p_tenant;
  if not found then return jsonb_build_object('conectado', false); end if;
  return jsonb_build_object(
    'conectado', c.estado = 'conectado' and c.token is not null,
    'estado', c.estado, 'cuenta', c.ad_account_nombre, 'moneda', c.moneda,
    'ultima_sync', c.ultima_sync_at, 'error', c.ultimo_error);
end $f$;

-- Resultados por anuncio en un rango de días (hora de Lima).
-- ventas = pedidos CONFIRMADOS de clientes que llegaron desde ese anuncio, dentro de los 7 días
-- siguientes a que escribieron. Un cliente que vino de dos anuncios cuenta para el último que vio
-- antes de comprar (no se cuenta dos veces).
create or replace function public.lr_agente_ads_resultados(p_tenant uuid, p_desde date, p_hasta date)
returns table (ad_id text, nombre text, campana text, gasto numeric, mensajes bigint, clientes bigint,
               ventas bigint, ingresos numeric)
language plpgsql security definer set search_path = public as $f$
begin
  -- auth.uid() es null solo para el servidor (service_role) y el editor SQL; el navegador siempre trae uno.
  if auth.uid() is not null and p_tenant not in (select public.lr_agente_mis_tenants()) then raise exception 'Sin acceso'; end if;
  if p_hasta < p_desde or p_hasta - p_desde > 366 then raise exception 'Rango no válido'; end if;
  return query
  with d as (
    select x.ad_id, sum(x.gasto) as gasto, sum(x.mensajes) as mensajes
      from public.lr_agente_ads_dia x
     where x.tenant_id = p_tenant and x.dia between p_desde and p_hasta
     group by x.ad_id
  ),
  cli as (
    select o.ad_id, count(distinct o.wa_id) as clientes
      from public.lr_agente_origen_anuncio o
     where o.tenant_id = p_tenant
       and (o.visto_at at time zone 'America/Lima')::date between p_desde and p_hasta
     group by o.ad_id
  ),
  v as (
    select distinct on (p.id) p.id as pedido, o.ad_id, p.total_final_pen
      from public.lr_agente_pedidos p
      join public.lr_agente_origen_anuncio o
        on o.tenant_id = p.tenant_id and o.wa_id = p.wa_id
       and o.visto_at <= p.confirmado_at
       and p.confirmado_at <= o.visto_at + interval '7 days'
     where p.tenant_id = p_tenant and p.estado = 'confirmado'
       and (p.confirmado_at at time zone 'America/Lima')::date between p_desde and p_hasta
     order by p.id, o.visto_at desc
  ),
  vs as (
    select v.ad_id, count(*) as ventas, coalesce(sum(v.total_final_pen), 0) as ingresos from v group by v.ad_id
  )
  select a.ad_id, a.nombre, a.campana,
         coalesce(d.gasto, 0), coalesce(d.mensajes, 0)::bigint, coalesce(cli.clientes, 0)::bigint,
         coalesce(vs.ventas, 0)::bigint, coalesce(vs.ingresos, 0)
    from public.lr_agente_ads_anuncios a
    left join d on d.ad_id = a.ad_id
    left join cli on cli.ad_id = a.ad_id
    left join vs on vs.ad_id = a.ad_id
   where a.tenant_id = p_tenant
     and (d.ad_id is not null or cli.ad_id is not null or vs.ad_id is not null)
   order by coalesce(vs.ingresos, 0) desc, coalesce(d.gasto, 0) desc;
end $f$;

-- Solo el servidor: guardar el origen del anuncio y la sincronización.
create or replace function public.lr_agente_registrar_origen(p_tenant uuid, p_wa text, p_ad text, p_clid text, p_titular text)
returns void language sql security definer set search_path = public as $f$
  insert into public.lr_agente_origen_anuncio (tenant_id, wa_id, ad_id, ctwa_clid, titular)
  values (p_tenant, p_wa, left(p_ad, 40), left(p_clid, 300), left(p_titular, 200))
  on conflict (tenant_id, wa_id, ad_id) do nothing;
$f$;

revoke all on function public.lr_agente_ads_estado(uuid) from public, anon;
revoke all on function public.lr_agente_ads_resultados(uuid, date, date) from public, anon;
revoke all on function public.lr_agente_registrar_origen(uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function public.lr_agente_ads_estado(uuid) to authenticated, service_role;
grant execute on function public.lr_agente_ads_resultados(uuid, date, date) to authenticated, service_role;
grant execute on function public.lr_agente_registrar_origen(uuid, text, text, text, text) to service_role;

-- Al desconectar o borrar la cuenta se va todo con el negocio (on delete cascade).

do $final$
begin
  if exists (select 1 from information_schema.role_table_grants
              where table_schema = 'public' and grantee in ('anon', 'authenticated')
                and table_name in ('lr_agente_ads_conexion', 'lr_agente_origen_anuncio', 'lr_agente_ads_anuncios', 'lr_agente_ads_dia')) then
    raise exception 'El navegador no debería tener permisos directos sobre las tablas de anuncios.';
  end if;
end $final$;

commit;

-- Rollback (solo si hiciera falta; borra lo sincronizado y las conexiones):
-- drop function if exists public.lr_agente_registrar_origen(uuid, text, text, text, text);
-- drop function if exists public.lr_agente_ads_resultados(uuid, date, date);
-- drop function if exists public.lr_agente_ads_estado(uuid);
-- drop table if exists public.lr_agente_origen_anuncio, public.lr_agente_ads_dia,
--   public.lr_agente_ads_anuncios, public.lr_agente_ads_conexion;
