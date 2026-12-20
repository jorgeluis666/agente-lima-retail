-- 360 · Verificación (solo lectura). Una fila; las seis columnas deben salir en true.
select
  exists (select 1 from information_schema.columns where table_schema = 'public'
          and table_name = 'lr_suite_agenda_config' and column_name = 'descuento_combo_pen') as columna_monto,
  exists (select 1 from information_schema.columns where table_schema = 'public'
          and table_name = 'lr_suite_agenda_config' and column_name = 'descuento_combo_min') as columna_minimo,
  exists (select 1 from pg_catalog.pg_constraint
          where conname in ('lr_suite_agenda_config_descuento_combo_pen_check',
                            'lr_suite_agenda_config_descuento_combo_min_check')
          having count(*) = 2) as topes,
  to_regprocedure('public.lr_agente_calcular_total(uuid,jsonb)') is not null as calcula_total,
  pg_get_functiondef('public.lr_agente_registrar_intencion(uuid,text,jsonb)'::regprocedure) like '%lr_agente_descuento_combo%' as intencion_con_descuento,
  not has_function_privilege('authenticated', 'public.lr_agente_calcular_total(uuid,jsonb)', 'execute')
    and not has_function_privilege('anon', 'public.lr_agente_registrar_intencion(uuid,text,jsonb)', 'execute') as cerradas_al_publico;
