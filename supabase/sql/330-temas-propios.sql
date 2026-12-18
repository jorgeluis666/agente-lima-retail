-- 330 · Temas propios del agente (etapa 5)
--
-- Un tema es una tarjeta que crea el dueño desde «Mejora tu Agente → Reglas por tema»: un nombre, las
-- palabras del cliente que lo activan y sus reglas «Siempre» y «Nunca». Cuando el cliente escribe una
-- de esas palabras, el agente lee las reglas de ese tema, y solo entonces.
--
-- Va al proyecto de Supabase del producto (agente.limaretail.com) y a ningún otro. Se corre en el
-- editor SQL pegándolo ENTERO y sin nada seleccionado; después se corre 330-verificacion.sql, que debe
-- decir OK en todas las filas. Se puede correr más de una vez. Se ejecuta DESPUÉS de 00-portero.sql y
-- 40-motor.sql.
--
-- Qué NO cambia
--   Las reglas duras del agente (no inventar precios, no confirmar pagos, no prometer «gratis») no
--   salen de aquí ni dependen de los temas: se aplican después, a cada borrador, sea cual sea el tema
--   que se cargó. Una regla del dueño que las contradiga no las desactiva.
begin;

do $temas$
declare
  v_politica text;
begin
  if to_regprocedure('public.lr_agente_mis_tenants()') is null then
    raise exception 'Falta public.lr_agente_mis_tenants(). Ejecuta antes producto/BBDD/00-portero.sql';
  end if;

  -- Sin default en tenant_id, igual que el resto del producto: una fila a la que se le olvide el
  -- cliente tiene que fallar, no acabar en la cuenta de otro.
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

  -- Lo que un `check` no puede comprobar: el largo de cada palabra y de cada regla, y el tope de 5
  -- temas por cuenta. Va en la base y no solo en el panel: el panel es la comodidad, la base es la
  -- garantía (una llamada directa a la API se salta el panel).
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
      -- Dos altas simultáneas leerían las dos «cuatro» y pasarían las dos: se serializan por cuenta.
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

  -- Las cuatro políticas del producto, con la misma forma que 10-politicas.sql.
  execute 'alter table public.lr_agente_temas enable row level security';
  execute 'revoke all on public.lr_agente_temas from anon';
  execute 'grant select, insert, update, delete on public.lr_agente_temas to authenticated';
  foreach v_politica in array array['producto lee', 'producto inserta', 'producto actualiza', 'producto borra'] loop
    execute format('drop policy if exists %I on public.lr_agente_temas', v_politica);
  end loop;
  execute 'create policy "producto lee" on public.lr_agente_temas for select to authenticated
             using (tenant_id in (select public.lr_agente_mis_tenants()))';
  -- Insert y update comprueban el tenant_id nuevo: sin eso se podrían escribir temas en el agente de
  -- otro cliente, o mover uno propio a casa ajena.
  execute 'create policy "producto inserta" on public.lr_agente_temas for insert to authenticated
             with check (tenant_id in (select public.lr_agente_mis_tenants()))';
  execute 'create policy "producto actualiza" on public.lr_agente_temas for update to authenticated
             using (tenant_id in (select public.lr_agente_mis_tenants()))
             with check (tenant_id in (select public.lr_agente_mis_tenants()))';
  execute 'create policy "producto borra" on public.lr_agente_temas for delete to authenticated
             using (tenant_id in (select public.lr_agente_mis_tenants()))';
end $temas$;

commit;
