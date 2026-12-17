-- ═══════════════════════════════════════════════════════
-- Cobro con Mercado Pago desde el agente de WhatsApp
--
-- Aditivo. Depende de 180, 200 y 210. Nada de esto lo toca el navegador: son funciones del servidor
-- (service_role) y una tabla de credenciales sin ninguna política, que el panel no puede leer.
--
-- Qué añade:
--   1. `lr_agente_mp_cuentas`: con qué cuenta de Mercado Pago cobra cada negocio. `plataforma` es la
--      de Lima Retail (la demo), `plataforma_prueba` es la misma aplicación en modo pruebas, y
--      `propia` es la del propio negocio conectada por OAuth (autoservicio; los tokens solo viven aquí).
--   2. Columnas del pedido para el cobro (qué link se creó, cuánto, qué pago lo cubrió).
--   3. `mercadopago` como forma de pago de un pedido.
--   4. `lr_agente_pedido_para_pago`: deja UN pedido pendiente con exactamente lo que el cliente eligió
--      (precio releído de la base) y devuelve el total.
--   5. `lr_agente_confirmar_pedido_mp`: confirma un pedido cuando Mercado Pago dice que se pagó y el
--      importe cuadra con el total del pedido. Lo llama solo el webhook, nunca el modelo.
--   6. `lr_agente_mi_cobro_mp`: lo que el panel puede ver (estado, nunca tokens).
-- ═══════════════════════════════════════════════════════

begin;

do $guarda$ begin
  if to_regclass('public.lr_agente_pedidos') is null then raise exception 'Falta 180-ecommerce.sql.'; end if;
  if to_regprocedure('public.lr_agente_confirmar_pedido_calc(uuid,uuid,uuid,numeric,text,text)') is null then
    raise exception 'Falta 210-pedidos.sql.';
  end if;
end $guarda$;

-- ── 1. Cuenta de Mercado Pago de cada negocio ──────────
create table if not exists public.lr_agente_mp_cuentas (
  tenant_id uuid primary key references public.lr_agente_tenants(id) on delete cascade,
  modo text not null default 'plataforma'
    check (modo in ('plataforma', 'plataforma_prueba', 'propia')),
  activo boolean not null default true,
  -- Solo para modo 'propia'. Nunca salen de aquí: ni al panel ni al navegador.
  mp_user_id text,
  access_token text,
  refresh_token text,
  expira_at timestamptz,
  conectado_at timestamptz,
  creado_at timestamptz not null default now(),
  check (modo <> 'propia' or (activo = false or (access_token is not null and mp_user_id is not null)))
);
alter table public.lr_agente_mp_cuentas enable row level security;
-- Sin políticas a propósito: con RLS puesta y ninguna política, ni anon ni authenticated ven nada.
revoke all on public.lr_agente_mp_cuentas from public, anon, authenticated;
grant all on public.lr_agente_mp_cuentas to service_role;

-- ── 2. Columnas del pedido ─────────────────────────────
alter table public.lr_agente_pedidos add column if not exists nota text check (length(nota) <= 300);
alter table public.lr_agente_pedidos add column if not exists mp_preference_id text;
alter table public.lr_agente_pedidos add column if not exists mp_total_link numeric(10,2);
alter table public.lr_agente_pedidos add column if not exists mp_link_at timestamptz;
alter table public.lr_agente_pedidos add column if not exists mp_payment_id text;
create unique index if not exists lr_agente_pedidos_mp_pago_ux
  on public.lr_agente_pedidos (mp_payment_id) where mp_payment_id is not null;

-- ── 3. «mercadopago» como forma de pago ────────────────
do $metodo$ declare v_nombre text; begin
  for v_nombre in
    select c.conname from pg_constraint c
     where c.conrelid = 'public.lr_agente_pedidos'::regclass and c.contype = 'c'
       and pg_get_constraintdef(c.oid) ilike '%metodo_pago%'
  loop
    execute format('alter table public.lr_agente_pedidos drop constraint %I', v_nombre);
  end loop;
  alter table public.lr_agente_pedidos add constraint lr_agente_pedidos_metodo_pago_check
    check (metodo_pago is null or metodo_pago in ('yape', 'plin', 'transferencia', 'efectivo', 'otro', 'mercadopago'));
end $metodo$;

