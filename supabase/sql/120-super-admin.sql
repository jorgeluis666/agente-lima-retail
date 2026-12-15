-- 120-super-admin.sql — el panel de administración de Lima Retail sobre sus propios clientes.
--
-- ── Qué es y qué no es ────────────────────────────────────────────────────────
--
-- Lo que usa Jorge Luis para dar de alta a mano, regalar días, recargar tokens, suspender o borrar
-- una cuenta. No es un permiso nuevo para los clientes: ninguna de las tablas ni de las funciones
-- de aquí se abre a `anon` ni a `authenticated`, con una sola excepción, `es_super_admin()`, que
-- solo contesta un booleano para que el panel sepa si pinta la sección.
--
-- Todo lo que cambia algo pasa por `admin-acciones` (una Edge Function que comprueba la sesión) y
-- llega aquí como `service_role`. Cada cambio y su rastro en `lr_agente_admin_logs` se escriben
-- en la misma transacción: no existe un cambio sin su anotación.
--
-- ── Lo que se decidió NO hacer, y por qué ─────────────────────────────────────
--
--   · `modelo_claude` y `rate_limit_rpm`: nada del motor las lee. Una columna que no manda en nada
--     parece un control y no lo es. Se añadirán el día que el motor las use.
--   · `ultimo_error`: ya existe, en `lr_suite_agenda_log` (nivel = 'error', con tenant_id). El
--     tablero lo lee de ahí; copiarlo a la cuenta sería tener dos verdades.
--   · `tarifa_personalizada_pen` NO va en `lr_agente_tenants`: el cliente tiene SELECT sobre su
--     fila entera, y lo que se pacta con otro cliente o con él en privado no tiene por qué verlo
--     en su navegador. Vive en `lr_agente_tenants_admin`, cerrada.
--   · La lista de super admins NO se siembra aquí: este archivo es público. Se inserta a mano.
--
-- ── Cómo se aplica ────────────────────────────────────────────────────────────
--
-- Pegándolo entero en el editor SQL del proyecto del producto (dnoifkzzmclwlrgthojn). Es
-- idempotente. Después, a mano y UNA vez, el primer super admin (ver el final del archivo).
--
-- Si alguien vuelve a pasar 100-suscripciones.sql, el disparador de las columnas del cobro vuelve
-- a las siete de entonces. Pasar este archivo después lo arregla.

begin;


-- ── 1. Las columnas comerciales ───────────────────────────────────────────────
alter table public.lr_agente_tenants
  add column if not exists fecha_inicio      timestamptz,
  add column if not exists fecha_pago        timestamptz,
  add column if not exists meses_contratados integer not null default 1,
  add column if not exists estado_servicio   text    not null default 'inactive',
  add column if not exists dias_bono         integer not null default 0;

alter table public.lr_agente_tenants drop constraint if exists lr_agente_tenants_estado_servicio_valido;
alter table public.lr_agente_tenants add constraint lr_agente_tenants_estado_servicio_valido
  check (estado_servicio in ('active', 'trial', 'past_due', 'suspended', 'inactive'));

alter table public.lr_agente_tenants drop constraint if exists lr_agente_tenants_meses_dias_validos;
alter table public.lr_agente_tenants add constraint lr_agente_tenants_meses_dias_validos
  check (meses_contratados >= 1 and dias_bono >= 0);

comment on column public.lr_agente_tenants.estado_servicio is
  'Etiqueta comercial. NO manda: lo que deja trabajar al agente son activo, plan_activo y vigente_hasta (ver lr_agente_puede_gastar). La escribe admin-acciones a la vez que esas tres.';

-- Un periodo de prueba es un plan con sus topes, no un hueco en el modelo. Se añade «prueba» a los
-- valores válidos; plan_coherente sigue exigiendo topes mayores que cero.
alter table public.lr_agente_tenants drop constraint if exists lr_agente_tenants_plan_valido;
alter table public.lr_agente_tenants add constraint lr_agente_tenants_plan_valido
  check (plan in ('sin_plan', 'prueba', 'emprendedor', 'negocio', 'escala'));

-- Las cuentas que ya existían nacieron con el valor por defecto. Que la etiqueta no mienta.
update public.lr_agente_tenants
   set estado_servicio = case
         when not activo then 'suspended'
         when plan_activo and (vigente_hasta is null or vigente_hasta > now()) then 'active'
         else 'inactive'
       end
 where estado_servicio = 'inactive';


