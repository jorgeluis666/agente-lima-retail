-- 110-alta-automatica.sql — quien se registra y va a pagar tiene cuenta, sin que nadie se la cree.
--
-- ── El agujero que esto tapa ──────────────────────────────────────────────────
--
-- Registrarse crea un usuario en `auth.users` y nada más: no hay ningún disparador ahí, y la
-- cuenta de cliente (`lr_agente_tenants` + `lr_agente_miembros`) había que crearla a mano. Un
-- cliente nuevo podía registrarse, confirmar su correo, entrar al panel… y al pulsar «Activar» le
-- contestaban que su cuenta no estaba activada. O sea: no se podía vender solo.
--
-- ── Por qué una función de base de datos y no tres consultas en la Edge Function ──
--
-- Por la carrera. Dos pulsaciones casi a la vez —dos pestañas, un doble clic que el botón no llegó
-- a frenar— harían que las dos vieran «este usuario no tiene cuenta» y las dos crearan una. El
-- cliente acabaría con dos cuentas y pagando la que no está mirando.
--
-- El `pg_advisory_xact_lock` sobre el identificador del usuario hace que la segunda espere a la
-- primera, y al entrar encuentre la cuenta ya hecha y la devuelva. No hay forma de escribirlo en
-- la función de Deno que dé esa garantía.
--
-- Es `security definer` porque crea filas en dos tablas cerradas a cualquiera que no sea el motor.
-- Y por eso mismo NO se le da permiso al navegador: solo la llama `crear-suscripcion` con la clave
-- de servicio. Si `authenticated` pudiera ejecutarla, cualquiera se fabricaría cuentas a voluntad.

begin;

create or replace function public.lr_agente_crear_mi_cuenta(p_user uuid, p_correo text)
returns uuid
language plpgsql
security definer
set search_path = public
as $alta$
declare
  v_tenant    uuid;
  v_base      text;
  v_candidata text;
  i           int;
begin
  if p_user is null then
    raise exception 'Hace falta el usuario.';
  end if;

  -- La cola. A partir de aquí, cualquier otra llamada para ESTE usuario espera a que esta termine.
  perform pg_advisory_xact_lock(hashtext(p_user::text));

  -- Y lo primero al entrar: mirar otra vez. Si quien esperaba era la segunda pulsación, aquí ya
  -- hay cuenta y se devuelve la misma. Sin esta relectura el candado no serviría de nada.
  select m.tenant_id into v_tenant
    from public.lr_agente_miembros m
   where m.user_id = p_user
   order by m.created_at
   limit 1;
  if v_tenant is not null then
    return v_tenant;
  end if;

  -- ── La clave, que es lo que no se puede repetir ─────────────────────────────
  --
  -- Sale del correo porque es lo único que sabemos de él todavía. El nombre del negocio lo pondrá
  -- después en Configuración; esto es un punto de partida, no una decisión.
  v_base := lower(split_part(coalesce(p_correo, ''), '@', 1));
  v_base := regexp_replace(v_base, '[^a-z0-9-]+', '-', 'g');
  v_base := regexp_replace(v_base, '-+', '-', 'g');
  v_base := trim(both '-' from v_base);
  -- 36 y no 40: deja sitio para el sufijo que desempata. El CHECK de la tabla exige entre 2 y 40
  -- caracteres de [a-z0-9-], y pasarse de largo rompería el alta justo al final.
  v_base := left(v_base, 36);
  if length(v_base) < 2 then
    v_base := 'cliente';
  end if;

  i := 0;
  loop
    v_candidata := case when i = 0 then v_base else v_base || '-' || i end;

    -- Dos comprobaciones, no una. La `clave` viaja además como `app_id` al sembrar la
    -- configuración de la cuenta nueva, y ese insert lleva `on conflict do nothing`: una clave que
    -- choque con un `app_id` que ya existe —la plantilla `lr-suite-agenda`, por ejemplo— dejaría
    -- la cuenta sin fila de configuración y sin un solo error. El panel no podría ni apagarle el
    -- agente.
    exit when not exists (select 1 from public.lr_agente_tenants t where t.clave = v_candidata)
          and not exists (select 1 from public.lr_suite_agenda_config c where c.app_id = v_candidata);

    i := i + 1;
    if i > 99 then
      -- Cien homónimos es absurdo, pero quedarse sin claves en mitad de un cobro lo es más.
      v_candidata := left(v_base, 29) || '-' || substr(md5(random()::text || clock_timestamp()::text), 1, 6);
      exit;
    end if;
  end loop;

  insert into public.lr_agente_tenants (clave, nombre)
  values (v_candidata, initcap(replace(v_base, '-', ' ')))
  returning id into v_tenant;

  -- «admin», no «owner»: el CHECK de la tabla solo admite admin, miembro y agencia. Es el rol que
  -- tiene el dueño de la primera cuenta.
  insert into public.lr_agente_miembros (user_id, tenant_id, rol)
  values (p_user, v_tenant, 'admin');

  return v_tenant;
end $alta$;

-- Solo el motor. Desde un navegador esto sería una fábrica de cuentas.
revoke all on function public.lr_agente_crear_mi_cuenta(uuid, text) from public, anon, authenticated;
grant execute on function public.lr_agente_crear_mi_cuenta(uuid, text) to service_role;


-- ── Que se note si algo de esto no quedó ──────────────────────────────────────
do $comprobar$
declare
  v_cuerpo text;
begin
  if not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = 'lr_agente_crear_mi_cuenta') then
    raise exception 'No se creó lr_agente_crear_mi_cuenta.';
  end if;

  if exists (
    select 1
      from information_schema.role_routine_grants
     where routine_schema = 'public'
       and routine_name = 'lr_agente_crear_mi_cuenta'
       and grantee in ('anon', 'authenticated', 'PUBLIC')) then
    raise exception 'lr_agente_crear_mi_cuenta está al alcance del navegador: sería una fábrica de cuentas.';
  end if;

  select pg_get_functiondef(p.oid) into v_cuerpo
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'lr_agente_crear_mi_cuenta';

  -- Sin el candado la función compila igual y falla solo cuando dos pulsaciones coinciden, que es
  -- justo el día que no estás mirando.
  if position('pg_advisory_xact_lock' in v_cuerpo) = 0 then
    raise exception 'La función perdió el candado: dos pulsaciones a la vez crearían dos cuentas.';
  end if;

  if position('security definer' in lower(v_cuerpo)) = 0 then
    raise exception 'La función no es security definer: no podría escribir en las tablas cerradas.';
  end if;

  raise notice 'Alta automática lista.';
end $comprobar$;

commit;


-- ── Para ver quién se registró y todavía no tiene cuenta ──────────────────────
--
--   select u.email, u.created_at, u.email_confirmed_at
--     from auth.users u
--    where not exists (select 1 from public.lr_agente_miembros m where m.user_id = u.id)
--    order by u.created_at desc;
