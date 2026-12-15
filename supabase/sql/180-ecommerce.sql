-- ═══════════════════════════════════════════════════════
-- Comercio por WhatsApp · Entrega 1: modalidad + base de catálogo, eventos y pedidos
--
-- Aditivo y repetible. Las cuentas actuales quedan en 'servicios' (default de la columna): su
-- comportamiento no cambia. NO toca citas, recordatorios ni la tabla de consumo existente.
--
-- Escrituras: SOLO el servidor (service_role). El navegador únicamente lee, y solo lo de su
-- negocio (lr_agente_mis_tenants). Quien confirma o anula una venta es un administrador o
-- una integración de pago verificada; nunca un mensaje del comprador.
--
-- Fuera de este archivo (no inventado aquí): tablas de Anuncios (190), reserva de tokens del
-- asistente de catálogo, limpieza de fotos huérfanas.
--
-- Reversión: al final, comentada. No borra ventas ni catálogos.
-- ═══════════════════════════════════════════════════════

begin;

do $guarda$ begin
  if to_regprocedure('public.lr_agente_mis_tenants()') is null then
    raise exception 'Falta public.lr_agente_mis_tenants().';
  end if;
  if to_regprocedure('public.lr_agente_descontar_tokens(uuid,bigint,bigint,bigint,numeric)') is null then
    raise exception 'Falta lr_agente_descontar_tokens (140-ventas.sql).';
  end if;
end $guarda$;

-- ── 1. Modalidad ───────────────────────────────────────
alter table public.lr_agente_tenants
  add column if not exists modo_negocio text not null default 'servicios';
alter table public.lr_agente_tenants drop constraint if exists lr_agente_tenants_modo_valido;
alter table public.lr_agente_tenants add constraint lr_agente_tenants_modo_valido
  check (modo_negocio in ('servicios', 'ecommerce'));

-- ¿Administra este negocio quien llama? 'admin' (quien contrató) y 'agencia' (equipo LR).
-- 'miembro' solo atiende conversaciones.
create or replace function public.lr_agente_es_admin(p_tenant uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.lr_agente_miembros m
                  where m.tenant_id = p_tenant and m.user_id = auth.uid()
                    and m.rol in ('admin', 'agencia'));
$$;
revoke all on function public.lr_agente_es_admin(uuid) from public, anon;
grant execute on function public.lr_agente_es_admin(uuid) to authenticated, service_role;

