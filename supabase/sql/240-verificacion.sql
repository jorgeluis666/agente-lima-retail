-- Verificación de 240. Todo debe decir OK.
select 'columna condiciones_entrega' as prueba,
  case when exists (select 1 from information_schema.columns
    where table_schema='public' and table_name='lr_agente_productos' and column_name='condiciones_entrega')
  then 'OK' else 'FALLA' end as resultado
union all
select 'guardar_producto lee entrega',
  case when (select prosrc from pg_proc where proname='lr_agente_guardar_producto' limit 1) like '%condiciones_entrega%'
  then 'OK' else 'FALLA' end
union all
select 'guardar_producto solo service_role',
  case when not has_function_privilege('authenticated','public.lr_agente_guardar_producto(uuid,uuid,text,uuid,jsonb)','execute')
        and not has_function_privilege('anon','public.lr_agente_guardar_producto(uuid,uuid,text,uuid,jsonb)','execute')
  then 'OK' else 'FALLA' end
union all
select 'largo máximo de 300',
  case when exists (select 1 from pg_constraint where conrelid='public.lr_agente_productos'::regclass
    and pg_get_constraintdef(oid) like '%condiciones_entrega%300%')
  then 'OK' else 'FALLA' end;