-- ── 4. Un pedido pendiente con lo que eligió el cliente ─
-- Reemplaza las líneas del pedido pendiente de ese contacto por EXACTAMENTE estas, con el precio de
-- hoy leído de la base. Si no hay pendiente, lo crea. Nada de lo que diga el modelo fija un precio.
create or replace function public.lr_agente_pedido_para_pago(
  p_tenant uuid, p_wa_id text, p_items jsonb, p_nota text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_pedido uuid; v_estado text; r record; v_nombre text; v_precio numeric;
        v_ok jsonb := '[]'::jsonb; v_omitidos jsonb := '[]'::jsonb; v_total numeric;
begin
  if coalesce(p_wa_id, '') = '' then raise exception 'Falta el contacto'; end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 or jsonb_array_length(p_items) > 10 then
    raise exception 'Lista de productos no válida';
  end if;

  select id, estado into v_pedido, v_estado from public.lr_agente_pedidos
   where tenant_id = p_tenant and wa_id = p_wa_id and estado = 'pendiente' for update;
  if v_pedido is null then
    insert into public.lr_agente_pedidos (tenant_id, wa_id) values (p_tenant, p_wa_id)
    on conflict (tenant_id, wa_id) where estado = 'pendiente' and wa_id is not null do nothing
    returning id into v_pedido;
    if v_pedido is null then
      select id into v_pedido from public.lr_agente_pedidos
       where tenant_id = p_tenant and wa_id = p_wa_id and estado = 'pendiente';
    end if;
  end if;

  delete from public.lr_agente_pedido_lineas where pedido_id = v_pedido and tenant_id = p_tenant;
  for r in select (i->>'producto_id')::uuid as pid, least(greatest(coalesce((i->>'cantidad')::int, 1), 1), 99) as cant
             from jsonb_array_elements(p_items) i loop
    select p.nombre, case when p.precio_oferta_pen is not null and p.precio_oferta_pen < p.precio_pen
                          then p.precio_oferta_pen else p.precio_pen end
      into v_nombre, v_precio
      from public.lr_agente_productos p
     where p.id = r.pid and p.tenant_id = p_tenant and p.activo and p.archivado_at is null;
    if not found then v_omitidos := v_omitidos || to_jsonb(r.pid); continue; end if;
    insert into public.lr_agente_pedido_lineas (tenant_id, pedido_id, producto_id, nombre_snapshot, cantidad, precio_unitario_pen)
    values (p_tenant, v_pedido, r.pid, v_nombre, r.cant, v_precio)
    on conflict (pedido_id, producto_id) do update set cantidad = excluded.cantidad;
    v_ok := v_ok || jsonb_build_object('producto_id', r.pid, 'nombre', v_nombre, 'cantidad', r.cant, 'precio_unitario_pen', v_precio);
  end loop;

  select coalesce(sum(cantidad * precio_unitario_pen), 0) into v_total
    from public.lr_agente_pedido_lineas where pedido_id = v_pedido and tenant_id = p_tenant;
  update public.lr_agente_pedidos set nota = left(nullif(btrim(p_nota), ''), 300)
   where id = v_pedido and tenant_id = p_tenant;
  insert into public.lr_agente_pedidos_log (tenant_id, pedido_id, accion, por, detalle)
  values (p_tenant, v_pedido, 'corregir', null,
          jsonb_build_object('origen', 'link_de_pago', 'lineas', jsonb_array_length(v_ok), 'total', v_total));
  return jsonb_build_object('pedido_id', v_pedido, 'lineas', v_ok, 'omitidos', v_omitidos, 'total', round(v_total, 2));
end $$;
revoke all on function public.lr_agente_pedido_para_pago(uuid, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.lr_agente_pedido_para_pago(uuid, text, jsonb, text) to service_role;

-- Anota qué link se creó para el pedido y por cuánto. Con eso el webhook sabe qué importe esperar.
create or replace function public.lr_agente_pedido_anotar_link(
  p_tenant uuid, p_pedido uuid, p_preferencia text, p_total numeric)
returns void language sql security definer set search_path = public as $$
  update public.lr_agente_pedidos
     set mp_preference_id = p_preferencia, mp_total_link = p_total, mp_link_at = now()
   where id = p_pedido and tenant_id = p_tenant and estado = 'pendiente';
$$;
revoke all on function public.lr_agente_pedido_anotar_link(uuid, uuid, text, numeric) from public, anon, authenticated;
grant execute on function public.lr_agente_pedido_anotar_link(uuid, uuid, text, numeric) to service_role;

-- ── 5. Confirmar porque Mercado Pago cobró ─────────────
-- Solo el servidor. El importe pagado tiene que ser el del pedido en este momento Y el del link que se
-- creó; si no, se niega y el pago queda para que una persona lo mire. Repetir el aviso del mismo pago
-- devuelve lo ya confirmado, sin contar nada dos veces.
create or replace function public.lr_agente_confirmar_pedido_mp(
  p_tenant uuid, p_pedido uuid, p_pago text, p_monto numeric)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_estado text; v_pago text; v_total numeric; v_link numeric; v_uni bigint; v_wa text;
begin
  if coalesce(p_pago, '') = '' then raise exception 'Falta el pago'; end if;
  select estado, mp_payment_id, mp_total_link, wa_id into v_estado, v_pago, v_link, v_wa
    from public.lr_agente_pedidos where id = p_pedido and tenant_id = p_tenant for update;
  if not found then raise exception 'El pedido no existe'; end if;

  if v_estado = 'confirmado' and v_pago = p_pago then
    select total_final_pen into v_total from public.lr_agente_pedidos where id = p_pedido;
    return jsonb_build_object('pedido_id', p_pedido, 'total', v_total, 'repetido', true, 'wa_id', v_wa);
  end if;
  if v_estado <> 'pendiente' then raise exception 'El pedido no está pendiente (%)', v_estado; end if;

  select coalesce(sum(cantidad * precio_unitario_pen), 0), coalesce(sum(cantidad), 0) into v_total, v_uni
    from public.lr_agente_pedido_lineas where pedido_id = p_pedido and tenant_id = p_tenant;
  if v_uni = 0 then raise exception 'El pedido no tiene productos'; end if;
  v_total := round(v_total - (select descuento_pen from public.lr_agente_pedidos where id = p_pedido), 2);
  if abs(coalesce(p_monto, -1) - v_total) > 0.01 or (v_link is not null and abs(v_link - v_total) > 0.01) then
    raise exception 'El importe pagado (%) no es el del pedido (%)', p_monto, v_total;
  end if;

  update public.lr_agente_pedidos
     set estado = 'confirmado', total_final_pen = v_total, metodo_pago = 'mercadopago',
         clave_confirmacion = 'mp:' || p_pago, mp_payment_id = p_pago,
         confirmado_por = null, confirmado_at = now()
   where id = p_pedido and tenant_id = p_tenant;
  insert into public.lr_agente_pedidos_log (tenant_id, pedido_id, accion, por, detalle)
  values (p_tenant, p_pedido, 'confirmar', null,
          jsonb_build_object('total', v_total, 'metodo', 'mercadopago', 'pago', p_pago, 'unidades', v_uni));
  return jsonb_build_object('pedido_id', p_pedido, 'total', v_total, 'unidades', v_uni, 'repetido', false, 'wa_id', v_wa);
end $$;
revoke all on function public.lr_agente_confirmar_pedido_mp(uuid, uuid, text, numeric) from public, anon, authenticated;
grant execute on function public.lr_agente_confirmar_pedido_mp(uuid, uuid, text, numeric) to service_role;

-- La confirmación a mano sigue sin ofrecer «mercadopago»: esa solo la pone un pago verificado.

-- ── 6. Lo que ve el panel ──────────────────────────────
-- Estado de la conexión del negocio del que quien llama es admin. Nunca devuelve tokens.
create or replace function public.lr_agente_mi_cobro_mp()
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce((
    select jsonb_build_object('modo', c.modo, 'activo', c.activo,
             'conectado', (c.modo = 'propia' and c.activo), 'mp_user_id', c.mp_user_id)
      from public.lr_agente_mp_cuentas c
      join public.lr_agente_miembros m on m.tenant_id = c.tenant_id
     where m.user_id = auth.uid() and m.rol in ('admin', 'agencia')
     limit 1
  ), jsonb_build_object('modo', null, 'activo', false, 'conectado', false));
$$;
revoke all on function public.lr_agente_mi_cobro_mp() from public, anon;
grant execute on function public.lr_agente_mi_cobro_mp() to authenticated, service_role;

do $comprobar$ begin
  if has_table_privilege('authenticated', 'public.lr_agente_mp_cuentas', 'select')
     or has_table_privilege('anon', 'public.lr_agente_mp_cuentas', 'select') then
    raise exception 'Las credenciales de Mercado Pago son legibles desde el navegador.';
  end if;
  if has_function_privilege('authenticated', 'public.lr_agente_confirmar_pedido_mp(uuid,uuid,text,numeric)', 'execute')
     or has_function_privilege('authenticated', 'public.lr_agente_pedido_para_pago(uuid,text,jsonb,text)', 'execute') then
    raise exception 'authenticated puede confirmar o armar pedidos de pago.';
  end if;
  raise notice 'Cobro con Mercado Pago listo: credenciales solo del servidor y pedidos confirmados solo con pago verificado.';
end $comprobar$;

commit;

-- ═══ Para activar la demo en una cuenta (lo corre una persona, una vez) ═══
-- insert into public.lr_agente_mp_cuentas (tenant_id, modo)
--   select id, 'plataforma_prueba' from public.lr_agente_tenants where clave = 'jorgeluis'
--   on conflict (tenant_id) do update set modo = excluded.modo, activo = true;
-- (pasar a 'plataforma' cuando la prueba salga bien; cobra de verdad con la cuenta de Lima Retail)
-- ═══ Verificación de solo lectura ═══
-- select tenant_id, modo, activo from public.lr_agente_mp_cuentas;               -- sin tokens a la vista
-- select proname from pg_proc where proname like 'lr_agente_%_mp' or proname = 'lr_agente_pedido_para_pago';
-- ═══ Reversión (no borra pedidos) ═══
-- begin; drop function if exists public.lr_agente_mi_cobro_mp();
--   drop function if exists public.lr_agente_confirmar_pedido_mp(uuid, uuid, text, numeric);
--   drop function if exists public.lr_agente_pedido_anotar_link(uuid, uuid, text, numeric);
--   drop function if exists public.lr_agente_pedido_para_pago(uuid, text, jsonb, text);
--   drop table if exists public.lr_agente_mp_cuentas; commit;
