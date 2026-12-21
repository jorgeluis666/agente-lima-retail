-- 400 · La bitácora del Super Admin admite los cambios del Prompt Maestro y «Sugerir mejora».
--
-- La restricción de `accion` (120, ampliada en 170) no incluía 'prompt_config_guardar', 'prompt_config_activar'
-- ni la nueva 'prompt_sugerir'. Las dos primeras se insertaban sin comprobar el error, así que si la base no
-- las admitía no quedaba rastro. Esta migración las admite; no toca filas existentes. Seguro de repetir.
begin;

alter table public.lr_agente_admin_logs drop constraint if exists lr_agente_admin_logs_accion_valida;
alter table public.lr_agente_admin_logs add constraint lr_agente_admin_logs_accion_valida
  check (accion in ('activar_plan_manual', 'activar_trial', 'bono_dias', 'recarga_tokens',
                    'cambiar_estado', 'desvincular_whatsapp', 'eliminar_cuenta', 'conectar_numero',
                    'prompt_config_guardar', 'prompt_config_activar', 'prompt_sugerir'));

do $comprobar$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'lr_agente_admin_logs_accion_valida'
       and pg_get_constraintdef(oid) like '%prompt_sugerir%'
       and pg_get_constraintdef(oid) like '%prompt_config_guardar%'
  ) then
    raise exception 'La bitácora no admite las acciones del Prompt Maestro';
  end if;
end $comprobar$;

commit;
