-- 450 · Verificación (solo lectura). Una fila con 5 columnas; las cinco deben salir en true.
select
  to_regclass('public.lr_agente_analisis') is not null
    and to_regclass('public.lr_agente_mejoras') is not null as dos_tablas,
  not has_table_privilege('authenticated', 'public.lr_agente_mejoras', 'select') as cerrada_al_navegador,
  to_regprocedure('public.lr_agente_mis_mejoras(uuid)') is not null
    and to_regprocedure('public.lr_agente_mejora_marcar(uuid,text)') is not null as funciones_del_panel,
  exists (select 1 from vault.secrets where name = 'analisis_secreto') as secreto_guardado,
  exists (select 1 from cron.job where jobname = 'lr-agente-analisis') as tarea_programada;
