-- 390 · El botón «Sugerir con IA» en los campos de texto: su prompt maestro vive en la misma tabla que el del
-- asistente de configuración (380), con una clave más. Se puede repetir.
-- Requiere el SQL 380. Correr en el proyecto del Agente (dnoifkzzmclwlrgthojn).

begin;

do $cfg$
begin
  if to_regclass('public.lr_agente_prompt_versiones') is null then
    raise exception 'Falta public.lr_agente_prompt_versiones. Ejecuta antes supabase/sql/380-asistente-configuracion.sql';
  end if;
end $cfg$;

alter table public.lr_agente_prompt_versiones drop constraint if exists lr_agente_prompt_versiones_clave_check;
alter table public.lr_agente_prompt_versiones
  add constraint lr_agente_prompt_versiones_clave_check
  check (clave in ('asistente_configuracion', 'asistente_campo'));

commit;
