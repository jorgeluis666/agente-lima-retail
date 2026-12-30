-- Verificación del 460: las dos columnas en true, y cuántos productos activos tienen la talla registrada.
select
  exists (select 1 from information_schema.columns where table_schema = 'public'
          and table_name = 'lr_suite_agenda_config' and column_name = 'fotos_al_saber_talla') as columna_fotos,
  exists (select 1 from information_schema.columns where table_schema = 'public'
          and table_name = 'lr_suite_agenda_config' and column_name = 'pregunta_tras_fotos') as columna_pregunta,
  (select count(*) from public.lr_agente_productos p where p.activo and p.archivado_at is null
     and exists (select 1 from jsonb_object_keys(p.atributos) k where lower(k) like '%talla%')) as productos_con_talla;
