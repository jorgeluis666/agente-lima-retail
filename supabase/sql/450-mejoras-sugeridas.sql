-- 450 · Mejoras sugeridas en Diagnóstico — se puede repetir sin problema.
--
-- Una vez al día, pg_cron llama a la Edge Function `analizar-respuestas`: calcula las cifras de las respuestas
-- recientes, pide a Claude hasta 3 mejoras y las guarda aquí. No cambia nada del agente: solo propone.
--
-- Qué deja:
--   · lr_agente_analisis: cada análisis hecho, con sus cifras, el modelo y su costo (lo paga la agencia).
--   · lr_agente_mejoras: las mejoras propuestas y su estado (nueva, hecha, descartada).
--   · Las dos tablas cerradas al navegador: se leen y se marcan solo por funciones que exigen Super Admin.
--   · La tarea diaria (6 a 9 a. m. de Lima), con un secreto generado aquí y guardado en Vault.
--
-- Correr en el proyecto del Agente (dnoifkzzmclwlrgthojn), no en lr-suite-pendientes.
-- Requiere antes 120-super-admin.sql (es_super_admin) y 150-seguimiento.sql (pg_cron y pg_net).

begin;

do $antes$
begin
  if to_regprocedure('public.es_super_admin()') is null then
    raise exception 'Falta public.es_super_admin(). Ejecuta antes 120-super-admin.sql';
  end if;
  if not exists (select 1 from pg_extension where extname = 'pg_cron')
     or not exists (select 1 from pg_extension where extname = 'pg_net') then
    raise exception 'Faltan pg_cron y pg_net. Ejecuta antes 150-seguimiento.sql';
  end if;
end $antes$;

create table if not exists public.lr_agente_analisis (
  id          bigserial primary key,
  tenant_id   uuid not null references public.lr_agente_tenants(id) on delete cascade,
  metricas    jsonb not null default '{}'::jsonb,
  respuestas  integer not null default 0,
  propuestas  integer not null default 0,
  modelo      text,
  entrada     integer not null default 0,
  salida      integer not null default 0,
  costo_usd   numeric(12, 6) not null default 0,
  creado_at   timestamptz not null default now()
);
create index if not exists lr_agente_analisis_tenant_idx on public.lr_agente_analisis (tenant_id, creado_at desc);

create table if not exists public.lr_agente_mejoras (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references public.lr_agente_tenants(id) on delete cascade,
  clave          text not null,
  titulo         text not null,
  problema       text not null default '',
  evidencia      text not null default '',
  propuesta      text not null default '',
  ganancia       text not null default '',
  tipo           text not null default 'codigo' check (tipo in ('panel', 'codigo', 'datos')),
  estado         text not null default 'nueva' check (estado in ('nueva', 'hecha', 'descartada')),
  marcada_at     timestamptz,
  creado_at      timestamptz not null default now(),
  unique (tenant_id, clave)
);

alter table public.lr_agente_analisis enable row level security;
alter table public.lr_agente_mejoras  enable row level security;
revoke all on table public.lr_agente_analisis, public.lr_agente_mejoras from anon, authenticated;
grant all on table public.lr_agente_analisis, public.lr_agente_mejoras to service_role;
grant usage, select on sequence public.lr_agente_analisis_id_seq to service_role;

-- ── El secreto del cron (se genera aquí; no se copia a ningún sitio) ───────
do $secreto$
begin
  if not exists (select 1 from vault.secrets where name = 'analisis_secreto') then
    perform vault.create_secret(
      replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
      'analisis_secreto',
      'Lo manda pg_cron a analizar-respuestas. Generado por 450-mejoras-sugeridas.sql.');
  end if;
end $secreto$;

create or replace function public.lr_agente_analisis_autorizar(p_secreto text)
returns boolean language sql security definer set search_path = public as $f$
  select coalesce(p_secreto, '') <> ''
     and exists (select 1 from vault.decrypted_secrets s
                  where s.name = 'analisis_secreto' and s.decrypted_secret = p_secreto);
$f$;