-- ── 2. Lo que no debe ver el cliente ──────────────────────────────────────────
create table if not exists public.lr_agente_tenants_admin (
  tenant_id                uuid primary key references public.lr_agente_tenants(id) on delete cascade,
  tarifa_personalizada_pen numeric(10,2) check (tarifa_personalizada_pen is null or tarifa_personalizada_pen >= 0),
  updated_at               timestamptz not null default now()
);
comment on table public.lr_agente_tenants_admin is
  'Lo administrativo de cada cuenta que su dueño no debe leer desde el navegador. Solo service_role.';

alter table public.lr_agente_tenants_admin enable row level security;
revoke all on table public.lr_agente_tenants_admin from anon, authenticated;
grant all privileges on table public.lr_agente_tenants_admin to service_role;


-- ── 3. La bitácora de lo que hace el administrador ────────────────────────────
--
-- `tenant_id` NO es una clave foránea a propósito: al eliminar una cuenta, esta fila es lo único
-- que queda de ella, y con un `on delete cascade` se borraría justo cuando más hace falta.
create table if not exists public.lr_agente_admin_logs (
  id            uuid primary key default gen_random_uuid(),
  admin_user_id uuid,
  admin_email   text not null,
  tenant_id     uuid,
  tenant_clave  text,
  accion        text not null,
  detalle       jsonb not null default '{}'::jsonb,
  nota          text,
  created_at    timestamptz not null default now()
);

alter table public.lr_agente_admin_logs drop constraint if exists lr_agente_admin_logs_accion_valida;
alter table public.lr_agente_admin_logs add constraint lr_agente_admin_logs_accion_valida
  check (accion in ('activar_plan_manual', 'activar_trial', 'bono_dias', 'recarga_tokens',
                    'cambiar_estado', 'desvincular_whatsapp', 'eliminar_cuenta'));

create index if not exists lr_agente_admin_logs_tenant_idx
  on public.lr_agente_admin_logs (tenant_id, created_at desc);

alter table public.lr_agente_admin_logs enable row level security;
revoke all on table public.lr_agente_admin_logs from anon, authenticated;
grant all privileges on table public.lr_agente_admin_logs to service_role;


-- ── 4. Quién es super admin ───────────────────────────────────────────────────
--
-- Por `user_id`, no por correo: un correo se puede cambiar, el identificador de auth.users no. El
-- correo está para que una persona entienda la fila.
create table if not exists public.lr_agente_super_admins (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  email      text not null,
  created_at timestamptz not null default now()
);
alter table public.lr_agente_super_admins enable row level security;
revoke all on table public.lr_agente_super_admins from anon, authenticated;
grant all privileges on table public.lr_agente_super_admins to service_role;

-- Lo único de este archivo que el navegador puede llamar. Contesta sí o no, nada más: no enumera
-- a nadie y, aunque alguien la llamara mintiendo, pintar la sección no da ningún poder —cada
-- acción la vuelve a comprobar `admin-acciones`—.
create or replace function public.es_super_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $es$
  select exists (select 1 from public.lr_agente_super_admins where user_id = auth.uid())
$es$;

revoke all on function public.es_super_admin() from public, anon;
grant execute on function public.es_super_admin() to authenticated, service_role;


-- ── 5. Las columnas del cobro, ahora también las comerciales ──────────────────
--
-- Es la misma función de 100-suscripciones.sql con más columnas. Se añade también `activo`: con
-- «suspender» escribiéndolo, que un navegador pudiera tocarlo sería poder des-suspenderse.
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
    or new.activo            is distinct from old.activo
    or new.fecha_inicio      is distinct from old.fecha_inicio
    or new.fecha_pago        is distinct from old.fecha_pago
    or new.meses_contratados is distinct from old.meses_contratados
    or new.estado_servicio   is distinct from old.estado_servicio
    or new.dias_bono         is distinct from old.dias_bono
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


