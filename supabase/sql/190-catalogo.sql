-- ═══════════════════════════════════════════════════════
-- Comercio por WhatsApp · Entrega 2: catálogo (Mis Productos)
--
-- Aditivo. Depende de 180-ecommerce.sql y 140-ventas.sql. Todo lo que escribe es del servidor
-- (service_role); el navegador sigue solo leyendo por RLS.
--
-- Quién edita el catálogo: 'admin' y 'agencia'. Un 'miembro' lo ve y nada más.
-- Reversión al final, comentada: no borra productos ni fotos.
-- ═══════════════════════════════════════════════════════

begin;

do $guarda$ begin
  if to_regclass('public.lr_agente_productos') is null then
    raise exception 'Falta 180-ecommerce.sql.';
  end if;
  if to_regclass('public.lr_agente_reservas') is null then
    raise exception 'Falta 140-ventas.sql.';
  end if;
end $guarda$;

-- ── 1. Reservar margen de tokens SIN contar un lead ────
-- Igual que lr_agente_abrir_atencion en lo que importa (el saldo y las reservas vivas, con el
-- contador bloqueado), pero sin apuntar leads: el dueño que carga su catálogo no es un lead.
create or replace function public.lr_agente_reservar_tokens(p_tenant uuid, p_monto integer)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_t public.lr_agente_tenants; v_ini timestamptz; v_fin timestamptz;
  v_usado bigint; v_res bigint; v_id uuid;
begin
  if p_monto is null or p_monto <= 0 or p_monto > 50000 then
    raise exception 'Monto de reserva no válido';
  end if;
  select * into v_t from public.lr_agente_tenants where id = p_tenant;
  if not found then return jsonb_build_object('ok', false, 'motivo', 'sin_cuenta'); end if;
  if not v_t.activo or not v_t.plan_activo then
    return jsonb_build_object('ok', false, 'motivo', 'plan_inactivo');
  end if;
  if v_t.vigente_hasta is null or v_t.vigente_hasta <= now() then
    return jsonb_build_object('ok', false, 'motivo', 'plan_vencido');
  end if;
  v_ini := public.lr_agente_ciclo_inicio(v_t.vigente_hasta);
  v_fin := v_ini + interval '30 days';
  insert into public.lr_agente_consumo (tenant_id, periodo_inicio, periodo_fin)
  values (p_tenant, v_ini, v_fin) on conflict (tenant_id, periodo_inicio) do nothing;
  select c.tokens into v_usado from public.lr_agente_consumo c
   where c.tenant_id = p_tenant and c.periodo_inicio = v_ini for update;
  delete from public.lr_agente_reservas where tenant_id = p_tenant and creado_at < now() - interval '10 minutes';
  select coalesce(sum(tokens), 0) into v_res from public.lr_agente_reservas
   where tenant_id = p_tenant and creado_at >= now() - interval '2 minutes';
  if v_t.limite_tokens - coalesce(v_usado, 0) - v_res < p_monto then
    return jsonb_build_object('ok', false, 'motivo', 'sin_tokens');
  end if;
  insert into public.lr_agente_reservas (tenant_id, tokens) values (p_tenant, p_monto) returning id into v_id;
  return jsonb_build_object('ok', true, 'reserva_id', v_id);
end $$;
revoke all on function public.lr_agente_reservar_tokens(uuid, integer) from public, anon, authenticated;
grant execute on function public.lr_agente_reservar_tokens(uuid, integer) to service_role;

