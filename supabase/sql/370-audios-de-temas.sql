-- 370 · Nota de voz por tema — se puede repetir sin problema.
-- Un tema puede llevar un audio que el agente enviará cuando el cliente mencione una de sus palabras
-- (esa parte llega después). Este SQL deja listo solo el almacenamiento y las columnas:
--   · Bucket privado «audios-agente»: solo audio, máximo 4 MB. Ruta = {tenant_id}/temas/{archivo}.
--   · Cada negocio ve, sube y borra únicamente dentro de su carpeta.
--   · lr_agente_temas.audio_ruta y audio_nombre (opcionales). La ruta debe empezar por el id del negocio.
-- Correr en el proyecto del Agente (dnoifkzzmclwlrgthojn), no en lr-suite-pendientes.
-- Requiere antes el SQL 180 (función lr_agente_mis_tenants) y el 330 (tabla de temas).

begin;

do $audios$
declare
  v_politica text;
begin
  if to_regprocedure('public.lr_agente_mis_tenants()') is null then
    raise exception 'Falta public.lr_agente_mis_tenants(). Ejecuta antes producto/BBDD/00-portero.sql';
  end if;
  if to_regclass('public.lr_agente_temas') is null then
    raise exception 'Falta la tabla lr_agente_temas. Ejecuta antes el SQL 330.';
  end if;

  execute 'alter table public.lr_agente_temas add column if not exists audio_ruta text';
  execute 'alter table public.lr_agente_temas add column if not exists audio_nombre text';

  execute 'alter table public.lr_agente_temas drop constraint if exists lr_agente_temas_audio_check';
  execute $c$
    alter table public.lr_agente_temas add constraint lr_agente_temas_audio_check check (
      (audio_ruta is null and audio_nombre is null)
      or (audio_ruta is not null
          and char_length(audio_ruta) between 10 and 200
          and left(audio_ruta, char_length(tenant_id::text) + 7) = tenant_id::text || '/temas/'
          and audio_ruta !~ '\.\.'
          and (audio_nombre is null or char_length(audio_nombre) between 1 and 120))
    )
  $c$;

  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('audios-agente', 'audios-agente', false, 4194304,
          array['audio/ogg', 'audio/opus', 'audio/mp4', 'audio/mpeg', 'audio/aac', 'audio/amr'])
  on conflict (id) do update
    set public = false, file_size_limit = 4194304,
        allowed_mime_types = array['audio/ogg', 'audio/opus', 'audio/mp4', 'audio/mpeg', 'audio/aac', 'audio/amr'];

  foreach v_politica in array array['audios lee', 'audios sube', 'audios borra'] loop
    execute format('drop policy if exists %I on storage.objects', v_politica);
  end loop;
  execute $p$create policy "audios lee" on storage.objects for select to authenticated
    using (bucket_id = 'audios-agente'
           and (storage.foldername(name))[1] in (select t::text from public.lr_agente_mis_tenants() t)
           and (storage.foldername(name))[2] = 'temas')$p$;
  execute $p$create policy "audios sube" on storage.objects for insert to authenticated
    with check (bucket_id = 'audios-agente'
           and (storage.foldername(name))[1] in (select t::text from public.lr_agente_mis_tenants() t)
           and (storage.foldername(name))[2] = 'temas')$p$;
  execute $p$create policy "audios borra" on storage.objects for delete to authenticated
    using (bucket_id = 'audios-agente'
           and (storage.foldername(name))[1] in (select t::text from public.lr_agente_mis_tenants() t)
           and (storage.foldername(name))[2] = 'temas')$p$;
end $audios$;

commit;
