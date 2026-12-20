-- 360 · Descuento por llevar varios modelos — se puede repetir sin problema.
-- Qué hace:
--   1. Dos columnas en lr_suite_agenda_config: descuento_combo_pen (monto en soles; 0 = apagado) y
--      descuento_combo_min (desde cuántos modelos distintos aplica; 2 por defecto).
--   2. lr_agente_calcular_total (solo lectura): líneas, subtotal, descuento y total, con el precio de la base.
--   3. Reemplaza lr_agente_registrar_intencion: el pedido pendiente guarda el descuento en descuento_pen
--      (quien confirma lo ve precargado en «Resultados de Venta»). Un producto con stock 0 no entra.
-- Con un negocio que cobra por link de Mercado Pago (lr_agente_mp_cuentas activo) el descuento NO se aplica:
-- el link se arma sin él y la confirmación del pago rechazaría un importe distinto.
-- Correr en el proyecto del Agente (dnoifkzzmclwlrgthojn), no en lr-suite-pendientes.

begin;

alter table public.lr_suite_agenda_config
  add column if not exists descuento_combo_pen numeric(10,2) not null default 0;
alter table public.lr_suite_agenda_config
  add column if not exists descuento_combo_min integer not null default 2;
alter table public.lr_suite_agenda_config
  drop constraint if exists lr_suite_agenda_config_descuento_combo_pen_check;
alter table public.lr_suite_agenda_config
  add constraint lr_suite_agenda_config_descuento_combo_pen_check
  check (descuento_combo_pen >= 0 and descuento_combo_pen <= 99999);
alter table public.lr_suite_agenda_config
  drop constraint if exists lr_suite_agenda_config_descuento_combo_min_check;
alter table public.lr_suite_agenda_config
  add constraint lr_suite_agenda_config_descuento_combo_min_check
  check (descuento_combo_min between 2 and 10);

-- Cuánto se descuenta por llevar `p_n` modelos con un subtotal `p_sub`. Nunca más que el subtotal.
create or replace function public.lr_agente_descuento_combo(p_tenant uuid, p_n integer, p_sub numeric)
returns numeric language plpgsql stable security definer set search_path = public as $$
declare v_monto numeric; v_min integer;
begin
  if exists (select 1 from public.lr_agente_mp_cuentas where tenant_id = p_tenant and activo) then
    return 0;
  end if;
  select coalesce(descuento_combo_pen, 0), coalesce(descuento_combo_min, 2) into v_monto, v_min
    from public.lr_suite_agenda_config where tenant_id = p_tenant limit 1;
  if coalesce(v_monto, 0) <= 0 or p_n < coalesce(v_min, 2) then return 0; end if;
  return round(least(v_monto, greatest(p_sub, 0)), 2);
end $$;
revoke all on function public.lr_agente_descuento_combo(uuid, integer, numeric) from public, anon, authenticated;
grant execute on function public.lr_agente_descuento_combo(uuid, integer, numeric) to service_role;

-- Solo lectura: lo que costaría esta lista de productos. El agente cita estas cifras y ninguna otra.
create or replace function public.lr_agente_calcular_total(p_tenant uuid, p_items jsonb)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare r record; v_nombre text; v_precio numeric; v_ok jsonb := '[]'::jsonb; v_omitidos jsonb := '[]'::jsonb;
        v_sub numeric := 0; v_n integer := 0; v_desc numeric; v_monto numeric := 0; v_min integer := 2;
        v_mp boolean;
begin
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 or jsonb_array_length(p_items) > 10 then
    raise exception 'Lista de productos no válida';
  end if;
  for r in select (i->>'producto_id')::uuid as pid, least(greatest(coalesce((i->>'cantidad')::int, 1), 1), 99) as cant
             from jsonb_array_elements(p_items) i loop
    select p.nombre,
           case when p.precio_oferta_pen is not null and p.precio_oferta_pen < p.precio_pen
                then p.precio_oferta_pen else p.precio_pen end
      into v_nombre, v_precio
      from public.lr_agente_productos p
     where p.id = r.pid and p.tenant_id = p_tenant and p.activo and p.archivado_at is null
       and coalesce(p.stock_cantidad, 1) > 0;
    if not found then v_omitidos := v_omitidos || to_jsonb(r.pid); continue; end if;
    v_ok := v_ok || jsonb_build_object('producto_id', r.pid, 'nombre', v_nombre, 'cantidad', r.cant, 'precio_unitario_pen', v_precio);
    v_sub := v_sub + r.cant * v_precio;
    v_n := v_n + 1;
  end loop;
  v_mp := exists (select 1 from public.lr_agente_mp_cuentas where tenant_id = p_tenant and activo);
  select coalesce(descuento_combo_pen, 0), coalesce(descuento_combo_min, 2) into v_monto, v_min
    from public.lr_suite_agenda_config where tenant_id = p_tenant limit 1;
  v_monto := coalesce(v_monto, 0);
  v_min := coalesce(v_min, 2);
  v_desc := public.lr_agente_descuento_combo(p_tenant, v_n, v_sub);
  return jsonb_build_object(
    'lineas', v_ok, 'omitidos', v_omitidos, 'modelos', v_n,
    'subtotal', round(v_sub, 2), 'descuento_pen', v_desc, 'total', round(v_sub - v_desc, 2),
    'oferta_activa', (v_monto > 0 and not v_mp), 'minimo', v_min,
    'monto_oferta', case when v_monto > 0 and not v_mp then v_monto else 0 end,
    'faltan', case when v_monto > 0 and not v_mp then greatest(v_min - v_n, 0) else 0 end);