-- ── 6. El tablero: todas las cuentas, en una sola consulta ────────────────────
--
-- Devuelve las cuentas con lo que hace falta para pintarlas. Los KPIs (ingreso mensual, por
-- vencer…) los calcula la función, porque el precio de cada plan vive en `_compartido/planes.js` y
-- no en la base: duplicarlo aquí sería la discrepancia que ese archivo existe para evitar.
create or replace function public.lr_agente_admin_dashboard()
returns jsonb
language sql
stable
security definer
set search_path = public, auth
as $dash$
  select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]'::jsonb)
  from (
    select t.id, t.clave, t.nombre, t.activo, t.plan, t.plan_activo, t.estado_servicio,
           t.fecha_inicio, t.fecha_pago, t.vigente_hasta, t.meses_contratados, t.dias_bono,
           t.limite_leads, t.limite_tokens, t.numero_conectado, t.mp_prueba,
           (t.mp_preapproval_id is not null) as tiene_suscripcion,
           t.created_at,
           a.tarifa_personalizada_pen,
           (select u.email
              from public.lr_agente_miembros m
              join auth.users u on u.id = m.user_id
             where m.tenant_id = t.id
             order by (m.rol = 'admin') desc, m.created_at
             limit 1)                       as owner_email,
           n.phone_number_id, n.waba_id, n.numero,
           coalesce(c.tokens, 0)            as tokens_usados,
           coalesce(c.leads, 0)             as leads_usados,
           coalesce(c.costo_usd, 0)         as costo_usd,
           e.creado_at                      as error_at,
           e.evento                         as error_evento
      from public.lr_agente_tenants t
      left join public.lr_agente_tenants_admin a on a.tenant_id = t.id
      left join lateral (
        select phone_number_id, waba_id, numero
          from public.lr_agente_numeros
         where tenant_id = t.id and activo
         order by updated_at desc
         limit 1) n on true
      left join lateral (
        select tokens, leads, costo_usd
          from public.lr_agente_consumo
         where tenant_id = t.id and periodo_inicio <= now() and periodo_fin > now()
         order by periodo_inicio desc
         limit 1) c on true
      left join lateral (
        select creado_at, evento
          from public.lr_suite_agenda_log
         where tenant_id = t.id and nivel = 'error' and creado_at > now() - interval '7 days'
         order by creado_at desc
         limit 1) e on true
  ) x
$dash$;

revoke all on function public.lr_agente_admin_dashboard() from public, anon, authenticated;
grant execute on function public.lr_agente_admin_dashboard() to service_role;