-- Negocios activos con respuestas nuevas desde su último análisis, y sin análisis en las últimas 20 horas.
create or replace function public.lr_agente_analisis_pendientes(p_limite integer default 3)
returns table (tenant_id uuid) language sql stable security definer set search_path = public as $f$
  select t.id
    from public.lr_agente_tenants t
    left join lateral (select max(a.creado_at) as ultimo from public.lr_agente_analisis a where a.tenant_id = t.id) u on true
   where t.activo and t.plan_activo
     and (u.ultimo is null or u.ultimo < now() - interval '20 hours')
     and exists (select 1 from public.lr_suite_agenda_log l
                  where l.tenant_id::text = t.id::text and l.origen = 'webhook' and l.evento = 'respondido'
                    and l.creado_at > coalesce(u.ultimo, now() - interval '7 days'))
   order by u.ultimo nulls first
   limit least(greatest(coalesce(p_limite, 3), 1), 10);
$f$;

-- Lo que ve el panel: las mejoras (sin las descartadas) y, en las hechas, el tiempo típico antes y después.
create or replace function public.lr_agente_mis_mejoras(p_tenant uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $f$
begin
  if not public.es_super_admin() then
    raise exception 'No autorizado';
  end if;
  return jsonb_build_object(
    'ultimo', (select jsonb_build_object('creado_at', a.creado_at, 'respuestas', a.respuestas, 'costo_usd', a.costo_usd)
                 from public.lr_agente_analisis a where a.tenant_id = p_tenant order by a.creado_at desc limit 1),
    'mejoras', coalesce((
      select jsonb_agg(to_jsonb(m) || jsonb_build_object(
               'antes_ms', (select percentile_cont(0.5) within group (order by x.total)
                              from (select (l.detalle::jsonb -> 'ms' ->> 'total')::numeric as total
                                      from public.lr_suite_agenda_log l
                                     where m.estado = 'hecha' and l.tenant_id::text = p_tenant::text
                                       and l.origen = 'webhook' and l.evento = 'respondido'
                                       and l.creado_at <= m.marcada_at
                                     order by l.creado_at desc limit 50) x),
               'despues_ms', (select percentile_cont(0.5) within group (order by (l.detalle::jsonb -> 'ms' ->> 'total')::numeric)
                                from public.lr_suite_agenda_log l
                               where m.estado = 'hecha' and l.tenant_id::text = p_tenant::text
                                 and l.origen = 'webhook' and l.evento = 'respondido'
                                 and l.creado_at > m.marcada_at))
             order by (m.estado = 'nueva') desc, m.creado_at desc)
        from (select * from public.lr_agente_mejoras
               where tenant_id = p_tenant and estado <> 'descartada'
               order by creado_at desc limit 20) m), '[]'::jsonb));
end $f$;

create or replace function public.lr_agente_mejora_marcar(p_id uuid, p_estado text)
returns boolean language plpgsql security definer set search_path = public as $f$
declare
  v_filas integer;
begin
  if not public.es_super_admin() then
    raise exception 'No autorizado';
  end if;
  if p_estado not in ('hecha', 'descartada') then
    raise exception 'Estado no válido';
  end if;
  update public.lr_agente_mejoras set estado = p_estado, marcada_at = now() where id = p_id;
  get diagnostics v_filas = row_count;
  return v_filas = 1;
end $f$;

revoke all on function public.lr_agente_analisis_autorizar(text) from public, anon, authenticated;
revoke all on function public.lr_agente_analisis_pendientes(integer) from public, anon, authenticated;
revoke all on function public.lr_agente_mis_mejoras(uuid) from public, anon;
revoke all on function public.lr_agente_mejora_marcar(uuid, text) from public, anon;
grant execute on function public.lr_agente_analisis_autorizar(text) to service_role;
grant execute on function public.lr_agente_analisis_pendientes(integer) to service_role;
grant execute on function public.lr_agente_mis_mejoras(uuid) to authenticated, service_role;
grant execute on function public.lr_agente_mejora_marcar(uuid, text) to authenticated, service_role;

-- ── El reloj: 11:00 a 14:00 UTC (6 a 9 a. m. en Lima), tres negocios por vuelta ──
select cron.schedule(
  'lr-agente-analisis',
  '0 11-14 * * *',
  $cron$
  select net.http_post(
    url := 'https://dnoifkzzmclwlrgthojn.supabase.co/functions/v1/analizar-respuestas',
    headers := jsonb_build_object(
      'content-type', 'application/json',
      'x-cron-secreto', (select decrypted_secret from vault.decrypted_secrets
                          where name = 'analisis_secreto')),
    body := '{}'::jsonb,
    timeout_milliseconds := 140000);
  $cron$);

commit;
