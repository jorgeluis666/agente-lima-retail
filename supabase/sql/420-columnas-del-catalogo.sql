-- 420 · Columnas del catálogo que el dueño crea y ordena.
-- Qué hace: agrega UNA columna jsonb a la configuración del negocio con la lista de columnas de la tabla
--   «Catálogo de Productos» (nombre, tipo, orden, si se ve). Los valores de cada producto siguen en su
--   campo `atributos`: no se toca ningún producto ni se crea una columna por cliente.
-- Seguro de repetir: usa «if not exists». Corre en el SQL Editor del proyecto del PRODUCTO (dnoifkzzmclwlrgthojn).
alter table public.lr_suite_agenda_config
  add column if not exists columnas_catalogo jsonb not null default '[]'::jsonb;

alter table public.lr_suite_agenda_config
  drop constraint if exists lr_columnas_catalogo_chk;
alter table public.lr_suite_agenda_config
  add constraint lr_columnas_catalogo_chk
  check (jsonb_typeof(columnas_catalogo) = 'array' and jsonb_array_length(columnas_catalogo) <= 16);

comment on column public.lr_suite_agenda_config.columnas_catalogo is
  'Columnas de la tabla del catálogo: [{key,label,tipo,orden,visible,base}]. El dato de cada producto vive en atributos.<key>.';