-- ── 7. Las acciones: el cambio y su anotación, o ninguno de los dos ───────────
--
-- Una sola función con un `case` y no una por acción, para que el registro sea imposible de
-- olvidar: está al final, una vez, y no hay camino que lo salte.
--
-- Lo que llega en `p_payload` lo ha validado `admin-acciones` (los topes de cada plan salen de
-- `planes.js`, no del navegador). Aquí se vuelve a comprobar lo que, si saliera mal, dejaría una
-- cuenta en un estado absurdo.
create or replace function public.lr_agente_admin_aplicar(
  p_accion  text,
  p_tenant  uuid,
  p_payload jsonb,
  p_admin   uuid,
  p_email   text,
  p_nota    text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $aplicar$
declare
  t         public.lr_agente_tenants%rowtype;
  v_nota    text := nullif(btrim(coalesce(p_nota, '')), '');
  v_antes   jsonb;
  v_n       integer;
  v_meses   integer;
  v_inicio  timestamptz;
  v_vigente timestamptz;
  v_estado  text;
  v_log     text;
begin
  select * into t from public.lr_agente_tenants where id = p_tenant for update;
  if not found then
    raise exception 'La cuenta no existe.';
  end if;

  v_antes := jsonb_build_object(
    'plan', t.plan, 'plan_activo', t.plan_activo, 'activo', t.activo,
    'vigente_hasta', t.vigente_hasta, 'limite_tokens', t.limite_tokens,
    'limite_leads', t.limite_leads, 'estado_servicio', t.estado_servicio,
    'dias_bono', t.dias_bono, 'mp_prueba', t.mp_prueba, 'numero_conectado', t.numero_conectado);

  case p_accion

  when 'activar_plan_manual' then
    v_log    := 'activar_plan_manual';
    v_meses  := (p_payload ->> 'meses')::integer;
    v_inicio := coalesce((p_payload ->> 'fecha_inicio')::timestamptz, now());
    if v_meses is null or v_meses < 1 or v_meses > 36 then
      raise exception 'Los meses contratados van de 1 a 36.';
    end if;
    if (p_payload ->> 'plan') not in ('emprendedor', 'negocio', 'escala') then
      raise exception 'Ese plan no existe.';
    end if;
    v_vigente := v_inicio + make_interval(days => v_meses * 30);
    if v_vigente <= now() then
      raise exception 'Con esa fecha de inicio y esos meses el plan ya estaría vencido.';
    end if;

    update public.lr_agente_tenants set
      plan = p_payload ->> 'plan',
      plan_activo = true,
      activo = true,
      limite_leads = (p_payload ->> 'limite_leads')::integer,
      limite_tokens = (p_payload ->> 'limite_tokens')::bigint,
      vigente_hasta = v_vigente,
      fecha_inicio = v_inicio,
      fecha_pago = coalesce((p_payload ->> 'fecha_pago')::timestamptz, v_inicio),
      meses_contratados = v_meses,
      estado_servicio = 'active'
     where id = p_tenant;

    if p_payload ? 'tarifa' then
      if jsonb_typeof(p_payload -> 'tarifa') = 'null' then
        delete from public.lr_agente_tenants_admin where tenant_id = p_tenant;
      else
        insert into public.lr_agente_tenants_admin (tenant_id, tarifa_personalizada_pen)
        values (p_tenant, (p_payload ->> 'tarifa')::numeric)
        on conflict (tenant_id) do update
          set tarifa_personalizada_pen = excluded.tarifa_personalizada_pen, updated_at = now();
      end if;
    end if;

  when 'activar_trial' then
    v_log := 'activar_trial';
    v_n   := (p_payload ->> 'dias')::integer;
    if v_n is null or v_n < 1 or v_n > 60 then
      raise exception 'La prueba dura de 1 a 60 días.';
    end if;
    -- Una prueba sobre una cuenta que ya paga la rebajaría a 300 000 tokens sin avisar.
    if t.plan_activo and t.mp_preapproval_id is not null and t.plan <> 'prueba'
       and (t.vigente_hasta is null or t.vigente_hasta > now()) then
      raise exception 'Esa cuenta ya tiene una suscripción pagando: una prueba la dejaría peor que ahora.';
    end if;

    update public.lr_agente_tenants set
      plan = 'prueba',
      plan_activo = true,
      activo = true,
      limite_leads = coalesce((p_payload ->> 'limite_leads')::integer, 20),
      limite_tokens = coalesce((p_payload ->> 'limite_tokens')::bigint, 300000),
      vigente_hasta = now() + make_interval(days => v_n),
      fecha_inicio = now(),
      meses_contratados = 1,
      estado_servicio = 'trial'
     where id = p_tenant;

  when 'bono_dias' then
    v_log := 'bono_dias';
    v_n   := (p_payload ->> 'dias')::integer;
    if v_nota is null then
      raise exception 'Regalar días exige una nota: queda en la bitácora.';
    end if;
    if v_n is null or v_n < 1 or v_n > 365 then
      raise exception 'El bono va de 1 a 365 días.';
    end if;
    if not t.plan_activo then
      raise exception 'Esa cuenta no tiene plan activo: activa un plan o una prueba primero.';
    end if;

    update public.lr_agente_tenants set
      dias_bono = dias_bono + v_n,
      vigente_hasta = greatest(coalesce(vigente_hasta, now()), now()) + make_interval(days => v_n)
     where id = p_tenant;

  when 'recarga_tokens' then
    v_log := 'recarga_tokens';
    v_n   := null;
    if (p_payload ->> 'tokens')::bigint is null or (p_payload ->> 'tokens')::bigint < 1 then
      raise exception 'La recarga tiene que ser de al menos 1 token.';
    end if;
    if not t.plan_activo then
      raise exception 'Esa cuenta no tiene plan activo: la recarga se perdería.';
    end if;
    update public.lr_agente_tenants
       set limite_tokens = limite_tokens + (p_payload ->> 'tokens')::bigint
     where id = p_tenant;

  when 'cambiar_estado' then
    v_log := 'cambiar_estado';
    v_estado := p_payload ->> 'estado';
    if v_estado is not null then
      if v_estado = 'suspended' then
        if v_nota is null then
          raise exception 'Suspender exige una nota: queda en la bitácora.';
        end if;
        update public.lr_agente_tenants set activo = false, estado_servicio = 'suspended' where id = p_tenant;
      elsif v_estado = 'active' then
        -- «Activa» solo si de verdad lo está. Si no, la etiqueta mentiría y nada más.
        if not (t.plan_activo and (t.vigente_hasta is null or t.vigente_hasta > now())) then
          raise exception 'Esa cuenta no tiene un plan vigente: actívale un plan o una prueba.';
        end if;
        update public.lr_agente_tenants
           set activo = true,
               estado_servicio = case when t.plan = 'prueba' then 'trial' else 'active' end
         where id = p_tenant;
      elsif v_estado = 'past_due' then
        update public.lr_agente_tenants set estado_servicio = 'past_due' where id = p_tenant;
      else
        raise exception 'Estado desconocido: %', v_estado;
      end if;
    end if;
    if p_payload ? 'mp_prueba' then
      update public.lr_agente_tenants
         set mp_prueba = (p_payload ->> 'mp_prueba')::boolean
       where id = p_tenant;
    end if;

  when 'desvincular_whatsapp' then
    v_log := 'desvincular_whatsapp';
    if v_nota is null then
      raise exception 'Desvincular el número exige una nota: queda en la bitácora.';
    end if;
    -- Lo mismo que hace el botón «Desconectar» del cliente. El token se borra, no se guarda.
    update public.lr_agente_numeros
       set activo = false, token = null, updated_at = now()
     where tenant_id = p_tenant;
    update public.lr_agente_tenants set numero_conectado = false where id = p_tenant;

  else
    raise exception 'Acción desconocida: %', p_accion;
  end case;

  insert into public.lr_agente_admin_logs
    (admin_user_id, admin_email, tenant_id, tenant_clave, accion, detalle, nota)
  values
    (p_admin, p_email, p_tenant, t.clave, v_log,
     jsonb_build_object('payload', coalesce(p_payload, '{}'::jsonb) - 'token', 'antes', v_antes),
     v_nota);

  select * into t from public.lr_agente_tenants where id = p_tenant;
  return jsonb_build_object(
    'ok', true, 'plan', t.plan, 'plan_activo', t.plan_activo, 'activo', t.activo,
    'estado_servicio', t.estado_servicio, 'vigente_hasta', t.vigente_hasta,
    'limite_tokens', t.limite_tokens, 'dias_bono', t.dias_bono);
end $aplicar$;

revoke all on function public.lr_agente_admin_aplicar(text, uuid, jsonb, uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.lr_agente_admin_aplicar(text, uuid, jsonb, uuid, text, text)
  to service_role;


-- ── 8. Eliminar una cuenta entera ─────────────────────────────────────────────
--
-- Recorre las tablas con `tenant_id` en vez de confiar en que cada clave foránea sea un cascade:
-- una tabla que se añada mañana queda cubierta sin tocar esto. Devuelve los usuarios que SOLO
-- pertenecían a esta cuenta, que borra después `admin-acciones` con la API de auth (el único
-- sitio desde el que se borra un usuario como es debido).
--
-- Se niega a: borrar `lima-retail`, y borrar una cuenta donde haya un super admin.
create or replace function public.lr_agente_admin_borrar(
  p_tenant uuid,
  p_admin  uuid,
  p_email  text,
  p_nota   text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $borrar$
declare
  t         public.lr_agente_tenants%rowtype;
  v_nota    text := nullif(btrim(coalesce(p_nota, '')), '');
  v_usuarios jsonb;
  v_conteo  jsonb := '{}'::jsonb;
  c         record;
  v_n       bigint;
begin
  select * into t from public.lr_agente_tenants where id = p_tenant for update;
  if not found then
    raise exception 'La cuenta no existe.';
  end if;
  if t.clave = 'lima-retail' then
    raise exception 'lima-retail no se elimina: es el cliente cero.';
  end if;
  if exists (select 1 from public.lr_agente_miembros m
               join public.lr_agente_super_admins s on s.user_id = m.user_id
              where m.tenant_id = p_tenant) then
    raise exception 'En esa cuenta hay un super admin: no se elimina.';
  end if;
  if v_nota is null then
    raise exception 'Eliminar una cuenta exige una nota: queda en la bitácora.';
  end if;

  -- Quién se queda sin cuenta. Los que también son miembros de otra no se tocan.
  select coalesce(jsonb_agg(m.user_id), '[]'::jsonb) into v_usuarios
    from public.lr_agente_miembros m
   where m.tenant_id = p_tenant
     and not exists (select 1 from public.lr_agente_miembros o
                      where o.user_id = m.user_id and o.tenant_id <> p_tenant);

  -- Primero la anotación: si algo de lo de abajo falla, todo se deshace, anotación incluida.
  insert into public.lr_agente_admin_logs
    (admin_user_id, admin_email, tenant_id, tenant_clave, accion, detalle, nota)
  values
    (p_admin, p_email, p_tenant, t.clave, 'eliminar_cuenta',
     jsonb_build_object('nombre', t.nombre, 'plan', t.plan, 'usuarios', v_usuarios), v_nota);

  for c in
    select cl.table_name
      from information_schema.columns cl
      join information_schema.tables tb
        on tb.table_schema = cl.table_schema and tb.table_name = cl.table_name
     where cl.table_schema = 'public' and tb.table_type = 'BASE TABLE'
       and cl.column_name = 'tenant_id'
       and cl.table_name not in ('lr_agente_tenants', 'lr_agente_admin_logs')
  loop
    execute format('delete from public.%I where tenant_id = $1', c.table_name) using p_tenant;
    get diagnostics v_n = row_count;
    if v_n > 0 then
      v_conteo := v_conteo || jsonb_build_object(c.table_name, v_n);
    end if;
  end loop;

  -- La agenda cuelga de la clave y no del identificador (ver lr_agente_crear_mi_cuenta).
  if to_regclass('public.lr_suite_agenda_config') is not null then
    execute 'delete from public.lr_suite_agenda_config where app_id = $1' using t.clave;
  end if;

  delete from public.lr_agente_tenants where id = p_tenant;

  return jsonb_build_object('ok', true, 'clave', t.clave, 'usuarios', v_usuarios, 'filas', v_conteo);
end $borrar$;

revoke all on function public.lr_agente_admin_borrar(uuid, uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.lr_agente_admin_borrar(uuid, uuid, text, text) to service_role;


-- ── 9. Que se note si algo no quedó ───────────────────────────────────────────
do $comprobar$
declare
  v_abiertas text;
  v_cuerpo   text;
  v_col      text;
  v_faltan   text := '';
  v_fn       text;
begin
  select string_agg(distinct table_name, ', ') into v_abiertas
    from information_schema.role_table_grants
   where table_schema = 'public'
     and table_name in ('lr_agente_tenants_admin', 'lr_agente_admin_logs', 'lr_agente_super_admins')
     and grantee in ('anon', 'authenticated');
  if v_abiertas is not null then
    raise exception 'Estas tablas están al alcance del navegador: %', v_abiertas;
  end if;

  foreach v_fn in array array['lr_agente_admin_dashboard', 'lr_agente_admin_aplicar', 'lr_agente_admin_borrar'] loop
    if exists (
      select 1 from information_schema.role_routine_grants
       where routine_schema = 'public' and routine_name = v_fn
         and grantee in ('anon', 'authenticated', 'PUBLIC')) then
      raise exception '% está al alcance del navegador.', v_fn;
    end if;
  end loop;

  if not exists (
    select 1 from information_schema.role_routine_grants
     where routine_schema = 'public' and routine_name = 'es_super_admin' and grantee = 'authenticated') then
    raise exception 'es_super_admin() no se puede llamar desde el panel.';
  end if;

  select pg_get_functiondef(p.oid) into v_cuerpo
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'lr_agente_cobro_solo_del_servidor';

  foreach v_col in array array[
    'plan', 'plan_activo', 'limite_leads', 'limite_tokens', 'vigente_hasta', 'mp_preapproval_id',
    'mp_prueba', 'activo', 'fecha_inicio', 'fecha_pago', 'meses_contratados', 'estado_servicio', 'dias_bono'
  ] loop
    if position('new.' || v_col in v_cuerpo) = 0 then
      v_faltan := v_faltan || v_col || ' ';
    end if;
  end loop;
  if v_faltan <> '' then
    raise exception 'El disparador del cobro no vigila: %', v_faltan;
  end if;

  raise notice 'Super admin: tablas cerradas, funciones solo del servidor y disparador al día.';
end $comprobar$;

commit;


-- ── Después de aplicarlo: el primer super admin (a mano, UNA vez, NO en este archivo) ──────────
--
--   insert into public.lr_agente_super_admins (user_id, email)
--   select id, email from auth.users where lower(email) = lower('EL_CORREO_DE_JORGE');
--
-- Y para comprobar que quedó:
--
--   select user_id, email from public.lr_agente_super_admins;
