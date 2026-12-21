-- Verificación de 430: debe devolver 2 filas (formato_ia y formato_criterio).
select column_name, data_type, column_default
  from information_schema.columns
 where table_schema = 'public' and table_name = 'lr_suite_agenda_config'
   and column_name in ('formato_ia', 'formato_criterio')
 order by column_name;
