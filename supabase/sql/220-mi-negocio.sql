-- ═══════════════════════════════════════════════════════
-- 220 · Mi negocio: asistente privado del dueño (panel web y WhatsApp personal)
--
-- Aditivo e idempotente. Depende de 180, 190 y 210. Todo lo que escribe es del servidor
-- (service_role); el navegador solo lee lo suyo por RLS.
--
-- Idea central: el modelo PROPONE, la base APLICA. El asistente nunca escribe precios ni ventas:
-- crea una propuesta numerada («Confirmar 42») y solo cuando el dueño la confirma, una función de
-- la base la aplica de una vez, bajo bloqueo, repitiendo todas las comprobaciones.
--
-- Reversión al final, comentada: no borra productos ni pedidos.
-- ═══════════════════════════════════════════════════════

begin;

do $guarda$ begin
  if to_regclass('public.lr_agente_pedidos') is null then raise exception 'Falta 180-ecommerce.sql.'; end if;
  if to_regprocedure('public.lr_agente_reservar_tokens(uuid, integer)') is null then raise exception 'Falta 190-catalogo.sql.'; end if;
  if to_regprocedure('public.lr_agente_confirmar_pedido_calc(uuid, uuid, uuid, numeric, text, text)') is null then
    raise exception 'Falta 210-pedidos.sql.';
  end if;
end $guarda$;

-- ── 1. Vínculos del WhatsApp personal con un negocio ───
-- Guarda el teléfono Y el identificador de usuario de Meta: los avisos pueden traer solo uno de los dos.
create table if not exists public.lr_agente_admin_canales (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.lr_agente_tenants(id) on delete cascade,
  user_id uuid not null,
  wa_id text,
  bsuid text,
  estado text not null default 'activo' check (estado in ('activo', 'revocado')),
  vinculado_at timestamptz not null default now(),
  revocado_at timestamptz,
  revocado_motivo text,
  check (wa_id is not null or bsuid is not null)
);
create unique index if not exists lr_agente_admin_canales_ux
  on public.lr_agente_admin_canales (tenant_id, user_id, coalesce(wa_id, ''), coalesce(bsuid, ''))
  where estado = 'activo';
create index if not exists lr_agente_admin_canales_wa_ix on public.lr_agente_admin_canales (wa_id) where estado = 'activo';
create index if not exists lr_agente_admin_canales_bsuid_ix on public.lr_agente_admin_canales (bsuid) where estado = 'activo';

-- El negocio con el que está hablando cada WhatsApp ahora («Cambiar de negocio»).
create table if not exists public.lr_agente_admin_sesion (
  llave text primary key,                       -- wa_id o bsuid
  canal_id uuid not null references public.lr_agente_admin_canales(id) on delete cascade,
  actualizado_at timestamptz not null default now()
);

-- ── 2. Códigos de vinculación (solo el hash) y freno por identidad ──
create table if not exists public.lr_agente_admin_otp (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.lr_agente_tenants(id) on delete cascade,
  user_id uuid not null,
  codigo_hash text not null,
  expira_at timestamptz not null default now() + interval '10 minutes',
  consumido_at timestamptz,
  creado_at timestamptz not null default now()
);
create index if not exists lr_agente_admin_otp_user_ix on public.lr_agente_admin_otp (tenant_id, user_id, creado_at desc);
create index if not exists lr_agente_admin_otp_hash_ix on public.lr_agente_admin_otp (codigo_hash) where consumido_at is null;

-- Fallos por WhatsApp (no por código): 3 fallos seguidos bloquean 15 minutos a ese teléfono.
create table if not exists public.lr_agente_admin_otp_fallos (
  llave text primary key,
  fallos integer not null default 0,
  bloqueado_hasta timestamptz,
  actualizado_at timestamptz not null default now()
);

