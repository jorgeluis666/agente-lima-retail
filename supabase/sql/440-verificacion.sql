-- 440 · Verificación (solo lectura). Una fila con 5 columnas; las cinco deben salir en true.
select
  (select count(*) from information_schema.columns where table_schema = 'public'
     and table_name = 'lr_suite_agenda_config'
     and column_name in ('ubicacion_nombre', 'ubicacion_direccion', 'ubicacion_lat', 'ubicacion_lng', 'documentos_ia')) = 5 as cinco_columnas,
  exists (select 1 from pg_catalog.pg_constraint where conname = 'lr_suite_agenda_config_ubicacion_check') as revisa_ubicacion,
  exists (select 1 from pg_catalog.pg_constraint where conname = 'lr_suite_agenda_config_documentos_check') as maximo_5_documentos,
  exists (select 1 from storage.buckets where id = 'documentos-agente' and public = false
          and file_size_limit = 5242880) as bucket_privado_5mb,
  (select count(*) from pg_catalog.pg_policies where schemaname = 'storage' and tablename = 'objects'
     and policyname in ('documentos lee', 'documentos sube', 'documentos borra')) = 3 as tres_politicas;
