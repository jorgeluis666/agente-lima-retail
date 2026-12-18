-- 320 · Reglas por módulo del agente e interruptor por módulo (etapa 3)
--
-- COPIA EXACTA de producto/BBDD/50-modulos.sql del repositorio de LR Suite (commit 102ceba). No se edita
-- aquí: si cambia, cambia allí primero y este archivo se vuelve a copiar entero, para que el proyecto
-- del producto no tenga dos versiones del mismo esquema. Lo que sigue a esta cabecera es el original.
--
-- Va al proyecto de Supabase del producto (agente.limaretail.com) y a ningún otro. Se corre en el
-- editor SQL pegándolo ENTERO y sin nada seleccionado; después se corre 320-verificacion.sql, que debe
-- decir OK en todas las filas. Se puede correr más de una vez.
--
-- Esta es la columna «modulos_activos» (un interruptor por módulo, que el dueño mueve desde «Mejora tu
-- Agente»). No es el interruptor «prompt_por_modulos» del 310, que decide si el agente carga o no el
-- prompt por módulos en toda la cuenta.
-- ─────────────────────────────────────────────────────────────────────────────────────────────
-- Los módulos del agente: reglas «Siempre / Nunca» por módulo y un interruptor por módulo.
--
-- ⚠️ ESTE ARCHIVO NO SE APLICA AL PROYECTO DE LA AGENCIA. ⚠️ Ver la cabecera de 00-portero.sql.
--
-- Qué trae
--   1. `lr_agente_modulos_reglas`: las reglas que el dueño escribe para UN módulo del agente
--      (`catalogo`, `cobro`, `pedido`, `humano`), una fila por regla.
--   2. `lr_suite_agenda_config.modulos_activos`: qué módulos tiene encendidos cada cuenta.
--
-- Por qué el interruptor va en `lr_suite_agenda_config` y no en `lr_agente_tenants`
--   `lr_agente_tenants` es de solo lectura para el cliente (30-planes.sql), a propósito: si no, se
--   pondría `plan_activo = true` desde el navegador. Un interruptor que el dueño tiene que poder
--   mover desde «Mejora tu Agente» no puede vivir ahí. `lr_suite_agenda_config` ya es una fila por
--   cuenta, el cliente ya la escribe con sus cuatro políticas «producto …», y el bloque de
--   estándares del agente se lee de la misma cuenta.
--
-- Qué NO cambia
--   Las reglas duras del agente (no inventar precios, no confirmar pagos, no prometer «gratis») no
--   salen de aquí ni dependen de estas reglas: se aplican después, a cada borrador, sea cual sea el
--   módulo que se cargó. Una regla del dueño que las contradiga no las desactiva.
--
-- Es idempotente: sirve para el instalador y también para correrlo solo en un proyecto que ya tiene
-- el esquema. Se ejecuta DESPUÉS de 00-portero.sql y 40-motor.sql.
begin;

do $modulos$
declare
  v_politica text;
