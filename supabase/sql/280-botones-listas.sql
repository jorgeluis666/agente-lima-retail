-- 280 · Ajustes de botones y listas de WhatsApp
--
-- Añade dos ajustes por negocio a lr_suite_agenda_config (los otros tres —botones automáticos,
-- memoria del historial y acción ante «sí» ambiguo— ya los creó 270). Se puede correr más de una
-- vez y se corre ANTES de desplegar webhook-whatsapp.

alter table public.lr_suite_agenda_config
  add column if not exists umbral_lista integer not null default 4,
  add column if not exists boton_ver_ambos boolean not null default true;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'lr_suite_agenda_config_umbral_chk') then
    alter table public.lr_suite_agenda_config
      add constraint lr_suite_agenda_config_umbral_chk check (umbral_lista between 2 and 10);
  end if;
end $$;

-- Comprobación (debe devolver 2 filas):
-- select column_name from information_schema.columns
--  where table_name = 'lr_suite_agenda_config' and column_name in ('umbral_lista','boton_ver_ambos');
