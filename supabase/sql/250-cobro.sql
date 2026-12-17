-- 250 · Cómo cobras: los datos de cobro del negocio (Yape, Plin, cuenta, abono).
--
-- Qué hace:
--   Agrega `datos_cobro` (jsonb) a lr_suite_agenda_config. El agente de WhatsApp se lo da al comprador
--   cuando quiere pagar, y el panel («Mejora tu Agente → Cómo cobras») lo edita. NO guarda secretos:
--   son los datos que el negocio le diría a un cliente por teléfono (un número de Yape, una cuenta).
-- No cambia RLS ni toca datos existentes: los negocios de hoy quedan con `{}`.
--
-- ORDEN: corre esto ANTES de desplegar webhook-whatsapp y asistente-catalogo, y antes de publicar el panel.
-- El panel no escribe la columna hasta que existe (la detecta al leer la fila).
--
-- Revertir:
--   alter table public.lr_suite_agenda_config drop constraint if exists lr_suite_agenda_config_datos_cobro_ok;
--   alter table public.lr_suite_agenda_config drop column if exists datos_cobro;

begin;

do $guarda$ begin
  if to_regclass('public.lr_suite_agenda_config') is null then raise exception 'Falta lr_suite_agenda_config.'; end if;
end $guarda$;

alter table public.lr_suite_agenda_config
  add column if not exists datos_cobro jsonb not null default '{}'::jsonb;

alter table public.lr_suite_agenda_config drop constraint if exists lr_suite_agenda_config_datos_cobro_ok;
alter table public.lr_suite_agenda_config add constraint lr_suite_agenda_config_datos_cobro_ok
  check (jsonb_typeof(datos_cobro) = 'object' and length(datos_cobro::text) <= 3000);

commit;
