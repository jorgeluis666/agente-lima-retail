-- 370 · Verificación (solo lectura). Una fila con 5 columnas; las cinco deben salir en true.
select
  exists (select 1 from information_schema.columns where table_schema = 'public'
          and table_name = 'lr_agente_temas' and column_name = 'audio_ruta') as columna_ruta,
  exists (select 1 from information_schema.columns where table_schema = 'public'
          and table_name = 'lr_agente_temas' and column_name = 'audio_nombre') as columna_nombre,
  exists (select 1 from pg_catalog.pg_constraint
          where conname = 'lr_agente_temas_audio_check') as ruta_del_negocio,
  exists (select 1 from storage.buckets where id = 'audios-agente' and public = false
          and file_size_limit = 4194304) as bucket_privado_4mb,
  (select count(*) from pg_catalog.pg_policies where schemaname = 'storage' and tablename = 'objects'
     and policyname in ('audios lee', 'audios sube', 'audios borra')) = 3 as tres_politicas;