-- Cambiar de modalidad: solo servidor. Devuelve lo que queda pendiente para que la pantalla lo
-- diga ANTES de confirmar y después. No cancela citas, no borra nada.
create or replace function public.lr_agente_cambiar_modo(p_tenant uuid, p_usuario uuid, p_modo text, p_confirmar boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_actual text; v_citas integer; v_pedidos integer;
begin
  if p_modo not in ('servicios', 'ecommerce') then raise exception 'Modalidad no válida'; end if;
  if not exists (select 1 from public.lr_agente_miembros
                  where tenant_id = p_tenant and user_id = p_usuario and rol in ('admin', 'agencia')) then
    raise exception 'Solo quien administra el negocio puede cambiar la modalidad';
  end if;
  select modo_negocio into v_actual from public.lr_agente_tenants where id = p_tenant for update;
  if v_actual is null then raise exception 'La cuenta no existe'; end if;
  select count(*) into v_citas from public.lr_suite_agenda_citas
   where tenant_id = p_tenant and estado = 'confirmada' and inicio > now();
  select count(*) into v_pedidos from public.lr_agente_pedidos
   where tenant_id = p_tenant and estado = 'pendiente';
  if p_confirmar and v_actual <> p_modo then
    update public.lr_agente_tenants set modo_negocio = p_modo where id = p_tenant;
  end if;
  return jsonb_build_object('modo_anterior', v_actual,
    'modo', case when p_confirmar then p_modo else v_actual end,
    'citas_futuras', v_citas, 'pedidos_pendientes', v_pedidos);
end $$;
revoke all on function public.lr_agente_cambiar_modo(uuid, uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.lr_agente_cambiar_modo(uuid, uuid, text, boolean) to service_role;

-- ── 2. Productos ───────────────────────────────────────
create table if not exists public.lr_agente_productos (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.lr_agente_tenants(id) on delete cascade,
  nombre text not null check (length(btrim(nombre)) between 2 and 120),
  descripcion_comercial text check (length(descripcion_comercial) <= 600),
  precio_pen numeric(10,2) not null check (precio_pen > 0),
  precio_oferta_pen numeric(10,2)
    check (precio_oferta_pen is null or (precio_oferta_pen > 0 and precio_oferta_pen < precio_pen)),
  atributos jsonb not null default '{}'::jsonb check (jsonb_typeof(atributos) = 'object'),
  -- Rutas estables dentro del bucket productos-catalogo, en orden. Nunca enlaces firmados.
  fotos text[] not null default '{}' check (cardinality(fotos) <= 8),
  activo boolean not null default true,       -- true «En venta», false «Agotado»
  archivado_at timestamptz,                    -- no nulo = eliminado (se conserva el historial)
  clave_creacion text,                         -- idempotencia de «Guardar producto»
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, tenant_id)
);
create unique index if not exists lr_agente_productos_clave_ux
  on public.lr_agente_productos (tenant_id, clave_creacion) where clave_creacion is not null;
create index if not exists lr_agente_productos_catalogo_ix
  on public.lr_agente_productos (tenant_id, nombre) where activo and archivado_at is null;

create table if not exists public.lr_agente_catalogo_borradores (
  tenant_id uuid not null references public.lr_agente_tenants(id) on delete cascade,
  user_id uuid not null,
  borrador jsonb not null default '{}'::jsonb,
  turnos jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (tenant_id, user_id)
);

-- ── 3. Eventos: fuente de verdad de consultas e intenciones ─
create table if not exists public.lr_agente_eventos_venta (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.lr_agente_tenants(id) on delete cascade,
  producto_id uuid not null,
  wa_id text not null,
  tipo text not null check (tipo in ('consulta', 'intencion')),
  origen text not null default 'whatsapp' check (origen in ('whatsapp', 'manual')),
  dedupe_key text not null,
  creado_at timestamptz not null default now(),
  foreign key (producto_id, tenant_id) references public.lr_agente_productos (id, tenant_id),
  unique (tenant_id, dedupe_key)
);
create index if not exists lr_agente_eventos_fecha_ix on public.lr_agente_eventos_venta (tenant_id, creado_at desc);
create index if not exists lr_agente_eventos_producto_ix
  on public.lr_agente_eventos_venta (tenant_id, producto_id, tipo, creado_at desc);

-- ── 4. Pedidos ─────────────────────────────────────────
create table if not exists public.lr_agente_pedidos (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.lr_agente_tenants(id) on delete cascade,
  wa_id text,
  estado text not null default 'pendiente' check (estado in ('pendiente', 'confirmado', 'anulado')),
  descuento_pen numeric(10,2) not null default 0 check (descuento_pen >= 0),
  total_final_pen numeric(10,2) check (total_final_pen is null or total_final_pen >= 0),
  metodo_pago text check (metodo_pago in ('yape', 'plin', 'transferencia', 'efectivo', 'otro')),
  clave_confirmacion text,
  confirmado_por uuid,
  confirmado_at timestamptz,
  anulado_por uuid,
  anulado_at timestamptz,
  anulado_motivo text,
  creado_at timestamptz not null default now(),
  unique (id, tenant_id)
);
create unique index if not exists lr_agente_pedidos_clave_ux
  on public.lr_agente_pedidos (tenant_id, clave_confirmacion) where clave_confirmacion is not null;
create index if not exists lr_agente_pedidos_fecha_ix
  on public.lr_agente_pedidos (tenant_id, estado, confirmado_at desc);

create table if not exists public.lr_agente_pedido_lineas (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  pedido_id uuid not null,
  producto_id uuid not null,
  nombre_snapshot text not null,
  cantidad integer not null check (cantidad > 0),
  precio_unitario_pen numeric(10,2) not null check (precio_unitario_pen >= 0),
  foreign key (pedido_id, tenant_id) references public.lr_agente_pedidos (id, tenant_id) on delete cascade,
  foreign key (producto_id, tenant_id) references public.lr_agente_productos (id, tenant_id)
);
create index if not exists lr_agente_lineas_pedido_ix on public.lr_agente_pedido_lineas (tenant_id, pedido_id);

create table if not exists public.lr_agente_pedidos_log (
  id bigint generated always as identity primary key,
  tenant_id uuid not null,
  pedido_id uuid not null,
  accion text not null check (accion in ('crear', 'confirmar', 'anular', 'corregir')),
  por uuid,
  detalle jsonb not null default '{}'::jsonb,
  at timestamptz not null default now()
);

-- Confirmar: solo un administrador del negocio, o una integración verificada (p_usuario nulo, que
-- únicamente puede llamar el servidor). Reintento con la misma clave devuelve el mismo pedido.
create or replace function public.lr_agente_confirmar_pedido(
  p_tenant uuid, p_pedido uuid, p_usuario uuid, p_total numeric, p_metodo text, p_clave text)
returns uuid language plpgsql security definer set search_path = public as $$
begin
  if p_usuario is not null and not exists (
       select 1 from public.lr_agente_miembros
        where tenant_id = p_tenant and user_id = p_usuario and rol in ('admin', 'agencia')) then
    raise exception 'Sin permiso para confirmar ventas';
  end if;
  if p_total is null or p_total < 0 then raise exception 'El importe no es válido'; end if;
  update public.lr_agente_pedidos
     set estado = 'confirmado', total_final_pen = p_total, metodo_pago = p_metodo,
         clave_confirmacion = p_clave, confirmado_por = p_usuario, confirmado_at = now()
   where id = p_pedido and tenant_id = p_tenant and estado = 'pendiente';
  if not found then
    if exists (select 1 from public.lr_agente_pedidos
                where id = p_pedido and tenant_id = p_tenant and clave_confirmacion = p_clave) then
      return p_pedido;
    end if;
    raise exception 'El pedido no está pendiente';
  end if;
  insert into public.lr_agente_pedidos_log (tenant_id, pedido_id, accion, por, detalle)
  values (p_tenant, p_pedido, 'confirmar', p_usuario, jsonb_build_object('total', p_total, 'metodo', p_metodo));
  return p_pedido;
end $$;
revoke all on function public.lr_agente_confirmar_pedido(uuid, uuid, uuid, numeric, text, text) from public, anon, authenticated;
grant execute on function public.lr_agente_confirmar_pedido(uuid, uuid, uuid, numeric, text, text) to service_role;

create or replace function public.lr_agente_anular_pedido(
  p_tenant uuid, p_pedido uuid, p_usuario uuid, p_motivo text)
returns uuid language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.lr_agente_miembros
                  where tenant_id = p_tenant and user_id = p_usuario and rol in ('admin', 'agencia')) then
    raise exception 'Sin permiso para anular ventas';
  end if;
  update public.lr_agente_pedidos
     set estado = 'anulado', anulado_por = p_usuario, anulado_at = now(), anulado_motivo = left(p_motivo, 300)
   where id = p_pedido and tenant_id = p_tenant and estado in ('pendiente', 'confirmado');
  if not found then
    if exists (select 1 from public.lr_agente_pedidos
                where id = p_pedido and tenant_id = p_tenant and estado = 'anulado') then
      return p_pedido; -- reintento
    end if;
    raise exception 'El pedido no existe';
  end if;
  insert into public.lr_agente_pedidos_log (tenant_id, pedido_id, accion, por, detalle)
  values (p_tenant, p_pedido, 'anular', p_usuario, jsonb_build_object('motivo', left(p_motivo, 300)));
  return p_pedido;
