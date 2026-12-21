-- 440 · Ubicación y documentos para el Formato inteligente — se puede repetir sin problema.
-- Dos formatos nuevos que la IA puede elegir cuando el negocio cargó el dato:
--   · Ubicación: el pin de la tienda (nombre, dirección y coordenadas).
--   · Documento: hasta 5 PDF (tabla de tallas, catálogo, garantía…) con una línea que dice cuándo enviarlos.
-- Qué deja este SQL:
--   · lr_suite_agenda_config.ubicacion_nombre / ubicacion_direccion / ubicacion_lat / ubicacion_lng
--   · lr_suite_agenda_config.documentos_ia (jsonb): [{nombre, cuando, ruta, archivo}], máximo 5.
--   · Bucket privado «documentos-agente»: solo PDF, máximo 5 MB. Ruta = {tenant_id}/docs/{archivo}.
--   · Cada negocio ve, sube y borra únicamente dentro de su carpeta.
-- Correr en el proyecto del Agente (dnoifkzzmclwlrgthojn), no en lr-suite-pendientes.
-- Requiere antes la función lr_agente_mis_tenants() y la tabla lr_suite_agenda_config.

begin;

do $ubidoc$
declare
  v_politica text;
begin
  if to_regprocedure('public.lr_agente_mis_tenants()') is null then
    raise exception 'Falta public.lr_agente_mis_tenants(). Ejecuta antes producto/BBDD/00-portero.sql';
  end if;
  if to_regclass('public.lr_suite_agenda_config') is null then
    raise exception 'Falta la tabla lr_suite_agenda_config.';
  end if;

  execute 'alter table public.lr_suite_agenda_config add column if not exists ubicacion_nombre text not null default ''''';
  execute 'alter table public.lr_suite_agenda_config add column if not exists ubicacion_direccion text not null default ''''';
  execute 'alter table public.lr_suite_agenda_config add column if not exists ubicacion_lat numeric(9,6)';
  execute 'alter table public.lr_suite_agenda_config add column if not exists ubicacion_lng numeric(9,6)';
  execute 'alter table public.lr_suite_agenda_config add column if not exists documentos_ia jsonb not null default ''[]''::jsonb';

  execute 'alter table public.lr_suite_agenda_config drop constraint if exists lr_suite_agenda_config_ubicacion_check';
  execute $c$
    alter table public.lr_suite_agenda_config add constraint lr_suite_agenda_config_ubicacion_check check (
      char_length(ubicacion_nombre) <= 120
      and char_length(ubicacion_direccion) <= 300
      and ((ubicacion_lat is null and ubicacion_lng is null)
           or (ubicacion_lat between -90 and 90 and ubicacion_lng between -180 and 180))
    )
  $c$;
  execute 'alter table public.lr_suite_agenda_config drop constraint if exists lr_suite_agenda_config_documentos_check';
  execute $c$
    alter table public.lr_suite_agenda_config add constraint lr_suite_agenda_config_documentos_check check (
      jsonb_typeof(documentos_ia) = 'array' and jsonb_array_length(documentos_ia) <= 5
    )
  $c$;

  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('documentos-agente', 'documentos-agente', false, 5242880, array['application/pdf'])
  on conflict (id) do update
    set public = false, file_size_limit = 5242880, allowed_mime_types = array['application/pdf'];

  foreach v_politica in array array['documentos lee', 'documentos sube', 'documentos borra'] loop
    execute format('drop policy if exists %I on storage.objects', v_politica);
  end loop;
  execute $p$create policy "documentos lee" on storage.objects for select to authenticated
    using (bucket_id = 'documentos-agente'
           and (storage.foldername(name))[1] in (select t::text from public.lr_agente_mis_tenants() t)
           and (storage.foldername(name))[2] = 'docs')$p$;
  execute $p$create policy "documentos sube" on storage.objects for insert to authenticated
    with check (bucket_id = 'documentos-agente'
           and (storage.foldername(name))[1] in (select t::text from public.lr_agente_mis_tenants() t)
           and (storage.foldername(name))[2] = 'docs')$p$;
  execute $p$create policy "documentos borra" on storage.objects for delete to authenticated
    using (bucket_id = 'documentos-agente'
           and (storage.foldername(name))[1] in (select t::text from public.lr_agente_mis_tenants() t)
           and (storage.foldername(name))[2] = 'docs')$p$;
end $ubidoc$;

commit;
