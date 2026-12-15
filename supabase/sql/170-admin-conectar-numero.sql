-- 170 · La bitácora del Super Admin admite «conectar_numero».
--
-- La acción «Conectar número a mano» (admin-acciones) escribe una fila en `lr_agente_admin_logs`
-- con el número, la cuenta de WhatsApp y quién lo hizo. El token NO va nunca en esa fila.
-- La lista de acciones válidas es un `check`, así que hay que ampliarla.
--
-- Idempotente: se puede aplicar más de una vez.

begin;

alter table public.lr_agente_admin_logs drop constraint if exists lr_agente_admin_logs_accion_valida;
alter table public.lr_agente_admin_logs add constraint lr_agente_admin_logs_accion_valida
  check (accion in ('activar_plan_manual', 'activar_trial', 'bono_dias', 'recarga_tokens',
                    'cambiar_estado', 'desvincular_whatsapp', 'eliminar_cuenta',
                    'conectar_numero'));

do $comprobar$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'lr_agente_admin_logs_accion_valida'
       and pg_get_constraintdef(oid) like '%conectar_numero%'
  ) then
    raise exception 'La bitácora no admite conectar_numero';
  end if;
end $comprobar$;

commit;
