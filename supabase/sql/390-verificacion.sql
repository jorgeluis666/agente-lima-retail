-- 390 · Verificación (solo lectura). Una fila con 1 columna; debe salir true.
select exists (
  select 1 from pg_constraint
  where conrelid = 'public.lr_agente_prompt_versiones'::regclass
    and conname = 'lr_agente_prompt_versiones_clave_check'
    and pg_get_constraintdef(oid) like '%asistente_campo%'
) as clave_campo_permitida;
