-- Debe devolver «true» en las tres filas.
select 'columna existe' as prueba,
  exists (select 1 from information_schema.columns
          where table_schema='public' and table_name='lr_suite_agenda_config' and column_name='columnas_catalogo') as ok
union all
select 'es jsonb con valor por omisión []',
  exists (select 1 from information_schema.columns
          where table_schema='public' and table_name='lr_suite_agenda_config' and column_name='columnas_catalogo'
            and data_type='jsonb' and column_default like '%[]%')
union all
select 'tope de columnas',
  exists (select 1 from pg_constraint where conname='lr_columnas_catalogo_chk');