begin
  if to_regprocedure('public.lr_agente_mis_tenants()') is null then
    raise exception 'Falta public.lr_agente_mis_tenants(). Ejecuta antes producto/BBDD/00-portero.sql';
  end if;
  if to_regclass('public.lr_suite_agenda_config') is null then
    raise exception 'Falta public.lr_suite_agenda_config. Ejecuta antes los pasos 2 y 3 de INSTALAR.md';
  end if;

  -- ── 1. Las reglas por módulo ───────────────────────────────────────────────
  -- Sin default en tenant_id, igual que el resto del producto (40-motor.sql lo quitó de todas): una
  -- fila a la que se le olvide el cliente tiene que fallar, no acabar en la cuenta de otro.
  execute $t$
    create table if not exists public.lr_agente_modulos_reglas (
      id        uuid primary key default gen_random_uuid(),
      tenant_id uuid not null references public.lr_agente_tenants(id) on delete cascade,
      modulo    text not null check (modulo in ('catalogo', 'cobro', 'pedido', 'humano')),
      tipo      text not null check (tipo in ('siempre', 'nunca')),
      texto     text not null check (char_length(btrim(texto)) between 3 and 300),
      orden     integer not null default 0,
      creado_at timestamptz not null default now()
    )
  $t$;
  execute 'create index if not exists lr_agente_modulos_reglas_tenant_idx
             on public.lr_agente_modulos_reglas (tenant_id, modulo, tipo, orden)';

  -- El tope: 10 reglas por módulo y por cuenta, entre «siempre» y «nunca». Un `check` no puede
  -- contar filas, y el prompt no debe crecer sin control, así que lo hace un trigger. Va en la base y
  -- no solo en el panel: el panel es la comodidad, la base es la garantía (una llamada directa a la
  -- API se salta el panel).
  execute $f$
    create or replace function public.lr_agente_modulos_reglas_tope()
    returns trigger
    language plpgsql
    set search_path = ''
    as $fn$
    begin
      -- Dos altas simultáneas leerían las dos «nueve» y pasarían las dos: se serializan por
      -- cuenta y módulo.
      perform pg_advisory_xact_lock(hashtextextended(new.tenant_id::text || '/' || new.modulo, 0));
      if (select count(*) from public.lr_agente_modulos_reglas r
           where r.tenant_id = new.tenant_id and r.modulo = new.modulo
             and r.id is distinct from new.id) >= 10 then
        raise exception 'El módulo % ya tiene 10 reglas, que es el máximo. Borra una antes de añadir otra.', new.modulo
          using errcode = 'check_violation';
      end if;
      return new;
    end
    $fn$
  $f$;
  execute 'drop trigger if exists lr_agente_modulos_reglas_tope on public.lr_agente_modulos_reglas';
  -- En el update solo cuenta si la regla cambia de cuenta o de módulo; editar el texto no suma.
  execute 'create trigger lr_agente_modulos_reglas_tope
             before insert or update of tenant_id, modulo on public.lr_agente_modulos_reglas
             for each row execute function public.lr_agente_modulos_reglas_tope()';

  -- Las cuatro políticas del producto, con la misma forma que 10-politicas.sql.
  execute 'alter table public.lr_agente_modulos_reglas enable row level security';
  execute 'revoke all on public.lr_agente_modulos_reglas from anon';
  execute 'grant select, insert, update, delete on public.lr_agente_modulos_reglas to authenticated';
  foreach v_politica in array array['producto lee', 'producto inserta', 'producto actualiza', 'producto borra'] loop
    execute format('drop policy if exists %I on public.lr_agente_modulos_reglas', v_politica);
  end loop;
  execute 'create policy "producto lee" on public.lr_agente_modulos_reglas for select to authenticated
             using (tenant_id in (select public.lr_agente_mis_tenants()))';
  -- Insert y update comprueban el tenant_id nuevo: sin eso se podrían escribir reglas en el agente
  -- de otro cliente, o mover una propia a casa ajena.
  execute 'create policy "producto inserta" on public.lr_agente_modulos_reglas for insert to authenticated
             with check (tenant_id in (select public.lr_agente_mis_tenants()))';
  execute 'create policy "producto actualiza" on public.lr_agente_modulos_reglas for update to authenticated
             using (tenant_id in (select public.lr_agente_mis_tenants()))
             with check (tenant_id in (select public.lr_agente_mis_tenants()))';
  execute 'create policy "producto borra" on public.lr_agente_modulos_reglas for delete to authenticated
             using (tenant_id in (select public.lr_agente_mis_tenants()))';

  -- ── 2. El interruptor por módulo ───────────────────────────────────────────
  -- Por defecto los cuatro encendidos, así que ninguna cuenta existente cambia de comportamiento.
  -- El `check` evita que un valor mal escrito apague un módulo sin que nadie lo vea: una clave que
  -- no existe se rechaza en lugar de quedarse como un «activo» que no hace nada.
  execute $c$
    alter table public.lr_suite_agenda_config
      add column if not exists modulos_activos text[] not null
        default array['catalogo', 'cobro', 'pedido', 'humano']
  $c$;
  execute 'alter table public.lr_suite_agenda_config
             drop constraint if exists lr_suite_agenda_config_modulos_activos_check';
  execute $c$
    alter table public.lr_suite_agenda_config
      add constraint lr_suite_agenda_config_modulos_activos_check
      check (modulos_activos <@ array['catalogo', 'cobro', 'pedido', 'humano'])
  $c$;
end $modulos$;

commit;
