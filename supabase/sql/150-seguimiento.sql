-- 150 · Seguimiento automático anti-abandono
--
-- Un cliente pregunta el precio y se queda en visto. Pasadas X horas (2 o 4, a elección del dueño)
-- el asistente le escribe UNA vez, y solo si no han pasado 22 horas desde el último mensaje del
-- cliente: dentro de la ventana de 24 h de Meta un mensaje libre no cuesta nada, y las 2 horas de
-- margen cubren el retraso de la tarea programada. Nunca más de uno por conversación.
--
-- Quién corre: pg_cron, cada 30 minutos, llama por pg_net a la Edge Function `enviar-seguimientos`.
--
-- ── El secreto no se escribe en ningún sitio ───────────────────────────────
--
-- La función es pública (verify_jwt = false, como el webhook de Meta) y se defiende con un secreto.
-- Ese secreto se GENERA AQUÍ, dentro de la base, y se guarda en Vault. El cron lo lee de Vault para
-- mandarlo, y la función lo comprueba preguntándole a la base (`lr_agente_seguimiento_autorizar`).
-- No hay nada que copiar ni pegar, y por tanto nada que acabe en el repositorio —que es público—
-- ni en un chat.
--
-- Es idempotente: se puede volver a correr (el secreto, si ya existe, no se regenera).

begin;

create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

-- ── Los ajustes del dueño ───────────────────────────────────────────────────
-- Estas columnas ya podían existir (vienen del módulo de la Suite). Se asegura que estén y que el
-- valor de partida sea el pedido: activado, a las 2 horas, un solo seguimiento.

alter table public.lr_suite_agenda_config
  add column if not exists seguimiento_activo boolean not null default true,
  add column if not exists seguimiento_horas  integer not null default 2,
  add column if not exists seguimiento_max    integer not null default 1;

alter table public.lr_suite_agenda_config alter column seguimiento_activo set default true;
alter table public.lr_suite_agenda_config alter column seguimiento_horas  set default 2;

-- Lo que había en las cuentas que ya existen: activado y a las 2 horas, salvo que ya hubieran
-- elegido 4. Es lo que se pidió («activado por defecto»); el dueño lo apaga en «Mejora tu Agente».
update public.lr_suite_agenda_config
   set seguimiento_activo = true,
       seguimiento_horas = case when seguimiento_horas = 4 then 4 else 2 end;

-- ── El secreto del cron ─────────────────────────────────────────────────────

do $secreto$
begin
  if not exists (select 1 from vault.secrets where name = 'seguimiento_secreto') then
    perform vault.create_secret(
      replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
      'seguimiento_secreto',
      'Lo manda pg_cron a enviar-seguimientos. Generado por 150-seguimiento.sql.');
  end if;
end $secreto$;

create or replace function public.lr_agente_seguimiento_autorizar(p_secreto text)
returns boolean
language sql
security definer
set search_path = public
as $autorizar$
  select coalesce(p_secreto, '') <> ''
     and exists (
       select 1 from vault.decrypted_secrets s
        where s.name = 'seguimiento_secreto' and s.decrypted_secret = p_secreto);
$autorizar$;

revoke all on function public.lr_agente_seguimiento_autorizar(text) from public, anon, authenticated;
grant execute on function public.lr_agente_seguimiento_autorizar(text) to service_role;

-- ── A quién escribirle ──────────────────────────────────────────────────────
--
-- Una conversación es candidata cuando TODO esto es cierto:
--   · la lleva el asistente (no está en manos de una persona) y no terminó en cita;
--   · el semáforo es verde o amarillo: el interés existe (gris es «solo mirando»);
--   · no se le mandó ya un seguimiento;
--   · el negocio lo tiene activado y su bot encendido;
--   · el último en hablar fue el asistente (el cliente dejó en visto, no está esperando respuesta);
--   · han pasado al menos X horas desde que el cliente escribió, y menos de 22;
--   · la cuenta está activa, con plan vigente, y tiene un número conectado.
-- Las horas de silencio se devuelven para que el prompt diga «unas N horas».