-- ── 3. Hilo de la conversación privada (sin audios) ────
create table if not exists public.lr_agente_admin_hilo (
  id bigint generated always as identity primary key,
  tenant_id uuid not null references public.lr_agente_tenants(id) on delete cascade,
  user_id uuid not null,
  canal text not null check (canal in ('web', 'whatsapp')),
  rol text not null check (rol in ('usuario', 'asistente')),
  texto text not null check (length(texto) <= 4000),
  origen_voz boolean not null default false,    -- el texto salió de una nota de voz; el audio NO se guarda
  wa_message_id text,
  creado_at timestamptz not null default now()
);
create unique index if not exists lr_agente_admin_hilo_wa_ux
  on public.lr_agente_admin_hilo (tenant_id, wa_message_id) where wa_message_id is not null;
create index if not exists lr_agente_admin_hilo_ix on public.lr_agente_admin_hilo (tenant_id, user_id, id desc);

-- ── 4. Propuestas numeradas por negocio («Confirmar 42») ──
create table if not exists public.lr_agente_admin_contador (
  tenant_id uuid primary key references public.lr_agente_tenants(id) on delete cascade,
  ultimo integer not null default 0
);
create table if not exists public.lr_agente_admin_propuestas (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.lr_agente_tenants(id) on delete cascade,
  numero integer not null,
  user_id uuid not null,
  tipo text not null check (tipo in ('oferta_masiva', 'venta')),
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  estado text not null default 'propuesta'
    check (estado in ('propuesta', 'confirmada', 'invalidada', 'vencida', 'cancelada')),
  reemplaza integer,
  resultado jsonb,
  expira_at timestamptz not null default now() + interval '30 minutes',
  creado_at timestamptz not null default now(),
  confirmada_at timestamptz,
  unique (tenant_id, numero)
);

