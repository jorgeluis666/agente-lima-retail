-- 270 · Estado ligero de la conversación y ajustes de velocidad del agente
--
-- Qué hace: guarda en cada conversación qué se ofreció en el último turno (por ejemplo «ver la foto»)
-- y qué modelos se mostraron, para que un «sí» corto se resuelva sin volver a listar. Y añade tres
-- ajustes por negocio: botones interactivos, memoria del historial y qué hacer ante un «sí» ambiguo.
--
-- Es seguro correrlo más de una vez. Se corre ANTES de desplegar webhook-whatsapp.

alter table public.lr_suite_agenda_conversaciones
  add column if not exists estado_ia jsonb not null default '{}'::jsonb;

alter table public.lr_suite_agenda_config
  add column if not exists usar_botones boolean not null default true,
  add column if not exists ventana_historial integer not null default 6,
  add column if not exists accion_si_foto text not null default 'fotos';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'lr_suite_agenda_config_ventana_chk') then
    alter table public.lr_suite_agenda_config
      add constraint lr_suite_agenda_config_ventana_chk check (ventana_historial between 4 and 12);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'lr_suite_agenda_config_accion_chk') then
    alter table public.lr_suite_agenda_config
      add constraint lr_suite_agenda_config_accion_chk check (accion_si_foto in ('fotos', 'botones', 'preguntar'));
  end if;
end $$;

-- Comprobación (debe devolver 4 filas):
-- select table_name, column_name from information_schema.columns
--  where (table_name = 'lr_suite_agenda_conversaciones' and column_name = 'estado_ia')
--     or (table_name = 'lr_suite_agenda_config' and column_name in ('usar_botones','ventana_historial','accion_si_foto'));
