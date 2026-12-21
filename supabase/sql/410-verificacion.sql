-- 410 · Verificación (solo lectura). Una fila con 4 columnas; las cuatro deben salir en true.
select
  to_regclass('public.lr_agente_momentos_audios') is not null as tabla,
  exists (select 1 from pg_catalog.pg_constraint c
          where c.conrelid = 'public.lr_agente_momentos_audios'::regclass and c.contype = 'c'
            and pg_get_constraintdef(c.oid) like '%/momentos/%') as ruta_del_negocio,
  (select count(*) from pg_catalog.pg_policies where schemaname = 'public'
     and tablename = 'lr_agente_momentos_audios') = 4 as cuatro_politicas,
  (select count(*) from pg_catalog.pg_policies where schemaname = 'storage' and tablename = 'objects'
     and policyname in ('audios lee', 'audios sube', 'audios borra')
     and (coalesce(qual, '') || coalesce(with_check, '')) like '%momentos%') = 3 as bucket_admite_momentos;
