-- 400 · Verificación (solo lectura). Una fila con 1 columna; debe salir true.
select exists (
  select 1 from pg_constraint
  where conrelid = 'public.lr_agente_admin_logs'::regclass
    and conname = 'lr_agente_admin_logs_accion_valida'
    and pg_get_constraintdef(oid) like '%prompt_sugerir%'
) as bitacora_admite_sugerir;
