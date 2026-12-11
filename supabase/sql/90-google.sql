-- ════════════════════════════════════════════════════════════════════════════
-- Paso 14 · Cada cliente conecta SU cuenta de Google
--
-- Hasta ahora el motor entraba a Google con una sola cuenta —la de la agencia—, guardada en los
-- secretos del proyecto: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` y `GOOGLE_REFRESH_TOKEN`. Eso
-- es correcto con un negocio y es el mismo fallo que el `GOOGLE_CALENDAR_ID` que quitamos al
-- portar el motor: un secreto del proyecto entero usado como si fuera de un cliente. Obligaba
-- además a que cada cliente compartiera su calendario con nosotros a mano.
--
-- Aquí cada cliente autoriza su propia cuenta y lo que se guarda es SU refresh token. El cliente
-- es dueño de sus eventos, nosotros dejamos de aparecer como organizadores, y revocar el acceso lo
-- puede hacer él desde su cuenta de Google sin pedirnos nada.
--
-- El refresh token es una credencial que da acceso a su calendario, así que la tabla se trata como
-- `lr_agente_numeros`: RLS encendido y ni un permiso para `anon` ni para `authenticated`. El panel
-- no la lee; para enseñar el estado hay una función que devuelve el correo y nada más.
--
-- Es idempotente.
-- ════════════════════════════════════════════════════════════════════════════

begin;

create table if not exists public.lr_agente_google (
  -- Una cuenta de Google por cliente. Si conecta otra, sustituye a la anterior: dos calendarios
  -- compitiendo por las mismas citas no es una función, es una fuente de dudas.
  tenant_id uuid primary key references public.lr_agente_tenants(id) on delete cascade,
  -- El correo de la cuenta que autorizó. Es lo único de aquí que ve el cliente, y hace falta: sin
  -- él, «conectado» no dice con cuál de sus tres cuentas de Google.
  correo text not null default '',
  -- La credencial. Google lo entrega UNA vez, en el primer consentimiento con access_type=offline
  -- y prompt=consent; si se pierde, hay que volver a autorizar.
  refresh_token text,
  activo boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.lr_agente_google enable row level security;

-- Ni select. La lee el motor con `service_role`, que se salta el RLS, y nadie más.
revoke all on table public.lr_agente_google from anon, authenticated;
grant all privileges on table public.lr_agente_google to service_role;

comment on table public.lr_agente_google is
  'El consentimiento de Google de cada cliente. Guarda un refresh token: cerrada a cualquier sesión de navegador, igual que lr_agente_numeros. El panel ve el estado por lr_agente_mi_google().';


-- ── Lo que el panel sí puede ver ───────────────────────────────────────────
create or replace function public.lr_agente_mi_google()
returns table (
  correo text,
  activo boolean,
  conectado_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $mio$
  -- `refresh_token` no está en la lista y no puede estarlo: esto va a un navegador.
  select g.correo, g.activo, g.updated_at
    from public.lr_agente_google g
   where g.tenant_id in (select public.lr_agente_mis_tenants())
   limit 1
$mio$;

revoke all on function public.lr_agente_mi_google() from public, anon;
grant execute on function public.lr_agente_mi_google() to authenticated, service_role;


-- ── Que se note si alguien abre la puerta ──────────────────────────────────
do $comprobar$
declare v_cuerpo text;
begin
  if to_regclass('public.lr_agente_google') is null then
    raise exception 'No quedó creada lr_agente_google.';
  end if;

  if exists (
    select 1 from information_schema.role_table_grants
     where table_schema = 'public' and table_name = 'lr_agente_google'
       and grantee in ('anon', 'authenticated')) then
    raise exception 'lr_agente_google está abierta a una sesión de navegador: ahí vive el refresh token.';
  end if;

  if not (select rowsecurity from pg_tables
           where schemaname = 'public' and tablename = 'lr_agente_google') then
    raise exception 'lr_agente_google se quedó sin RLS.';
  end if;

  -- Sin los comentarios: uno de ellos nombra el refresh_token justo para advertir de esto, y la
  -- guarda tiene que mirar el SQL que se ejecuta, no lo que está escrito al lado. Saltó por eso la
  -- primera vez que se aplicó este archivo.
  select regexp_replace(pg_get_functiondef(p.oid), '--[^\n]*', '', 'g') into v_cuerpo
    from pg_proc p where p.proname = 'lr_agente_mi_google';
  if v_cuerpo ~* 'refresh_token' then
    raise exception 'lr_agente_mi_google() está devolviendo el refresh token.';
  end if;

  raise notice 'Paso 14 listo: cada cliente puede traer su propia cuenta de Google, y su token no sale de la base.';
end $comprobar$;

commit;
