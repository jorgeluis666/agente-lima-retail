-- ═══════════════════════════════════════════════════════
-- Comercio por WhatsApp · Entrega 3: el agente busca productos, manda fotos y anota intenciones
--
-- Aditivo. Depende de 180-ecommerce.sql. No confirma ventas: una intención deja un pedido PENDIENTE
-- que solo una persona autorizada confirma (Entrega 4). Todo lo que escribe es del servidor.
--
-- La búsqueda de productos NO está en SQL: se hace en el servidor sobre el catálogo del negocio
-- (activos y agotados, nunca archivados) para no depender de extensiones que esta base quizá no tiene.
-- Reversión al final, comentada.
-- ═══════════════════════════════════════════════════════

begin;

do $guarda$ begin
  if to_regclass('public.lr_agente_pedidos') is null then raise exception 'Falta 180-ecommerce.sql.'; end if;
end $guarda$;

-- Cuántos productos devuelve una búsqueda por negocio (1 a 10).
alter table public.lr_suite_agenda_config add column if not exists catalogo_limite integer not null default 5;
alter table public.lr_suite_agenda_config drop constraint if exists lr_suite_agenda_config_catalogo_limite_ok;
alter table public.lr_suite_agenda_config add constraint lr_suite_agenda_config_catalogo_limite_ok
  check (catalogo_limite between 1 and 10);

-- Un solo pedido PENDIENTE por contacto, y una línea por producto: un reintento no duplica nada.
create unique index if not exists lr_agente_pedidos_un_pendiente_ux
  on public.lr_agente_pedidos (tenant_id, wa_id) where estado = 'pendiente' and wa_id is not null;
create unique index if not exists lr_agente_lineas_producto_ux
  on public.lr_agente_pedido_lineas (pedido_id, producto_id);

-- Registrar una intención de compra. Crea o actualiza el pedido pendiente del contacto.
--   · La cantidad se FIJA, no se suma: el mismo mensaje reintentado no duplica.
--   · Precio y disponibilidad se releen AQUÍ; no se confía en lo que dijo el modelo.
--   · Solo productos activos y no archivados de ESTE negocio; el resto se devuelve como omitido.
create or replace function public.lr_agente_registrar_intencion(p_tenant uuid, p_wa_id text, p_items jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_pedido uuid; r record; v_ok jsonb := '[]'::jsonb; v_omitidos jsonb := '[]'::jsonb;
        v_nombre text; v_precio numeric;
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
     where p.id = r.pid and p.tenant_id = p_tenant and p.activo and p.archivado_at is null;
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
    insert into public.lr_agente_pedidos_log (tenant_id, pedido_id, accion, por, detalle)
    values (p_tenant, v_pedido, 'crear', null, jsonb_build_object('origen', 'whatsapp', 'lineas', jsonb_array_length(v_ok)));
  end if;
  return jsonb_build_object('pedido_id', v_pedido, 'lineas', v_ok, 'omitidos', v_omitidos);
end $$;
revoke all on function public.lr_agente_registrar_intencion(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.lr_agente_registrar_intencion(uuid, text, jsonb) to service_role;

do $comprobar$ begin
  if has_function_privilege('authenticated', 'public.lr_agente_registrar_intencion(uuid,text,jsonb)', 'execute') then
    raise exception 'authenticated puede registrar intenciones.';
  end if;
  raise notice 'Comercio por WhatsApp listo: las intenciones dejan pedidos pendientes, nunca ventas.';
end $comprobar$;

commit;

-- ═══ Verificación de solo lectura ═══
-- select proname from pg_proc where proname = 'lr_agente_registrar_intencion';          -- 1 fila
-- select column_name from information_schema.columns where table_name='lr_suite_agenda_config' and column_name='catalogo_limite';
-- ═══ Reversión (no borra pedidos ni eventos) ═══
-- begin; drop function if exists public.lr_agente_registrar_intencion(uuid, text, jsonb);
--   drop index if exists public.lr_agente_pedidos_un_pendiente_ux; drop index if exists public.lr_agente_lineas_producto_ux;
--   alter table public.lr_suite_agenda_config drop constraint if exists lr_suite_agenda_config_catalogo_limite_ok;
--   alter table public.lr_suite_agenda_config drop column if exists catalogo_limite; commit;
