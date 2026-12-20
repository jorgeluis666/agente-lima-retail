-- 350 · Verificación (solo lectura). Una fila con 3 columnas; las tres deben salir en true.
select
  exists (select 1 from information_schema.columns where table_schema = 'public'
          and table_name = 'lr_suite_agenda_config' and column_name = 'pedir_nombre'
          and data_type = 'boolean' and column_default = 'false') as columna_pedir_nombre,
  exists (select 1 from information_schema.columns where table_schema = 'public'
          and table_name = 'lr_suite_agenda_config' and column_name = 'pregunta_nombre') as columna_pregunta,
  exists (select 1 from pg_catalog.pg_constraint
          where conname = 'lr_suite_agenda_config_pregunta_nombre_check') as tope_de_200;
