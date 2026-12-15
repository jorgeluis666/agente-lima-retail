-- 210 · Verificación de la prueba de aceptación 6. NO deja datos: todo se deshace al final.
--
-- Qué comprueba, con una cuenta que tenga administrador (mejor si es de comercio):
--   · 2 polos a S/ 39 + 1 gorra a S/ 20 = S/ 98 y 3 unidades.
--   · Subir el precio del polo después NO cambia la venta ya confirmada.
--   · Confirmar dos veces con la misma clave no duplica.
--   · Anular esa venta la saca de los resultados y no toca otra venta.
--
-- Cómo leerlo: termina SIEMPRE con un error a propósito, que es lo que deshace todo. Si el mensaje
-- empieza por «VERIFICACIÓN CORRECTA», todo cuadra. Si empieza por otra cosa, dice qué falló.
do $v$
declare
  t uuid; u uuid; polo uuid; gorra uuid; p1 uuid; p2 uuid; r jsonb; antes numeric; despues numeric;
begin
  -- Cualquier cuenta con un administrador sirve: estas funciones no miran la modalidad (eso lo hace la
  -- función de servidor) y todo se deshace al final. Si hay una en modo comercio, se prefiere esa.
  select m.tenant_id, m.user_id into t, u
    from public.lr_agente_miembros m join public.lr_agente_tenants x on x.id = m.tenant_id
   where m.rol in ('admin', 'agencia')
   order by (x.modo_negocio = 'ecommerce') desc, x.created_at nulls last limit 1;
  if t is null then raise exception 'No hay ninguna cuenta con un administrador (rol admin o agencia).'; end if;

  insert into public.lr_agente_productos (tenant_id, nombre, precio_pen, activo) values (t, 'Polo VERIF', 39, true) returning id into polo;
  insert into public.lr_agente_productos (tenant_id, nombre, precio_pen, activo) values (t, 'Gorra VERIF', 20, true) returning id into gorra;

  p1 := public.lr_agente_crear_pedido_manual(t, u, jsonb_build_array(
          jsonb_build_object('producto_id', polo, 'cantidad', 2), jsonb_build_object('producto_id', gorra, 'cantidad', 1)), 'verif-1');
  r := public.lr_agente_confirmar_pedido_calc(t, p1, u, 0, 'yape', 'conf-1');
  if (r->>'total')::numeric <> 98 or (r->>'unidades')::int <> 3 then
    raise exception 'FALLÓ: la venta salió % con % unidades, se esperaba 98 y 3', r->>'total', r->>'unidades';
  end if;

  update public.lr_agente_productos set precio_pen = 60 where id = polo;
  select total_final_pen into despues from public.lr_agente_pedidos where id = p1;
  if despues <> 98 then raise exception 'FALLÓ: el cambio de precio alteró la venta confirmada (%).', despues; end if;

  r := public.lr_agente_confirmar_pedido_calc(t, p1, u, 0, 'yape', 'conf-1');
  if (r->>'repetido')::boolean is not true then raise exception 'FALLÓ: confirmar dos veces no fue idempotente.'; end if;
  if (select count(*) from public.lr_agente_pedidos_log where pedido_id = p1 and accion = 'confirmar') <> 1 then
    raise exception 'FALLÓ: la confirmación repetida quedó contada dos veces.';
  end if;

  p2 := public.lr_agente_crear_pedido_manual(t, u, jsonb_build_array(jsonb_build_object('producto_id', gorra, 'cantidad', 1)), 'verif-2');
  perform public.lr_agente_confirmar_pedido_calc(t, p2, u, 5, 'efectivo', 'conf-2');
  select coalesce(sum(total_final_pen), 0) into antes from public.lr_agente_pedidos
   where id in (p1, p2) and estado = 'confirmado';
  if antes <> 113 then raise exception 'FALLÓ: dos ventas sumaron % y se esperaba 113.', antes; end if;

  perform public.lr_agente_anular_pedido(t, p1, u, 'verificación');
  select coalesce(sum(total_final_pen), 0) into despues from public.lr_agente_pedidos
   where id in (p1, p2) and estado = 'confirmado';
  if despues <> 15 then raise exception 'FALLÓ: tras anular quedaron % y se esperaba 15 (solo la otra venta).', despues; end if;

  raise exception 'VERIFICACIÓN CORRECTA (se deshizo todo): 98 y 3 unidades, precio nuevo no altera lo vendido, confirmar es idempotente, anular quita solo esa venta.';
end $v$;
