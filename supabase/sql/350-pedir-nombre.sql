-- 350 · Pedir el nombre del cliente al empezar — se puede repetir sin problema.
-- Agrega dos columnas a lr_suite_agenda_config:
--   · pedir_nombre: con true, la primera respuesta de una conversación nueva es solo la pregunta del nombre.
--     Apagado por defecto: nada cambia para ningún negocio hasta que lo enciendan.
--   · pregunta_nombre: cómo lo pregunta el negocio (opcional, hasta 200 caracteres). Vacío = frase genérica.
-- Correr en el proyecto del Agente (dnoifkzzmclwlrgthojn), no en lr-suite-pendientes.

begin;

alter table public.lr_suite_agenda_config
  add column if not exists pedir_nombre boolean not null default false;
alter table public.lr_suite_agenda_config
  add column if not exists pregunta_nombre text;
alter table public.lr_suite_agenda_config
  drop constraint if exists lr_suite_agenda_config_pregunta_nombre_check;
alter table public.lr_suite_agenda_config
  add constraint lr_suite_agenda_config_pregunta_nombre_check
  check (pregunta_nombre is null or length(pregunta_nombre) <= 200);

commit;
