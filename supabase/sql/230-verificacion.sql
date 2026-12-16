-- 230-verificacion: comprueba la atribución con datos de mentira y se deshace sola.
-- Debe terminar con el error «VERIFICACIÓN CORRECTA …» (es a propósito: así no queda nada).
-- Como el editor SQL corre como administrador, la comprobación de acceso se salta (auth.uid() es null):
-- se prueba la lógica de cuentas, no los permisos.
do $v$
declare
  t uuid; u uuid := gen_random_uuid(); r record; n int;
begin
  select id into t from public.lr_agente_tenants limit 1;
  if t is null then raise exception 'Hace falta al menos un negocio para probar.'; end if;

  insert into public.lr_agente_ads_anuncios (tenant_id, ad_id, nombre, campana) values
    (t, 'ad-A', 'Anuncio A', 'Camp 1'), (t, 'ad-B', 'Anuncio B', 'Camp 1');
  insert into public.lr_agente_ads_dia (tenant_id, ad_id, dia, gasto, mensajes) values
    (t, 'ad-A', current_date, 50, 10), (t, 'ad-B', current_date, 30, 2);

  perform public.lr_agente_registrar_origen(t, '51900000001', 'ad-A', 'clid1', 'Oferta');
  perform public.lr_agente_registrar_origen(t, '51900000001', 'ad-A', 'clid1', 'Oferta');   -- repetido: no duplica
  perform public.lr_agente_registrar_origen(t, '51900000002', 'ad-B', null, null);
  select count(*) into n from public.lr_agente_origen_anuncio where tenant_id = t and wa_id like '5190000000%';
  if n <> 2 then raise exception 'El origen repetido se duplicó: %', n; end if;

  -- Una venta confirmada hoy del cliente 1 (vino del anuncio A) y otra del cliente 3 (sin anuncio).
  insert into public.lr_agente_pedidos (tenant_id, wa_id, estado, total_final_pen, confirmado_at)
    values (t, '51900000001', 'confirmado', 78, now()), (t, '51900000003', 'confirmado', 40, now());
  -- Y una de un cliente del anuncio B, pero confirmada 10 días después de que escribió: fuera de los 7 días.
  update public.lr_agente_origen_anuncio set visto_at = now() - interval '10 days' where wa_id = '51900000002';
  insert into public.lr_agente_pedidos (tenant_id, wa_id, estado, total_final_pen, confirmado_at)
    values (t, '51900000002', 'confirmado', 25, now());

  select * into r from public.lr_agente_ads_resultados(t, current_date - 1, current_date) where ad_id = 'ad-A';
  if r.ventas <> 1 or r.ingresos <> 78 or r.gasto <> 50 or r.mensajes <> 10 then
    raise exception 'Anuncio A mal contado: ventas=% ingresos=% gasto=% mensajes=%', r.ventas, r.ingresos, r.gasto, r.mensajes;
  end if;
  select * into r from public.lr_agente_ads_resultados(t, current_date - 1, current_date) where ad_id = 'ad-B';
  if r.ventas <> 0 then raise exception 'Una venta fuera de los 7 días se atribuyó al anuncio B'; end if;

  -- El rango no válido se rechaza.
  begin
    perform public.lr_agente_ads_resultados(t, current_date, current_date - 5);
    raise exception 'Aceptó un rango al revés';
  exception when others then
    if sqlerrm <> 'Rango no válido' then raise; end if;
  end;

  raise exception 'VERIFICACIÓN CORRECTA: la atribución cuenta solo la venta del cliente que vino del anuncio, dentro de 7 días (todo deshecho).';
end $v$;
