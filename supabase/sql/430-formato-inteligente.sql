-- 430 · Formato inteligente de la respuesta
--
-- Dos ajustes por negocio en lr_suite_agenda_config:
--   formato_ia        — deja que la IA elija el formato (texto, botones, lista, carrusel, solo audio). Apagado por defecto.
--   formato_criterio  — una regla propia del dueño, opcional (máximo 600 caracteres).
-- Se puede correr más de una vez y se corre ANTES de desplegar webhook-whatsapp.

alter table public.lr_suite_agenda_config
  add column if not exists formato_ia boolean not null default false,
  add column if not exists formato_criterio text not null default '';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'lr_suite_agenda_config_formato_chk') then
    alter table public.lr_suite_agenda_config
      add constraint lr_suite_agenda_config_formato_chk check (char_length(formato_criterio) <= 600);
  end if;
end $$;