create or replace function public.lr_agente_seguimiento_candidatas(p_limite integer default 20)
returns table (tenant_id uuid, wa_id text, ultimo_cliente_at timestamptz, horas numeric)
language sql
stable
security definer
set search_path = public
as $candidatas$
  select c.tenant_id, c.wa_id, c.ultimo_cliente_at,
         round(extract(epoch from (now() - c.ultimo_cliente_at)) / 3600.0, 1)
    from public.lr_suite_agenda_conversaciones c
    join public.lr_suite_agenda_config g on g.tenant_id = c.tenant_id
    join public.lr_agente_tenants t on t.id = c.tenant_id
   where c.estado = 'bot'
     and c.etapa is distinct from 'agendado'
     and c.semaforo in ('verde', 'amarillo')
     and c.seguimiento_at is null
     and c.ultimo_cliente_at is not null
     and g.seguimiento_activo and g.bot_activo
     and now() - c.ultimo_cliente_at >= make_interval(hours => g.seguimiento_horas)
     and now() - c.ultimo_cliente_at <  interval '22 hours'
     and t.activo and t.plan_activo and t.vigente_hasta > now()
     and exists (select 1 from public.lr_agente_numeros n
                  where n.tenant_id = c.tenant_id and n.activo is not false)
     and exists (select 1 from public.lr_suite_agenda_mensajes m
                  where m.tenant_id = c.tenant_id and m.wa_id = c.wa_id
                    and m.rol = 'asistente' and m.creado_at > c.ultimo_cliente_at)
     and not exists (select 1 from public.lr_suite_agenda_mensajes m
                      where m.tenant_id = c.tenant_id and m.wa_id = c.wa_id
                        and m.rol = 'equipo' and m.creado_at > c.ultimo_cliente_at)
   order by c.ultimo_cliente_at
   limit greatest(1, least(coalesce(p_limite, 20), 50));
$candidatas$;

revoke all on function public.lr_agente_seguimiento_candidatas(integer) from public, anon, authenticated;
grant execute on function public.lr_agente_seguimiento_candidatas(integer) to service_role;

-- Reclamar es lo que garantiza «una sola vez». Un UPDATE que solo gana quien ve `seguimiento_at`
-- nulo: dos ejecuciones a la vez no pueden reclamar la misma conversación. Se pide además que
-- `ultimo_cliente_at` siga siendo el mismo: si el cliente escribió mientras tanto, ya no hay nada
-- que recuperar y no se reclama.
create or replace function public.lr_agente_seguimiento_reclamar(
  p_tenant uuid, p_wa_id text, p_ultimo_cliente timestamptz)
returns boolean
language plpgsql
security definer
set search_path = public
as $reclamar$
declare
  v_filas integer;
begin
  update public.lr_suite_agenda_conversaciones
     set seguimiento_at = now()
   where tenant_id = p_tenant and wa_id = p_wa_id
     and seguimiento_at is null
     and estado = 'bot'
     and ultimo_cliente_at = p_ultimo_cliente;
  get diagnostics v_filas = row_count;
  return v_filas = 1;
end $reclamar$;

revoke all on function public.lr_agente_seguimiento_reclamar(uuid, text, timestamptz) from public, anon, authenticated;
grant execute on function public.lr_agente_seguimiento_reclamar(uuid, text, timestamptz) to service_role;

-- ── El reloj ────────────────────────────────────────────────────────────────
-- Cada 30 minutos. El URL es el del proyecto del producto (público: va en lr-config.js).

select cron.schedule(
  'lr-agente-seguimientos',
  '*/30 * * * *',
  $cron$
  select net.http_post(
    url := 'https://dnoifkzzmclwlrgthojn.supabase.co/functions/v1/enviar-seguimientos',
    headers := jsonb_build_object(
      'content-type', 'application/json',
      'x-cron-secreto', (select decrypted_secret from vault.decrypted_secrets
                          where name = 'seguimiento_secreto')),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000);
  $cron$);

-- ── Comprobación ────────────────────────────────────────────────────────────

do $comprobar$
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise exception 'pg_cron no quedó instalada';
  end if;
  if not exists (select 1 from pg_extension where extname = 'pg_net') then
    raise exception 'pg_net no quedó instalada';
  end if;
  if not exists (select 1 from cron.job where jobname = 'lr-agente-seguimientos') then
    raise exception 'No se programó el seguimiento';
  end if;
  if not exists (select 1 from vault.secrets where name = 'seguimiento_secreto') then
    raise exception 'No se guardó el secreto del seguimiento';
  end if;
  if exists (
    select 1 from information_schema.role_routine_grants
     where routine_schema = 'public'
       and routine_name in ('lr_agente_seguimiento_autorizar', 'lr_agente_seguimiento_candidatas',
                            'lr_agente_seguimiento_reclamar')
       and grantee in ('anon', 'authenticated', 'PUBLIC')
  ) then
    raise exception 'Una función del seguimiento quedó abierta a anon/authenticated';
  end if;
end $comprobar$;

commit;
