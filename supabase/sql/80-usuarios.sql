-- ════════════════════════════════════════════════════════════════════════════
-- Paso 13 · Quién entra a esta cuenta
--
-- `lr_agente_miembros` guarda `user_id` y `rol`, pero no el correo: el correo vive en `auth.users`,
-- que no se expone al navegador y no debe exponerse. Sin esto, el módulo de usuarios solo podría
-- enseñar identificadores, que no le dicen nada a nadie.
--
-- La función hace el cruce dentro de la base y devuelve lo justo: correo, rol y desde cuándo. Nada
-- de `auth.users` sale por aquí salvo el correo de la gente de TU cuenta, y lo decide
-- `lr_agente_mis_tenants()`, no quien llama.
--
-- Es idempotente.
-- ════════════════════════════════════════════════════════════════════════════

begin;

create or replace function public.lr_agente_mis_usuarios()
returns table (
  correo text,
  rol text,
  desde timestamptz,
  soy_yo boolean
)
language sql
stable
security definer
set search_path = public
as $usuarios$
  -- De `auth.users` se saca el correo y nada más. Ni la contraseña cifrada, ni los metadatos, ni
  -- los proveedores: esta función se llama desde un navegador y lo que devuelve acaba en una
  -- pantalla. Si alguna vez hace falta otra columna, que se añada leyendo esta frase.
  select
    u.email::text,
    m.rol::text,
    m.created_at,
    u.id = auth.uid()
  from public.lr_agente_miembros m
  join auth.users u on u.id = m.user_id
  where m.tenant_id in (select public.lr_agente_mis_tenants())
  order by (u.id = auth.uid()) desc, m.created_at
$usuarios$;

revoke all on function public.lr_agente_mis_usuarios() from public, anon;
grant execute on function public.lr_agente_mis_usuarios() to authenticated, service_role;

comment on function public.lr_agente_mis_usuarios() is
  'Las personas con acceso a la cuenta de quien llama: correo, rol y fecha. Cruza auth.users por dentro para no exponer esa tabla, y el alcance lo decide lr_agente_mis_tenants(), no el navegador.';

do $comprobar$
declare v_columnas text;
begin
  if to_regprocedure('public.lr_agente_mis_usuarios()') is null then
    raise exception 'No quedó creada lr_agente_mis_usuarios().';
  end if;

  -- Que nadie le añada una columna de auth.users sin querer.
  select string_agg(p.proname, ', ') into v_columnas
    from pg_proc p
   where p.proname = 'lr_agente_mis_usuarios'
     and pg_get_functiondef(p.oid) ~* '(encrypted_password|raw_user_meta|raw_app_meta|confirmation_token|recovery_token)';
  if v_columnas is not null then
    raise exception 'lr_agente_mis_usuarios() está leyendo columnas de auth.users que no debe.';
  end if;

  raise notice 'Paso 13 listo: el panel puede enseñar quién entra, sin abrir auth.users.';
end $comprobar$;

commit;