-- ── 5. RLS: el navegador solo lee lo suyo ─────────────
do $rls$
declare t text;
begin
  foreach t in array array['lr_agente_admin_canales', 'lr_agente_admin_sesion', 'lr_agente_admin_otp',
                           'lr_agente_admin_otp_fallos', 'lr_agente_admin_hilo', 'lr_agente_admin_contador',
                           'lr_agente_admin_propuestas'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $rls$;

grant select on public.lr_agente_admin_hilo, public.lr_agente_admin_propuestas, public.lr_agente_admin_canales to authenticated;
drop policy if exists "admin_hilo lee" on public.lr_agente_admin_hilo;
create policy "admin_hilo lee" on public.lr_agente_admin_hilo for select to authenticated
  using (user_id = auth.uid() and tenant_id in (select public.lr_agente_mis_tenants()));
drop policy if exists "admin_propuestas lee" on public.lr_agente_admin_propuestas;
create policy "admin_propuestas lee" on public.lr_agente_admin_propuestas for select to authenticated
  using (user_id = auth.uid() and tenant_id in (select public.lr_agente_mis_tenants()));
drop policy if exists "admin_canales lee" on public.lr_agente_admin_canales;
create policy "admin_canales lee" on public.lr_agente_admin_canales for select to authenticated
  using (user_id = auth.uid() and tenant_id in (select public.lr_agente_mis_tenants()));
-- otp, otp_fallos, sesion y contador: sin política = cerradas al navegador.

-- ── 6. Crear un código (invalida los anteriores; máx. 3 por hora) ──
create or replace function public.lr_agente_admin_otp_crear(p_tenant uuid, p_usuario uuid, p_hash text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if not exists (select 1 from public.lr_agente_miembros
                  where tenant_id = p_tenant and user_id = p_usuario and rol in ('admin', 'agencia')) then
    return jsonb_build_object('ok', false, 'motivo', 'sin_permiso');
  end if;
  if coalesce(p_hash, '') = '' then raise exception 'Falta el código'; end if;
  if (select count(*) from public.lr_agente_admin_otp
       where tenant_id = p_tenant and user_id = p_usuario and creado_at > now() - interval '1 hour') >= 3 then
    return jsonb_build_object('ok', false, 'motivo', 'demasiados_codigos');
  end if;
  update public.lr_agente_admin_otp set consumido_at = now()
   where tenant_id = p_tenant and user_id = p_usuario and consumido_at is null;
  insert into public.lr_agente_admin_otp (tenant_id, user_id, codigo_hash) values (p_tenant, p_usuario, p_hash)
  returning id into v_id;
  return jsonb_build_object('ok', true, 'id', v_id);
end $$;

-- ── 7. Verificar el código que el dueño escribió en WhatsApp ──
-- El freno es por teléfono: tres fallos seguidos y ese teléfono espera 15 minutos, acierte o no.
create or replace function public.lr_agente_admin_otp_verificar(p_hash text, p_wa_id text, p_bsuid text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v public.lr_agente_admin_otp; v_canal uuid; v_llave text; f public.lr_agente_admin_otp_fallos;
begin
  v_llave := coalesce(p_wa_id, p_bsuid);
  if v_llave is null then return jsonb_build_object('ok', false, 'motivo', 'sin_identidad'); end if;

  insert into public.lr_agente_admin_otp_fallos (llave) values (v_llave) on conflict (llave) do nothing;
  select * into f from public.lr_agente_admin_otp_fallos where llave = v_llave for update;
  if f.bloqueado_hasta is not null and f.bloqueado_hasta > now() then
    return jsonb_build_object('ok', false, 'motivo', 'bloqueado');
  end if;

  select * into v from public.lr_agente_admin_otp
   where codigo_hash = p_hash and consumido_at is null and expira_at > now()
   order by creado_at desc limit 1 for update;
  if not found then
    update public.lr_agente_admin_otp_fallos
       set fallos = case when fallos + 1 >= 3 then 0 else fallos + 1 end,
           bloqueado_hasta = case when fallos + 1 >= 3 then now() + interval '15 minutes' else null end,
           actualizado_at = now()
     where llave = v_llave;
    return jsonb_build_object('ok', false, 'motivo', 'codigo_invalido');
  end if;
  if not exists (select 1 from public.lr_agente_miembros
                  where tenant_id = v.tenant_id and user_id = v.user_id and rol in ('admin', 'agencia')) then
    return jsonb_build_object('ok', false, 'motivo', 'sin_permiso');
  end if;

  update public.lr_agente_admin_otp set consumido_at = now() where id = v.id;
  update public.lr_agente_admin_otp_fallos set fallos = 0, bloqueado_hasta = null, actualizado_at = now() where llave = v_llave;
  select id into v_canal from public.lr_agente_admin_canales
   where tenant_id = v.tenant_id and user_id = v.user_id and estado = 'activo'
     and coalesce(wa_id, '') = coalesce(p_wa_id, '') and coalesce(bsuid, '') = coalesce(p_bsuid, '');
  if v_canal is null then
    insert into public.lr_agente_admin_canales (tenant_id, user_id, wa_id, bsuid)
    values (v.tenant_id, v.user_id, p_wa_id, p_bsuid) returning id into v_canal;
  end if;
  insert into public.lr_agente_admin_sesion (llave, canal_id) values (v_llave, v_canal)
  on conflict (llave) do update set canal_id = excluded.canal_id, actualizado_at = now();
  return jsonb_build_object('ok', true, 'tenant_id', v.tenant_id, 'user_id', v.user_id);
end $$;

-- ── 8. Revocar ────────────────────────────────────────
create or replace function public.lr_agente_admin_revocar(p_tenant uuid, p_usuario uuid, p_motivo text)
returns integer language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  delete from public.lr_agente_admin_sesion s
   where s.canal_id in (select id from public.lr_agente_admin_canales
                         where tenant_id = p_tenant and user_id = p_usuario and estado = 'activo');
  update public.lr_agente_admin_canales
     set estado = 'revocado', revocado_at = now(), revocado_motivo = left(coalesce(p_motivo, 'manual'), 120)
   where tenant_id = p_tenant and user_id = p_usuario and estado = 'activo';
  get diagnostics n = row_count;
  return n;
end $$;

-- Si quitan al usuario del negocio, sus vínculos mueren solos.
create or replace function public.lr_agente_admin_al_quitar_miembro()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public.lr_agente_admin_revocar(old.tenant_id, old.user_id, 'quitado_del_negocio');
  return old;
end $$;
drop trigger if exists lr_agente_admin_quitar_t on public.lr_agente_miembros;
create trigger lr_agente_admin_quitar_t after delete on public.lr_agente_miembros
  for each row execute function public.lr_agente_admin_al_quitar_miembro();

-- ── 9. Proponer: asigna el número y deja sin efecto la propuesta que sustituye ──
create or replace function public.lr_agente_admin_proponer(
  p_tenant uuid, p_usuario uuid, p_tipo text, p_payload jsonb, p_reemplaza integer default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_n integer;
begin
  if not exists (select 1 from public.lr_agente_miembros
                  where tenant_id = p_tenant and user_id = p_usuario and rol in ('admin', 'agencia')) then
    return jsonb_build_object('ok', false, 'motivo', 'sin_permiso');
  end if;
  insert into public.lr_agente_admin_contador (tenant_id, ultimo) values (p_tenant, 1)
  on conflict (tenant_id) do update set ultimo = public.lr_agente_admin_contador.ultimo + 1
  returning ultimo into v_n;
  if p_reemplaza is not null then
    update public.lr_agente_admin_propuestas set estado = 'invalidada'
     where tenant_id = p_tenant and numero = p_reemplaza and estado = 'propuesta';
  end if;
  insert into public.lr_agente_admin_propuestas (tenant_id, numero, user_id, tipo, payload, reemplaza)
  values (p_tenant, v_n, p_usuario, p_tipo, p_payload, p_reemplaza);
  return jsonb_build_object('ok', true, 'numero', v_n);
end $$;

-- Cancelar lo que sigue pendiente («déjalo»).
create or replace function public.lr_agente_admin_cancelar(p_tenant uuid, p_usuario uuid, p_numero integer)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  update public.lr_agente_admin_propuestas set estado = 'cancelada'
   where tenant_id = p_tenant and numero = p_numero and user_id = p_usuario and estado = 'propuesta';
  return jsonb_build_object('ok', found);
end $$;

-- ── 10. Confirmar («Confirmar 42»): atómica e idempotente ──
-- oferta_masiva  payload: {items: [{producto_id, oferta}]}
-- venta          payload: {items: [{producto_id, cantidad, precio}], metodo}
--   «precio» es lo que el dueño dijo que cobró por unidad. La base compara con el precio de catálogo
--   y la diferencia entra como DESCUENTO: así la venta conserva la línea al precio de catálogo y el
--   total sale exacto. Un precio mayor al de catálogo no se acepta (se ajusta en Resultados de Venta).
create or replace function public.lr_agente_admin_confirmar(p_tenant uuid, p_usuario uuid, p_numero integer)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  p public.lr_agente_admin_propuestas; it jsonb; v_res jsonb; v_ped uuid; n integer := 0;
  v_sub numeric; v_acordado numeric; v_clave text;
begin
  if not exists (select 1 from public.lr_agente_miembros
                  where tenant_id = p_tenant and user_id = p_usuario and rol in ('admin', 'agencia')) then
    return jsonb_build_object('ok', false, 'motivo', 'sin_permiso');
  end if;
  select * into p from public.lr_agente_admin_propuestas
   where tenant_id = p_tenant and numero = p_numero for update;
  if not found then return jsonb_build_object('ok', false, 'motivo', 'no_existe'); end if;
  if p.estado = 'confirmada' then
    return jsonb_build_object('ok', true, 'repetida', true, 'resultado', p.resultado);
  end if;
  if p.estado <> 'propuesta' then return jsonb_build_object('ok', false, 'motivo', p.estado); end if;
  if p.expira_at <= now() then
    update public.lr_agente_admin_propuestas set estado = 'vencida' where id = p.id;
    return jsonb_build_object('ok', false, 'motivo', 'vencida');
  end if;

  if p.tipo = 'oferta_masiva' then
    for it in select * from jsonb_array_elements(p.payload->'items') loop
      update public.lr_agente_productos
         set precio_oferta_pen = (it->>'oferta')::numeric, updated_at = now()
       where id = (it->>'producto_id')::uuid and tenant_id = p_tenant
         and activo and archivado_at is null
         and (it->>'oferta')::numeric < precio_pen
         and (precio_oferta_pen is null or precio_oferta_pen > (it->>'oferta')::numeric);
      if found then n := n + 1; end if;
    end loop;
    v_res := jsonb_build_object('aplicados', n, 'solicitados', jsonb_array_length(p.payload->'items'));

  elsif p.tipo = 'venta' then
    v_clave := 'admin-' || p.id::text;
    v_ped := public.lr_agente_crear_pedido_manual(p_tenant, p_usuario, p.payload->'items', v_clave);
    select coalesce(sum(cantidad * precio_unitario_pen), 0) into v_sub
      from public.lr_agente_pedido_lineas where pedido_id = v_ped and tenant_id = p_tenant;
    select coalesce(sum((i->>'cantidad')::int * (i->>'precio')::numeric), 0) into v_acordado
      from jsonb_array_elements(p.payload->'items') i;
    if v_acordado > v_sub then
      raise exception 'El precio que dijiste supera el de tu catálogo; ajústalo en Resultados de Venta.';
    end if;
    v_res := public.lr_agente_confirmar_pedido_calc(
      p_tenant, v_ped, p_usuario, round(v_sub - v_acordado, 2), p.payload->>'metodo', v_clave);
  else
    return jsonb_build_object('ok', false, 'motivo', 'tipo_desconocido');
  end if;

  update public.lr_agente_admin_propuestas
     set estado = 'confirmada', resultado = v_res, confirmada_at = now() where id = p.id;
  return jsonb_build_object('ok', true, 'resultado', v_res);
end $$;

do $perm$
declare f text;
begin
  foreach f in array array[
    'lr_agente_admin_otp_crear(uuid, uuid, text)',
    'lr_agente_admin_otp_verificar(text, text, text)',
    'lr_agente_admin_revocar(uuid, uuid, text)',
    'lr_agente_admin_proponer(uuid, uuid, text, jsonb, integer)',
    'lr_agente_admin_cancelar(uuid, uuid, integer)',
    'lr_agente_admin_confirmar(uuid, uuid, integer)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $perm$;

do $comprobar$ begin
  if has_function_privilege('authenticated', 'public.lr_agente_admin_confirmar(uuid,uuid,integer)', 'execute')
     or has_function_privilege('authenticated', 'public.lr_agente_admin_proponer(uuid,uuid,text,jsonb,integer)', 'execute')
     or has_function_privilege('authenticated', 'public.lr_agente_admin_otp_verificar(text,text,text)', 'execute') then
    raise exception 'authenticated puede tocar el asistente privado.';
  end if;
  if has_table_privilege('authenticated', 'public.lr_agente_admin_otp', 'select')
     or has_table_privilege('authenticated', 'public.lr_agente_admin_sesion', 'select') then
    raise exception 'authenticated puede leer códigos o sesiones.';
  end if;
  raise notice 'Mi negocio listo: el modelo propone y solo la base aplica.';
end $comprobar$;

commit;

-- ═══ Reversión (no borra productos ni pedidos) ═══
-- begin;
--   drop trigger if exists lr_agente_admin_quitar_t on public.lr_agente_miembros;
--   drop function if exists public.lr_agente_admin_al_quitar_miembro();
--   drop function if exists public.lr_agente_admin_confirmar(uuid, uuid, integer);
--   drop function if exists public.lr_agente_admin_cancelar(uuid, uuid, integer);
--   drop function if exists public.lr_agente_admin_proponer(uuid, uuid, text, jsonb, integer);
--   drop function if exists public.lr_agente_admin_revocar(uuid, uuid, text);
--   drop function if exists public.lr_agente_admin_otp_verificar(text, text, text);
--   drop function if exists public.lr_agente_admin_otp_crear(uuid, uuid, text);
--   drop table if exists public.lr_agente_admin_propuestas, public.lr_agente_admin_contador,
--     public.lr_agente_admin_hilo, public.lr_agente_admin_otp_fallos, public.lr_agente_admin_otp,
--     public.lr_agente_admin_sesion, public.lr_agente_admin_canales;
-- commit;