end $$;
revoke all on function public.lr_agente_calcular_total(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.lr_agente_calcular_total(uuid, jsonb) to service_role;

-- Registrar una intención de compra (igual que antes) + stock 0 no entra + descuento por varios modelos.
create or replace function public.lr_agente_registrar_intencion(p_tenant uuid, p_wa_id text, p_items jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_pedido uuid; r record; v_ok jsonb := '[]'::jsonb; v_omitidos jsonb := '[]'::jsonb;
        v_nombre text; v_precio numeric; v_sub numeric := 0; v_n integer := 0; v_desc numeric := 0;
begin
  if coalesce(p_wa_id, '') = '' then raise exception 'Falta el contacto'; end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 or jsonb_array_length(p_items) > 10 then
    raise exception 'Lista de productos no válida';
  end if;

  for r in select (i->>'producto_id')::uuid as pid, least(greatest(coalesce((i->>'cantidad')::int, 1), 1), 99) as cant
             from jsonb_array_elements(p_items) i loop
    select p.nombre,
           case when p.precio_oferta_pen is not null and p.precio_oferta_pen < p.precio_pen
                then p.precio_oferta_pen else p.precio_pen end
      into v_nombre, v_precio
      from public.lr_agente_productos p
     where p.id = r.pid and p.tenant_id = p_tenant and p.activo and p.archivado_at is null
       and coalesce(p.stock_cantidad, 1) > 0;
    if not found then
      v_omitidos := v_omitidos || to_jsonb(r.pid);
      continue;
    end if;

    if v_pedido is null then
      insert into public.lr_agente_pedidos (tenant_id, wa_id) values (p_tenant, p_wa_id)
      on conflict (tenant_id, wa_id) where estado = 'pendiente' and wa_id is not null do nothing
      returning id into v_pedido;
      if v_pedido is null then
        select id into v_pedido from public.lr_agente_pedidos
         where tenant_id = p_tenant and wa_id = p_wa_id and estado = 'pendiente';
      end if;
    end if;

    insert into public.lr_agente_pedido_lineas (tenant_id, pedido_id, producto_id, nombre_snapshot, cantidad, precio_unitario_pen)
    values (p_tenant, v_pedido, r.pid, v_nombre, r.cant, v_precio)
    on conflict (pedido_id, producto_id) do update
      set cantidad = excluded.cantidad, precio_unitario_pen = excluded.precio_unitario_pen,
          nombre_snapshot = excluded.nombre_snapshot;
    v_ok := v_ok || jsonb_build_object('producto_id', r.pid, 'nombre', v_nombre, 'cantidad', r.cant, 'precio_unitario_pen', v_precio);
  end loop;

  if v_pedido is not null then
    -- El descuento se calcula sobre TODAS las líneas del pedido, no solo las de este mensaje.
    select coalesce(sum(cantidad * precio_unitario_pen), 0), count(*) into v_sub, v_n
      from public.lr_agente_pedido_lineas where pedido_id = v_pedido and tenant_id = p_tenant;
    v_desc := public.lr_agente_descuento_combo(p_tenant, v_n, v_sub);
    -- Solo se escribe si la oferta está encendida: con ella apagada no se toca lo que haya puesto una persona.
    if exists (select 1 from public.lr_suite_agenda_config where tenant_id = p_tenant and descuento_combo_pen > 0)
       and not exists (select 1 from public.lr_agente_mp_cuentas where tenant_id = p_tenant and activo) then
      update public.lr_agente_pedidos set descuento_pen = v_desc
       where id = v_pedido and tenant_id = p_tenant and estado = 'pendiente';
    end if;
    insert into public.lr_agente_pedidos_log (tenant_id, pedido_id, accion, por, detalle)
    values (p_tenant, v_pedido, 'crear', null,
            jsonb_build_object('origen', 'whatsapp', 'lineas', jsonb_array_length(v_ok), 'descuento', v_desc));
  end if;
  return jsonb_build_object('pedido_id', v_pedido, 'lineas', v_ok, 'omitidos', v_omitidos,
                            'subtotal', round(v_sub, 2), 'descuento_pen', v_desc, 'total', round(v_sub - v_desc, 2));
end $$;
revoke all on function public.lr_agente_registrar_intencion(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.lr_agente_registrar_intencion(uuid, text, jsonb) to service_role;

commit;