end $$;
revoke all on function public.lr_agente_anular_pedido(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.lr_agente_anular_pedido(uuid, uuid, uuid, text) to service_role;

-- ── 5. Consumo idempotente ─────────────────────────────
-- La función de 140 suma en cada llamada. Esta añade una clave de operación: un reintento de la
-- misma operación devuelve lo ya cobrado y no vuelve a sumar. Misma fórmula (la hace la base).
create table if not exists public.lr_agente_consumo_operaciones (
  tenant_id uuid not null,
  operacion text not null,
  tokens_lr bigint not null,
  creado_at timestamptz not null default now(),
  primary key (tenant_id, operacion)
);

create or replace function public.lr_agente_descontar_tokens_op(
  p_tenant uuid, p_operacion text, p_entrada bigint, p_salida bigint,
  p_cache_escribe bigint default 0, p_costo_usd numeric default 0)
returns bigint language plpgsql security definer set search_path = public as $$
declare v_tokens bigint;
begin
  if coalesce(p_operacion, '') = '' then raise exception 'Falta la clave de la operación'; end if;
  insert into public.lr_agente_consumo_operaciones (tenant_id, operacion, tokens_lr)
  values (p_tenant, p_operacion, 0) on conflict do nothing;
  if not found then
    -- Ya existía (reintento o solicitud simultánea): se devuelve lo cobrado, sin sumar otra vez.
    select tokens_lr into v_tokens from public.lr_agente_consumo_operaciones
     where tenant_id = p_tenant and operacion = p_operacion;
    return v_tokens;
  end if;
  v_tokens := public.lr_agente_descontar_tokens(p_tenant, p_entrada, p_salida, p_cache_escribe, p_costo_usd);
  update public.lr_agente_consumo_operaciones set tokens_lr = v_tokens
   where tenant_id = p_tenant and operacion = p_operacion;
  return v_tokens;
end $$;
revoke all on function public.lr_agente_descontar_tokens_op(uuid, text, bigint, bigint, bigint, numeric) from public, anon, authenticated;
grant execute on function public.lr_agente_descontar_tokens_op(uuid, text, bigint, bigint, bigint, numeric) to service_role;

-- ── 6. Resultados de Venta ─────────────────────────────
-- 'hoy' | '7d' | 'mes'. Medianoche local; el límite superior queda fuera. '7d' = hoy y seis antes.
create or replace function public.lr_agente_resultados_venta(p_tenant uuid, p_periodo text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_tz text; v_hoy date; v_desde timestamptz; v_hasta timestamptz; r jsonb;
begin
  if p_tenant not in (select public.lr_agente_mis_tenants()) then raise exception 'Sin acceso'; end if;
  select nullif(zona_horaria, '') into v_tz from public.lr_suite_agenda_config where tenant_id = p_tenant limit 1;
  v_tz := coalesce(v_tz, 'America/Lima');
  v_hoy := (now() at time zone v_tz)::date;
  v_hasta := ((v_hoy + 1)::timestamp) at time zone v_tz;
  v_desde := case p_periodo
    when 'hoy' then (v_hoy::timestamp) at time zone v_tz
    when '7d'  then ((v_hoy - 6)::timestamp) at time zone v_tz
    when 'mes' then (date_trunc('month', v_hoy::timestamp)) at time zone v_tz
  end;
  if v_desde is null then raise exception 'Periodo no válido'; end if;

  select jsonb_build_object(
    'productos_consultados', (select count(distinct producto_id) from public.lr_agente_eventos_venta
       where tenant_id = p_tenant and tipo = 'consulta' and creado_at >= v_desde and creado_at < v_hasta),
    'clientes_listos', (select count(distinct wa_id) from public.lr_agente_eventos_venta
       where tenant_id = p_tenant and tipo = 'intencion' and creado_at >= v_desde and creado_at < v_hasta),
    'pedidos_confirmados', (select count(*) from public.lr_agente_pedidos
       where tenant_id = p_tenant and estado = 'confirmado' and confirmado_at >= v_desde and confirmado_at < v_hasta),
    'ventas_estimadas_pen', (select coalesce(sum(total_final_pen), 0) from public.lr_agente_pedidos
       where tenant_id = p_tenant and estado = 'confirmado' and confirmado_at >= v_desde and confirmado_at < v_hasta),
    'ranking', coalesce((select jsonb_agg(x order by (x->>'consultas')::int desc, (x->>'unidades')::int desc) from (
       select jsonb_build_object('producto_id', p.id, 'nombre', p.nombre, 'precio_pen', p.precio_pen,
         'foto', p.fotos[1],
         'consultas', count(*) filter (where e.tipo = 'consulta'),
         'intenciones', count(*) filter (where e.tipo = 'intencion'),
         'unidades', (select coalesce(sum(l.cantidad), 0) from public.lr_agente_pedido_lineas l
                       join public.lr_agente_pedidos o on o.id = l.pedido_id and o.tenant_id = l.tenant_id
                      where l.tenant_id = p_tenant and l.producto_id = p.id and o.estado = 'confirmado'
                        and o.confirmado_at >= v_desde and o.confirmado_at < v_hasta)) x
         from public.lr_agente_productos p
         left join public.lr_agente_eventos_venta e on e.producto_id = p.id and e.tenant_id = p.tenant_id
              and e.creado_at >= v_desde and e.creado_at < v_hasta
        where p.tenant_id = p_tenant and p.archivado_at is null
        group by p.id) t), '[]'::jsonb)
  ) into r;
  return r;
end $$;
revoke all on function public.lr_agente_resultados_venta(uuid, text) from public, anon;
grant execute on function public.lr_agente_resultados_venta(uuid, text) to authenticated, service_role;

-- ── 7. RLS: lectura por pertenencia, escritura solo servidor ─
do $rls$
declare t text;
begin
  foreach t in array array['lr_agente_productos', 'lr_agente_eventos_venta', 'lr_agente_pedidos',
                           'lr_agente_pedido_lineas', 'lr_agente_pedidos_log']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('drop policy if exists "comercio lee" on public.%I', t);
    execute format('create policy "comercio lee" on public.%I for select to authenticated
                      using (tenant_id in (select public.lr_agente_mis_tenants()))', t);
  end loop;
end $rls$;

-- El borrador es de quien lo escribe; el consumo por operación es solo del servidor.
alter table public.lr_agente_catalogo_borradores enable row level security;
revoke all on public.lr_agente_catalogo_borradores from anon, authenticated;
grant select on public.lr_agente_catalogo_borradores to authenticated;
drop policy if exists "borrador propio" on public.lr_agente_catalogo_borradores;
create policy "borrador propio" on public.lr_agente_catalogo_borradores for select to authenticated
  using (user_id = auth.uid() and tenant_id in (select public.lr_agente_mis_tenants()));

alter table public.lr_agente_consumo_operaciones enable row level security;
revoke all on public.lr_agente_consumo_operaciones from anon, authenticated;

-- ── 8. Storage: bucket privado; ruta = {tenant_id}/{producto}/{archivo} ─
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('productos-catalogo', 'productos-catalogo', false, 4194304,
        array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

drop policy if exists "catalogo lee" on storage.objects;
create policy "catalogo lee" on storage.objects for select to authenticated
  using (bucket_id = 'productos-catalogo'
         and (storage.foldername(name))[1] in (select t::text from public.lr_agente_mis_tenants() t));
-- Subir, cambiar y borrar: solo servidor, que valida formato, tamaño y pertenencia.

-- ── 9. Comprobación ────────────────────────────────────
do $comprobar$
declare v_n integer;
begin
  select count(*) into v_n from public.lr_agente_tenants where modo_negocio <> 'servicios';
  if v_n > 0 then raise notice 'Hay % cuentas que ya no están en servicios.', v_n; end if;
  if (select has_table_privilege('anon', 'public.lr_agente_productos', 'select')) then
    raise exception 'anon puede leer productos.';
  end if;
  if (select has_table_privilege('authenticated', 'public.lr_agente_productos', 'insert')) then
    raise exception 'authenticated puede escribir productos.';
  end if;
  raise notice 'Comercio listo: todas las cuentas siguen en servicios hasta que alguien cambie.';
end $comprobar$;

commit;

-- ═══ Verificaciones de solo lectura (antes de aplicar) ═══
-- select to_regclass('public.lr_agente_productos');                       -- NULL antes
-- select column_name from information_schema.columns where table_name='lr_suite_agenda_citas' and column_name='tenant_id';
-- select column_name from information_schema.columns where table_name='lr_suite_agenda_config' and column_name in ('tenant_id','zona_horaria');
-- ═══ Reversión (no borra datos de ventas ni catálogo) ═══
-- begin;
--   update public.lr_agente_tenants set modo_negocio = 'servicios';
--   -- Las tablas nuevas se conservan. Solo si están vacías: drop table ...; y
--   -- alter table public.lr_agente_tenants drop column modo_negocio;
-- commit;
