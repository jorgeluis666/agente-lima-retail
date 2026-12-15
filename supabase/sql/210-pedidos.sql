-- ═══════════════════════════════════════════════════════
-- Comercio por WhatsApp · Entrega 4: pedidos confirmados y Resultados de Venta
--
-- Aditivo. Depende de 180 (pedidos, líneas, confirmar/anular, resultados) y de 200.
--
-- Lo que corrige: `lr_agente_confirmar_pedido` recibía el total de quien llamaba. Ahora el total
-- lo calcula la BASE desde las líneas guardadas (suma de cantidad × precio, menos el descuento),
-- bajo bloqueo de la fila, así que ni un navegador manipulado ni un doble clic pueden cambiarlo.
--
-- Todo es solo del servidor (service_role). La lectura del panel sigue por RLS, como en 180.
-- Reversión al final, comentada: no borra pedidos.
-- ═══════════════════════════════════════════════════════

begin;

do $guarda$ begin
  if to_regclass('public.lr_agente_pedidos') is null then raise exception 'Falta 180-ecommerce.sql.'; end if;
end $guarda$;

-- Clave para que crear la misma venta manual dos veces no duplique.
alter table public.lr_agente_pedidos add column if not exists clave_creacion text;
create unique index if not exists lr_agente_pedidos_creacion_ux
  on public.lr_agente_pedidos (tenant_id, clave_creacion) where clave_creacion is not null;

