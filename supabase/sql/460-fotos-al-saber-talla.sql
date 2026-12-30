-- 460 · Mandar las fotos apenas se sabe la talla — se puede repetir sin problema.
-- Agrega dos columnas a lr_suite_agenda_config:
--   · fotos_al_saber_talla: con true, si el cliente solo dice su talla salen las fotos de lo disponible.
--     Apagado por defecto: nada cambia para ningún negocio hasta que lo enciendan.
--   · pregunta_tras_fotos: lo que se pregunta después (opcional, hasta 200 caracteres).
-- Correr en el proyecto del Agente (dnoifkzzmclwlrgthojn), no en lr-suite-pendientes.

begin;

alter table public.lr_suite_agenda_config
  add column if not exists fotos_al_saber_talla boolean not null default false;
alter table public.lr_suite_agenda_config
  add column if not exists pregunta_tras_fotos text;
alter table public.lr_suite_agenda_config
  drop constraint if exists lr_suite_agenda_config_pregunta_fotos_check;
alter table public.lr_suite_agenda_config
  add constraint lr_suite_agenda_config_pregunta_fotos_check
  check (pregunta_tras_fotos is null or length(pregunta_tras_fotos) <= 200);

commit;
