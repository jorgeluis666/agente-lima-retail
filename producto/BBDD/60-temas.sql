-- Los temas propios del agente: reglas «Siempre / Nunca» que se activan solo cuando el cliente
-- escribe ciertas palabras (hasta 5 temas por cuenta).
--
-- ⚠️ ESTE ARCHIVO NO SE APLICA AL PROYECTO DE LA AGENCIA. ⚠️ Ver la cabecera de 00-portero.sql.
--
-- Qué trae
--   `lr_agente_temas`: un tema por fila. El dueño le pone un nombre (3 a 40 letras), de 1 a 10
--   palabras que lo activan (3 a 30 letras cada una) y de 1 a 10 reglas entre «Siempre» y «Nunca»
--   (3 a 300 letras cada una). Un trigger pone el tope de 5 temas por cuenta y las longitudes de
--   cada palabra y de cada regla, que un CHECK no puede mirar dentro de un arreglo: así los límites
--   valen también para quien escriba sin pasar por el panel.
--
-- Qué NO cambia
--   Las reglas duras del agente (no inventar precios, no confirmar pagos, no prometer «gratis») no
--   dependen de los temas: se aplican después, a cada borrador, sea cual sea el tema que se activó.
--
-- Es idempotente: sirve para el instalador y también para correrlo solo en un proyecto que ya tiene
-- el esquema. Se ejecuta DESPUÉS de 00-portero.sql (el portero) y de 40-motor.sql.
begin;
do $temas$
declare
  v_politica text;
begin
  if to_regprocedure('public.lr_agente_mis_tenants()') is null then
    raise exception 'Falta public.lr_agente_mis_tenants(). Ejecuta antes producto/BBDD/00-portero.sql';
  end if;
  execute $t$
    create table if not exists public.lr_agente_temas (
      id        uuid primary key default gen_random_uuid(),
      tenant_id uuid not null references public.lr_agente_tenants(id) on delete cascade,
      nombre    text not null check (char_length(btrim(nombre)) between 3 and 40),
      palabras  text[] not null check (cardinality(palabras) between 1 and 10),
      siempre   text[] not null default '{}',
      nunca     text[] not null default '{}',
      orden     integer not null default 0,
      creado_at timestamptz not null default now(),
      check (cardinality(siempre) + cardinality(nunca) between 1 and 10)
    )
  $t$;
  execute 'create index if not exists lr_agente_temas_tenant_idx on public.lr_agente_temas (tenant_id, orden)';
  execute $f$
    create or replace function public.lr_agente_temas_valida()
    returns trigger
    language plpgsql
    set search_path = ''
    as $fn$
    declare
      x text;
    begin
      foreach x in array new.palabras loop
        if x is null or char_length(btrim(x)) not between 3 and 30 then
          raise exception 'Cada palabra que activa un tema debe tener entre 3 y 30 letras.'
            using errcode = 'check_violation';
        end if;
      end loop;
      foreach x in array new.siempre || new.nunca loop
        if x is null or char_length(btrim(x)) not between 3 and 300 then
          raise exception 'Cada regla debe tener entre 3 y 300 letras.'
            using errcode = 'check_violation';
        end if;
      end loop;
      perform pg_advisory_xact_lock(hashtextextended(new.tenant_id::text || '/temas', 0));
      if (select count(*) from public.lr_agente_temas t
           where t.tenant_id = new.tenant_id and t.id is distinct from new.id) >= 5 then
        raise exception 'Ya tienes 5 temas, que es el máximo. Borra uno antes de añadir otro.'
          using errcode = 'check_violation';
      end if;
      return new;
    end
    $fn$
  $f$;
  execute 'drop trigger if exists lr_agente_temas_valida on public.lr_agente_temas';
  execute 'create trigger lr_agente_temas_valida
             before insert or update on public.lr_agente_temas
             for each row execute function public.lr_agente_temas_valida()';
  execute 'alter table public.lr_agente_temas enable row level security';
  execute 'revoke all on public.lr_agente_temas from anon';
  execute 'grant select, insert, update, delete on public.lr_agente_temas to authenticated';
  foreach v_politica in array array['producto lee', 'producto inserta', 'producto actualiza', 'producto borra'] loop
    execute format('drop policy if exists %I on public.lr_agente_temas', v_politica);
  end loop;
  execute 'create policy "producto lee" on public.lr_agente_temas for select to authenticated
             using (tenant_id in (select public.lr_agente_mis_tenants()))';
  execute 'create policy "producto inserta" on public.lr_agente_temas for insert to authenticated
             with check (tenant_id in (select public.lr_agente_mis_tenants()))';
  execute 'create policy "producto actualiza" on public.lr_agente_temas for update to authenticated
             using (tenant_id in (select public.lr_agente_mis_tenants()))
             with check (tenant_id in (select public.lr_agente_mis_tenants()))';
  execute 'create policy "producto borra" on public.lr_agente_temas for delete to authenticated
             using (tenant_id in (select public.lr_agente_mis_tenants()))';
end $temas$;
commit;
