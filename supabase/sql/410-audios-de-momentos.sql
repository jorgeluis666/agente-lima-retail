-- 410 · Nota de voz por momento (Productos y venta, Cobro y pago) — se puede repetir sin problema.
-- Igual que el audio de cada tema (SQL 370), pero para los dos momentos fijos del agente:
--   · Tabla lr_agente_momentos_audios: un audio por negocio y momento ('catalogo' o 'cobro').
--   · Las mismas cuatro políticas del producto; la ruta debe empezar por {tenant_id}/momentos/.
--   · El bucket «audios-agente» ya existe (SQL 370): solo se amplían sus políticas para que cada
--     negocio también vea, suba y borre dentro de su carpeta «momentos».
-- Correr en el proyecto del Agente (dnoifkzzmclwlrgthojn), no en lr-suite-pendientes.
-- Requiere antes el SQL 180 (lr_agente_mis_tenants) y el 370 (bucket de audios).

begin;

do $momentos$
declare
  v_politica text;
begin
  if to_regprocedure('public.lr_agente_mis_tenants()') is null then
    raise exception 'Falta public.lr_agente_mis_tenants(). Ejecuta antes producto/BBDD/00-portero.sql';
  end if;
  if not exists (select 1 from storage.buckets where id = 'audios-agente') then
    raise exception 'Falta el bucket audios-agente. Ejecuta antes el SQL 370.';
  end if;

  execute $t$
    create table if not exists public.lr_agente_momentos_audios (
      tenant_id    uuid not null references public.lr_agente_tenants(id) on delete cascade,
      momento      text not null check (momento in ('catalogo', 'cobro')),
      audio_ruta   text not null,
      audio_nombre text,
      creado_at    timestamptz not null default now(),
      primary key (tenant_id, momento),
      check (char_length(audio_ruta) between 10 and 200
             and left(audio_ruta, char_length(tenant_id::text) + 10) = tenant_id::text || '/momentos/'
             and audio_ruta !~ '\.\.'
             and (audio_nombre is null or char_length(audio_nombre) between 1 and 120))
    )
  $t$;

  execute 'alter table public.lr_agente_momentos_audios enable row level security';
  execute 'revoke all on public.lr_agente_momentos_audios from anon';
  execute 'grant select, insert, update, delete on public.lr_agente_momentos_audios to authenticated';
  foreach v_politica in array array['producto lee', 'producto inserta', 'producto actualiza', 'producto borra'] loop
    execute format('drop policy if exists %I on public.lr_agente_momentos_audios', v_politica);
  end loop;
  execute 'create policy "producto lee" on public.lr_agente_momentos_audios for select to authenticated
             using (tenant_id in (select public.lr_agente_mis_tenants()))';
  execute 'create policy "producto inserta" on public.lr_agente_momentos_audios for insert to authenticated
             with check (tenant_id in (select public.lr_agente_mis_tenants()))';
  execute 'create policy "producto actualiza" on public.lr_agente_momentos_audios for update to authenticated
             using (tenant_id in (select public.lr_agente_mis_tenants()))
             with check (tenant_id in (select public.lr_agente_mis_tenants()))';
  execute 'create policy "producto borra" on public.lr_agente_momentos_audios for delete to authenticated
             using (tenant_id in (select public.lr_agente_mis_tenants()))';

  -- El bucket: la carpeta del negocio ahora admite «temas» y «momentos».
  foreach v_politica in array array['audios lee', 'audios sube', 'audios borra'] loop
    execute format('drop policy if exists %I on storage.objects', v_politica);
  end loop;
  execute $p$create policy "audios lee" on storage.objects for select to authenticated
    using (bucket_id = 'audios-agente'
           and (storage.foldername(name))[1] in (select t::text from public.lr_agente_mis_tenants() t)
           and (storage.foldername(name))[2] in ('temas', 'momentos'))$p$;
  execute $p$create policy "audios sube" on storage.objects for insert to authenticated
    with check (bucket_id = 'audios-agente'
           and (storage.foldername(name))[1] in (select t::text from public.lr_agente_mis_tenants() t)
           and (storage.foldername(name))[2] in ('temas', 'momentos'))$p$;
  execute $p$create policy "audios borra" on storage.objects for delete to authenticated
    using (bucket_id = 'audios-agente'
           and (storage.foldername(name))[1] in (select t::text from public.lr_agente_mis_tenants() t)
           and (storage.foldername(name))[2] in ('temas', 'momentos'))$p$;
end $momentos$;

commit;
