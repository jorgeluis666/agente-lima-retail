-- 340 · Verificación (solo lectura). Todas las filas deben decir OK.
select 'columna stock_cantidad' as comprobacion,
  case when exists (select 1 from information_schema.columns
    where table_schema='public' and table_name='lr_agente_productos' and column_name='stock_cantidad'
      and data_type='integer') then 'OK' else 'FALTA' end as resultado
union all
select 'tope de stock (0 a 99999)',
  case when exists (select 1 from pg_constraint where conname='lr_agente_productos_stock_check') then 'OK' else 'FALTA' end
union all
select 'guardar_producto conoce el stock',
  case when pg_get_functiondef('public.lr_agente_guardar_producto(uuid,uuid,text,uuid,jsonb)'::regprocedure) like '%stock_cantidad%'
    then 'OK' else 'FALTA' end
union all
select 'guardar_producto solo para el servicio',
  case when not has_function_privilege('authenticated','public.lr_agente_guardar_producto(uuid,uuid,text,uuid,jsonb)','execute')
        and not has_function_privilege('anon','public.lr_agente_guardar_producto(uuid,uuid,text,uuid,jsonb)','execute')
    then 'OK' else 'ABIERTA' end;
