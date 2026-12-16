-- 220 · Verificación de Mi negocio. NO deja datos: todo se deshace al final.
--
-- Qué comprueba, con una cuenta que tenga administrador:
--   · Una oferta masiva se propone con número, se confirma una vez y repetir no duplica.
--   · Una propuesta sustituida («me equivoqué») queda invalidada y ya no se puede confirmar.
--   · Una venta con precio hablado menor al de catálogo entra como descuento y el total sale exacto.
--   · Un precio hablado MAYOR al de catálogo se rechaza.
--   · Un código de vinculación sirve una vez, y tres fallos bloquean a ese teléfono.
--   · Quitar al usuario revoca sus vínculos.
--
-- Cómo leerlo: termina SIEMPRE con un error a propósito, que es lo que deshace todo. Si el mensaje
-- empieza por «VERIFICACIÓN CORRECTA», todo cuadra. Si empieza por otra cosa, dice qué falló.
do $v$
declare
  t uuid; u uuid; polo uuid; gorra uuid; r jsonb; n1 int; n2 int; n3 int; v_total numeric;
  v_ofe numeric; fallo text;
begin
  select m.tenant_id, m.user_id into t, u
    from public.lr_agente_miembros m join public.lr_agente_tenants x on x.id = m.tenant_id
   where m.rol in ('admin', 'agencia')
   order by (x.modo_negocio = 'ecommerce') desc, x.created_at nulls last limit 1;
  if t is null then raise exception 'No hay ninguna cuenta con un administrador (rol admin o agencia).'; end if;

  insert into public.lr_agente_productos (tenant_id, nombre, precio_pen, activo) values (t, 'Polo VERIF2', 50, true) returning id into polo;
  insert into public.lr_agente_productos (tenant_id, nombre, precio_pen, activo) values (t, 'Gorra VERIF2', 20, true) returning id into gorra;

  -- 1. Oferta masiva: propuesta → confirmar → repetir.
  r := public.lr_agente_admin_proponer(t, u, 'oferta_masiva',
        jsonb_build_object('items', jsonb_build_array(jsonb_build_object('producto_id', polo, 'oferta', 39))));
  n1 := (r->>'numero')::int;
  if n1 is null then raise exception 'FALLÓ: no se asignó número a la propuesta (%).', r; end if;
  r := public.lr_agente_admin_confirmar(t, u, n1);
  if (r->>'ok')::boolean is not true or (r->'resultado'->>'aplicados')::int <> 1 then
    raise exception 'FALLÓ: la oferta no se aplicó (%).', r;
  end if;
  select precio_oferta_pen into v_ofe from public.lr_agente_productos where id = polo;
  if v_ofe <> 39 then raise exception 'FALLÓ: el precio de oferta quedó en %.', v_ofe; end if;
  r := public.lr_agente_admin_confirmar(t, u, n1);
  if (r->>'repetida')::boolean is not true then raise exception 'FALLÓ: confirmar dos veces no fue idempotente (%).', r; end if;

  -- 2. Sustituir: la primera queda invalidada y no se confirma.
  r := public.lr_agente_admin_proponer(t, u, 'venta',
        jsonb_build_object('metodo', 'yape', 'items', jsonb_build_array(jsonb_build_object('producto_id', gorra, 'cantidad', 2, 'precio', 20))));
  n2 := (r->>'numero')::int;
  r := public.lr_agente_admin_proponer(t, u, 'venta',
        jsonb_build_object('metodo', 'yape', 'items', jsonb_build_array(jsonb_build_object('producto_id', gorra, 'cantidad', 3, 'precio', 20))), n2);
  n3 := (r->>'numero')::int;
  if n3 <= n2 then raise exception 'FALLÓ: el número no avanzó (% → %).', n2, n3; end if;
  r := public.lr_agente_admin_confirmar(t, u, n2);
  if (r->>'ok')::boolean is not false or r->>'motivo' <> 'invalidada' then
    raise exception 'FALLÓ: la propuesta sustituida se pudo confirmar (%).', r;
  end if;

  -- 3. Precio hablado menor: 3 gorras a 18 = 54; catálogo 60; descuento 6; total 54.
  update public.lr_agente_admin_propuestas set payload = jsonb_build_object('metodo', 'yape',
         'items', jsonb_build_array(jsonb_build_object('producto_id', gorra, 'cantidad', 3, 'precio', 18)))
   where tenant_id = t and numero = n3;
  r := public.lr_agente_admin_confirmar(t, u, n3);
  v_total := (r->'resultado'->>'total')::numeric;
  if (r->>'ok')::boolean is not true or v_total <> 54 then
    raise exception 'FALLÓ: la venta salió % y se esperaba 54 (%).', v_total, r;
  end if;

  -- 4. Precio hablado mayor que el catálogo: se rechaza.
  r := public.lr_agente_admin_proponer(t, u, 'venta',
        jsonb_build_object('metodo', 'efectivo', 'items', jsonb_build_array(jsonb_build_object('producto_id', gorra, 'cantidad', 1, 'precio', 25))));
  begin
    perform public.lr_agente_admin_confirmar(t, u, (r->>'numero')::int);
    raise exception 'FALLÓ: se aceptó un precio mayor al del catálogo.';
  exception when others then
    if sqlerrm like 'FALLÓ%' then raise; end if;
  end;

  -- 5. Códigos: sirve una vez; tres fallos bloquean.
  perform public.lr_agente_admin_otp_crear(t, u, 'hash-verif-1');
  r := public.lr_agente_admin_otp_verificar('hash-verif-1', '51900000001', null);
  if (r->>'ok')::boolean is not true then raise exception 'FALLÓ: el código bueno no entró (%).', r; end if;
  r := public.lr_agente_admin_otp_verificar('hash-verif-1', '51900000002', null);
  if (r->>'ok')::boolean is not false then raise exception 'FALLÓ: el código se usó dos veces (%).', r; end if;
  perform public.lr_agente_admin_otp_verificar('malo-1', '51900000003', null);
  perform public.lr_agente_admin_otp_verificar('malo-2', '51900000003', null);
  perform public.lr_agente_admin_otp_verificar('malo-3', '51900000003', null);
  perform public.lr_agente_admin_otp_crear(t, u, 'hash-verif-2');
  r := public.lr_agente_admin_otp_verificar('hash-verif-2', '51900000003', null);
  if r->>'motivo' <> 'bloqueado' then raise exception 'FALLÓ: tres fallos no bloquearon el teléfono (%).', r; end if;

  -- 6. Quitar al usuario revoca sus vínculos.
  perform public.lr_agente_admin_revocar(t, u, 'verificación');
  if exists (select 1 from public.lr_agente_admin_canales where tenant_id = t and user_id = u and estado = 'activo') then
    raise exception 'FALLÓ: quedó un vínculo activo tras revocar.';
  end if;
  if exists (select 1 from public.lr_agente_admin_sesion where llave = '51900000001') then
    raise exception 'FALLÓ: quedó una sesión tras revocar.';
  end if;

  raise exception 'VERIFICACIÓN CORRECTA (se deshizo todo): oferta con número e idempotente, sustituir invalida la anterior, precio hablado menor entra como descuento y el mayor se rechaza, el código sirve una vez y tres fallos bloquean, revocar limpia vínculos y sesión.';
end $v$;
