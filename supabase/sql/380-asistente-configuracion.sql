-- 380 · Asistente de Configuración: Prompt Maestro editable y chat por usuario — se puede repetir.
-- Deja listo el almacenamiento (el asistente mismo llega en las etapas siguientes):
--   · lr_agente_prompt_versiones: el Prompt Maestro y el modelo, con historial de versiones y una sola activa.
--     Solo lo toca el servidor (service_role); quien lo edita es Super Admin a través de admin-acciones.
--   · lr_agente_config_chats: el contexto activo y la propuesta pendiente de cada usuario. Reiniciar el chat
--     borra solo esto; la configuración guardada del negocio no se toca nunca desde aquí.
-- Correr en el proyecto del Agente (dnoifkzzmclwlrgthojn), no en lr-suite-pendientes.
-- Requiere antes el SQL 180 (lr_agente_tenants y lr_agente_mis_tenants).

begin;

do $cfg$
begin
  if to_regprocedure('public.lr_agente_mis_tenants()') is null then
    raise exception 'Falta public.lr_agente_mis_tenants(). Ejecuta antes producto/BBDD/00-portero.sql';
  end if;
end $cfg$;

create table if not exists public.lr_agente_prompt_versiones (
  id         uuid primary key default gen_random_uuid(),
  clave      text not null check (clave in ('asistente_configuracion')),
  version    integer not null,
  prompt     text not null check (char_length(btrim(prompt)) between 200 and 12000),
  modelo     text not null check (modelo ~ '^claude-[a-z0-9-]{3,60}$'),
  nota       text check (nota is null or char_length(nota) <= 300),
  activa     boolean not null default false,
  creado_por uuid,
  creado_at  timestamptz not null default now(),
  unique (clave, version)
);
create unique index if not exists lr_agente_prompt_versiones_activa_ux
  on public.lr_agente_prompt_versiones (clave) where activa;
alter table public.lr_agente_prompt_versiones enable row level security;
revoke all on public.lr_agente_prompt_versiones from anon, authenticated;
grant all on public.lr_agente_prompt_versiones to service_role;

-- Guardar una versión nueva y dejarla activa, de un solo paso y sin carreras.
create or replace function public.lr_agente_guardar_prompt(
  p_clave text, p_prompt text, p_modelo text, p_nota text, p_user uuid
) returns integer
language plpgsql security definer set search_path = ''
as $f$
declare v integer;
begin
  perform pg_advisory_xact_lock(hashtextextended('prompt/' || p_clave, 0));
  select coalesce(max(version), 0) + 1 into v from public.lr_agente_prompt_versiones where clave = p_clave;
  update public.lr_agente_prompt_versiones set activa = false where clave = p_clave and activa;
  insert into public.lr_agente_prompt_versiones (clave, version, prompt, modelo, nota, activa, creado_por)
  values (p_clave, v, p_prompt, p_modelo, nullif(btrim(coalesce(p_nota, '')), ''), true, p_user);
  return v;
end
$f$;

-- Volver a una versión anterior.
create or replace function public.lr_agente_activar_prompt(p_clave text, p_version integer)
returns void
language plpgsql security definer set search_path = ''
as $f$
begin
  perform pg_advisory_xact_lock(hashtextextended('prompt/' || p_clave, 0));
  if not exists (select 1 from public.lr_agente_prompt_versiones where clave = p_clave and version = p_version) then
    raise exception 'No existe esa versión.';
  end if;
  update public.lr_agente_prompt_versiones set activa = false where clave = p_clave and activa;
  update public.lr_agente_prompt_versiones set activa = true where clave = p_clave and version = p_version;
end
$f$;

revoke all on function public.lr_agente_guardar_prompt(text, text, text, text, uuid) from public, anon, authenticated;
revoke all on function public.lr_agente_activar_prompt(text, integer) from public, anon, authenticated;
grant execute on function public.lr_agente_guardar_prompt(text, text, text, text, uuid) to service_role;
grant execute on function public.lr_agente_activar_prompt(text, integer) to service_role;

create table if not exists public.lr_agente_config_chats (
  tenant_id  uuid not null references public.lr_agente_tenants(id) on delete cascade,
  user_id    uuid not null,
  turnos     jsonb not null default '[]'::jsonb,
  pendiente  jsonb,
  version    integer not null default 0,
  updated_at timestamptz not null default now(),
  primary key (tenant_id, user_id)
);
alter table public.lr_agente_config_chats enable row level security;
revoke all on public.lr_agente_config_chats from anon, authenticated;
grant select on public.lr_agente_config_chats to authenticated;
grant all on public.lr_agente_config_chats to service_role;
drop policy if exists "chat propio" on public.lr_agente_config_chats;
create policy "chat propio" on public.lr_agente_config_chats for select to authenticated
  using (user_id = auth.uid() and tenant_id in (select public.lr_agente_mis_tenants()));

commit;