-- ── 2. Guardar un producto (crear o editar), solo servidor ─
-- p_datos: {nombre, descripcion, precio, oferta, atributos, fotos[]}. El servidor ya lo validó; la
-- base vuelve a comprobar lo que es suyo: rol, negocio de cada foto, y los CHECK de la tabla.
-- Crear es idempotente por p_clave: dos toques seguidos devuelven el mismo producto.
create or replace function public.lr_agente_guardar_producto(
  p_tenant uuid, p_usuario uuid, p_clave text, p_id uuid, p_datos jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_fotos text[];
begin
  if not exists (select 1 from public.lr_agente_miembros
                  where tenant_id = p_tenant and user_id = p_usuario and rol in ('admin', 'agencia')) then
    raise exception 'Sin permiso para guardar productos';
  end if;
  v_fotos := array(select jsonb_array_elements_text(coalesce(p_datos->'fotos', '[]'::jsonb)));
  if exists (select 1 from unnest(v_fotos) f where f not like p_tenant::text || '/%' or f like '%..%') then
    raise exception 'Una foto no es de este negocio';
  end if;

  if p_id is null then
    if coalesce(p_clave, '') = '' then raise exception 'Falta la clave de creación'; end if;
    insert into public.lr_agente_productos (tenant_id, nombre, descripcion_comercial, precio_pen,
      precio_oferta_pen, atributos, fotos, clave_creacion)
    values (p_tenant, p_datos->>'nombre', nullif(p_datos->>'descripcion', ''), (p_datos->>'precio')::numeric,
      nullif(p_datos->>'oferta', '')::numeric, coalesce(p_datos->'atributos', '{}'::jsonb), v_fotos, p_clave)
    on conflict (tenant_id, clave_creacion) where clave_creacion is not null do nothing
    returning id into v_id;
    if v_id is null then
      select id into v_id from public.lr_agente_productos
       where tenant_id = p_tenant and clave_creacion = p_clave;
    end if;
  else
    update public.lr_agente_productos
       set nombre = p_datos->>'nombre',
           descripcion_comercial = nullif(p_datos->>'descripcion', ''),
           precio_pen = (p_datos->>'precio')::numeric,
           precio_oferta_pen = nullif(p_datos->>'oferta', '')::numeric,
           atributos = coalesce(p_datos->'atributos', '{}'::jsonb),
           fotos = v_fotos, updated_at = now()
     where id = p_id and tenant_id = p_tenant and archivado_at is null
     returning id into v_id;
    if v_id is null then raise exception 'El producto no existe'; end if;
  end if;
  return v_id;
end $$;
revoke all on function public.lr_agente_guardar_producto(uuid, uuid, text, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.lr_agente_guardar_producto(uuid, uuid, text, uuid, jsonb) to service_role;

-- ── 3. En venta / Agotado, y archivar ──────────────────
create or replace function public.lr_agente_producto_estado(
  p_tenant uuid, p_usuario uuid, p_id uuid, p_activo boolean)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.lr_agente_miembros
                  where tenant_id = p_tenant and user_id = p_usuario and rol in ('admin', 'agencia')) then
    raise exception 'Sin permiso para cambiar productos';
  end if;
  update public.lr_agente_productos set activo = p_activo, updated_at = now()
   where id = p_id and tenant_id = p_tenant and archivado_at is null;
  if not found then raise exception 'El producto no existe'; end if;
  return p_activo;
end $$;
revoke all on function public.lr_agente_producto_estado(uuid, uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.lr_agente_producto_estado(uuid, uuid, uuid, boolean) to service_role;

-- Archivar conserva el historial: el producto sale del catálogo y del agente, no de los pedidos.
create or replace function public.lr_agente_producto_archivar(p_tenant uuid, p_usuario uuid, p_id uuid, p_deshacer boolean)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.lr_agente_miembros
                  where tenant_id = p_tenant and user_id = p_usuario and rol in ('admin', 'agencia')) then
    raise exception 'Sin permiso para eliminar productos';
  end if;
  update public.lr_agente_productos
     set archivado_at = case when p_deshacer then null else coalesce(archivado_at, now()) end, updated_at = now()
   where id = p_id and tenant_id = p_tenant;
  if not found then raise exception 'El producto no existe'; end if;
  return not p_deshacer;
end $$;
revoke all on function public.lr_agente_producto_archivar(uuid, uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.lr_agente_producto_archivar(uuid, uuid, uuid, boolean) to service_role;

-- ── 4. Borrador por negocio y usuario, con versión ─────
alter table public.lr_agente_catalogo_borradores add column if not exists version integer not null default 0;

-- ── 5. Fotos huérfanas: cuáles se pueden borrar ────────
-- Devuelve las rutas (de las que se pasan) que NINGÚN producto de este negocio usa. Las compartidas
-- entre productos quedan fuera porque alguno las referencia.
create or replace function public.lr_agente_fotos_sin_uso(p_tenant uuid, p_rutas text[])
returns text[] language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(r), '{}') from unnest(p_rutas) r
   where r like p_tenant::text || '/%'
     and not exists (select 1 from public.lr_agente_productos p
                      where p.tenant_id = p_tenant and r = any (p.fotos));
$$;
revoke all on function public.lr_agente_fotos_sin_uso(uuid, text[]) from public, anon, authenticated;
grant execute on function public.lr_agente_fotos_sin_uso(uuid, text[]) to service_role;

do $comprobar$
begin
  if has_function_privilege('authenticated', 'public.lr_agente_guardar_producto(uuid,uuid,text,uuid,jsonb)', 'execute') then
    raise exception 'authenticated puede guardar productos.';
  end if;
  raise notice 'Catálogo listo: todo lo que escribe es del servidor.';
end $comprobar$;

commit;

-- ═══ Verificación de solo lectura ═══
-- select proname from pg_proc where proname in ('lr_agente_reservar_tokens','lr_agente_guardar_producto',
--   'lr_agente_producto_estado','lr_agente_producto_archivar','lr_agente_fotos_sin_uso');   -- 5 filas
-- ═══ Reversión (no borra productos ni fotos) ═══
-- begin; drop function if exists public.lr_agente_reservar_tokens(uuid, integer);
--   drop function if exists public.lr_agente_guardar_producto(uuid, uuid, text, uuid, jsonb);
--   drop function if exists public.lr_agente_producto_estado(uuid, uuid, uuid, boolean);
--   drop function if exists public.lr_agente_producto_archivar(uuid, uuid, uuid, boolean);
--   drop function if exists public.lr_agente_fotos_sin_uso(uuid, text[]); commit;