-- ── Venta manual ───────────────────────────────────────
-- Líneas SOLO del catálogo del negocio (activos, no archivados) con el precio de hoy. Idempotente
-- por p_clave: repetir devuelve el mismo pedido.
create or replace function public.lr_agente_crear_pedido_manual(
  p_tenant uuid, p_usuario uuid, p_items jsonb, p_clave text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_pedido uuid; r record; v_nombre text; v_precio numeric; v_n int := 0;
begin
  if not exists (select 1 from public.lr_agente_miembros
                  where tenant_id = p_tenant and user_id = p_usuario and rol in ('admin', 'agencia')) then
    raise exception 'Sin permiso para registrar ventas';
  end if;
  if coalesce(p_clave, '') = '' then raise exception 'Falta la clave de la operación'; end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 or jsonb_array_length(p_items) > 20 then
    raise exception 'Elige entre 1 y 20 productos';
  end if;

  select id into v_pedido from public.lr_agente_pedidos where tenant_id = p_tenant and clave_creacion = p_clave;
  if v_pedido is not null then return v_pedido; end if;

  insert into public.lr_agente_pedidos (tenant_id, wa_id, clave_creacion)
  values (p_tenant, null, p_clave)
  on conflict (tenant_id, clave_creacion) where clave_creacion is not null do nothing
  returning id into v_pedido;
  if v_pedido is null then
    select id into v_pedido from public.lr_agente_pedidos where tenant_id = p_tenant and clave_creacion = p_clave;
    return v_pedido;
  end if;

  for r in select (i->>'producto_id')::uuid as pid, least(greatest(coalesce((i->>'cantidad')::int, 1), 1), 99) as cant
             from jsonb_array_elements(p_items) i loop
    select p.nombre, case when p.precio_oferta_pen is not null and p.precio_oferta_pen < p.precio_pen
                          then p.precio_oferta_pen else p.precio_pen end
      into v_nombre, v_precio
      from public.lr_agente_productos p
     where p.id = r.pid and p.tenant_id = p_tenant and p.activo and p.archivado_at is null;
    if not found then raise exception 'Un producto no está disponible en tu catálogo'; end if;
    insert into public.lr_agente_pedido_lineas (tenant_id, pedido_id, producto_id, nombre_snapshot, cantidad, precio_unitario_pen)
    values (p_tenant, v_pedido, r.pid, v_nombre, r.cant, v_precio)
    on conflict (pedido_id, producto_id) do update set cantidad = excluded.cantidad;
    v_n := v_n + 1;
  end loop;

  insert into public.lr_agente_pedidos_log (tenant_id, pedido_id, accion, por, detalle)
  values (p_tenant, v_pedido, 'crear', p_usuario, jsonb_build_object('origen', 'manual', 'lineas', v_n));
  return v_pedido;
end $$;
revoke all on function public.lr_agente_crear_pedido_manual(uuid, uuid, jsonb, text) from public, anon, authenticated;
grant execute on function public.lr_agente_crear_pedido_manual(uuid, uuid, jsonb, text) to service_role;

-- ── Editar un pedido PENDIENTE ─────────────────────────
-- Cantidad 0 quita la línea. Una línea nueva toma el precio de hoy; las que ya estaban conservan
-- el suyo, salvo que se pida actualizarlos. Un pedido confirmado o anulado NO se toca.
create or replace function public.lr_agente_pedido_editar(
  p_tenant uuid, p_usuario uuid, p_pedido uuid, p_items jsonb, p_actualizar_precios boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_estado text; r record; v_nombre text; v_precio numeric; v_hay boolean;
begin
  if not exists (select 1 from public.lr_agente_miembros
                  where tenant_id = p_tenant and user_id = p_usuario and rol in ('admin', 'agencia')) then
    raise exception 'Sin permiso para editar pedidos';
  end if;
  select estado into v_estado from public.lr_agente_pedidos
   where id = p_pedido and tenant_id = p_tenant for update;
  if not found then raise exception 'El pedido no existe'; end if;
  if v_estado <> 'pendiente' then raise exception 'Solo se edita un pedido pendiente'; end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) > 20 then
    raise exception 'Lista de productos no válida';
  end if;

  for r in select (i->>'producto_id')::uuid as pid, least(greatest(coalesce((i->>'cantidad')::int, 0), 0), 99) as cant
             from jsonb_array_elements(p_items) i loop
    select exists (select 1 from public.lr_agente_pedido_lineas
                    where pedido_id = p_pedido and tenant_id = p_tenant and producto_id = r.pid) into v_hay;
    if r.cant = 0 then
      delete from public.lr_agente_pedido_lineas where pedido_id = p_pedido and tenant_id = p_tenant and producto_id = r.pid;
    elsif v_hay then
      update public.lr_agente_pedido_lineas set cantidad = r.cant
       where pedido_id = p_pedido and tenant_id = p_tenant and producto_id = r.pid;
    else
      select p.nombre, case when p.precio_oferta_pen is not null and p.precio_oferta_pen < p.precio_pen
                            then p.precio_oferta_pen else p.precio_pen end
        into v_nombre, v_precio
        from public.lr_agente_productos p
       where p.id = r.pid and p.tenant_id = p_tenant and p.activo and p.archivado_at is null;
      if not found then raise exception 'Un producto no está disponible en tu catálogo'; end if;
      insert into public.lr_agente_pedido_lineas (tenant_id, pedido_id, producto_id, nombre_snapshot, cantidad, precio_unitario_pen)
      values (p_tenant, p_pedido, r.pid, v_nombre, r.cant, v_precio);
    end if;
  end loop;

  if p_actualizar_precios then
    update public.lr_agente_pedido_lineas l
       set precio_unitario_pen = case when p.precio_oferta_pen is not null and p.precio_oferta_pen < p.precio_pen
                                      then p.precio_oferta_pen else p.precio_pen end
      from public.lr_agente_productos p
     where l.pedido_id = p_pedido and l.tenant_id = p_tenant and p.id = l.producto_id and p.tenant_id = l.tenant_id;
  end if;

  insert into public.lr_agente_pedidos_log (tenant_id, pedido_id, accion, por, detalle)
  values (p_tenant, p_pedido, 'corregir', p_usuario, jsonb_build_object('precios_actualizados', coalesce(p_actualizar_precios, false)));
  return jsonb_build_object('pedido_id', p_pedido,
    'subtotal', (select coalesce(sum(cantidad * precio_unitario_pen), 0) from public.lr_agente_pedido_lineas
                  where pedido_id = p_pedido and tenant_id = p_tenant));
end $$;
revoke all on function public.lr_agente_pedido_editar(uuid, uuid, uuid, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.lr_agente_pedido_editar(uuid, uuid, uuid, jsonb, boolean) to service_role;

-- ── Confirmar: el total lo calcula la base ─────────────
-- total = suma(cantidad × precio de la línea) − descuento. Bajo bloqueo de la fila. Repetir con la
-- misma clave devuelve la misma venta y no vuelve a contar. Confirma una persona autorizada, no el agente.
create or replace function public.lr_agente_confirmar_pedido_calc(
  p_tenant uuid, p_pedido uuid, p_usuario uuid, p_descuento numeric, p_metodo text, p_clave text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_estado text; v_clave text; v_sub numeric; v_uni bigint; v_desc numeric; v_total numeric;
begin
  if not exists (select 1 from public.lr_agente_miembros
                  where tenant_id = p_tenant and user_id = p_usuario and rol in ('admin', 'agencia')) then
    raise exception 'Sin permiso para confirmar ventas';
  end if;
  if p_metodo is null or p_metodo not in ('yape', 'plin', 'transferencia', 'efectivo', 'otro') then
    raise exception 'Elige cómo pagó el cliente';
  end if;
  if coalesce(p_clave, '') = '' then raise exception 'Falta la clave de la operación'; end if;

  select estado, clave_confirmacion into v_estado, v_clave from public.lr_agente_pedidos
   where id = p_pedido and tenant_id = p_tenant for update;
  if not found then raise exception 'El pedido no existe'; end if;
  if v_estado = 'confirmado' and v_clave = p_clave then
    select coalesce(sum(cantidad * precio_unitario_pen), 0), coalesce(sum(cantidad), 0) into v_sub, v_uni
      from public.lr_agente_pedido_lineas where pedido_id = p_pedido and tenant_id = p_tenant;
    select total_final_pen into v_total from public.lr_agente_pedidos where id = p_pedido;
    return jsonb_build_object('pedido_id', p_pedido, 'total', v_total, 'unidades', v_uni, 'repetido', true);
  end if;
  if v_estado <> 'pendiente' then raise exception 'El pedido no está pendiente'; end if;

  select coalesce(sum(cantidad * precio_unitario_pen), 0), coalesce(sum(cantidad), 0) into v_sub, v_uni
    from public.lr_agente_pedido_lineas where pedido_id = p_pedido and tenant_id = p_tenant;
  if v_uni = 0 then raise exception 'El pedido no tiene productos'; end if;
  v_desc := coalesce(p_descuento, 0);
  if v_desc < 0 or v_desc > v_sub then raise exception 'El descuento no puede ser mayor que la venta'; end if;
  v_total := round(v_sub - v_desc, 2);

  update public.lr_agente_pedidos
     set estado = 'confirmado', descuento_pen = v_desc, total_final_pen = v_total, metodo_pago = p_metodo,
         clave_confirmacion = p_clave, confirmado_por = p_usuario, confirmado_at = now()
   where id = p_pedido and tenant_id = p_tenant;
  insert into public.lr_agente_pedidos_log (tenant_id, pedido_id, accion, por, detalle)
  values (p_tenant, p_pedido, 'confirmar', p_usuario,
          jsonb_build_object('subtotal', v_sub, 'descuento', v_desc, 'total', v_total, 'metodo', p_metodo, 'unidades', v_uni));
  return jsonb_build_object('pedido_id', p_pedido, 'subtotal', v_sub, 'descuento', v_desc, 'total', v_total, 'unidades', v_uni, 'repetido', false);
end $$;
revoke all on function public.lr_agente_confirmar_pedido_calc(uuid, uuid, uuid, numeric, text, text) from public, anon, authenticated;
grant execute on function public.lr_agente_confirmar_pedido_calc(uuid, uuid, uuid, numeric, text, text) to service_role;

-- La función vieja, que aceptaba el total de quien llamaba, ya no la usa nadie: se cierra del todo.
revoke execute on function public.lr_agente_confirmar_pedido(uuid, uuid, uuid, numeric, text, text) from service_role;

do $comprobar$ begin
  if has_function_privilege('authenticated', 'public.lr_agente_confirmar_pedido_calc(uuid,uuid,uuid,numeric,text,text)', 'execute')
     or has_function_privilege('authenticated', 'public.lr_agente_crear_pedido_manual(uuid,uuid,jsonb,text)', 'execute')
     or has_function_privilege('authenticated', 'public.lr_agente_pedido_editar(uuid,uuid,uuid,jsonb,boolean)', 'execute') then
    raise exception 'authenticated puede tocar pedidos.';
  end if;
  raise notice 'Pedidos listos: el total lo calcula la base y nada se confirma desde el navegador.';
end $comprobar$;

commit;

-- ═══ Reversión (no borra pedidos) ═══
-- begin;
--   drop function if exists public.lr_agente_crear_pedido_manual(uuid, uuid, jsonb, text);
--   drop function if exists public.lr_agente_pedido_editar(uuid, uuid, uuid, jsonb, boolean);
--   drop function if exists public.lr_agente_confirmar_pedido_calc(uuid, uuid, uuid, numeric, text, text);
--   grant execute on function public.lr_agente_confirmar_pedido(uuid, uuid, uuid, numeric, text, text) to service_role;
--   drop index if exists public.lr_agente_pedidos_creacion_ux;
--   alter table public.lr_agente_pedidos drop column if exists clave_creacion;
-- commit;
