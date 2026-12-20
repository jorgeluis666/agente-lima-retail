-- 340 · Pares disponibles por producto (stock) — solo se ejecuta UNA vez; se puede repetir sin problema.
-- Qué hace:
--   1. Agrega `stock_cantidad` a lr_agente_productos (entero >= 0; vacío = el dueño no lo controla).
--   2. Reemplaza lr_agente_guardar_producto para guardar `stock` (si la clave no viene, no se toca).
-- Uso, pisada y tonalidad NO llevan columna: viajan en `atributos` con claves fijas (uso, pisada, tonalidad).
-- Correr en el proyecto del Agente (dnoifkzzmclwlrgthojn), no en lr-suite-pendientes.

begin;

alter table public.lr_agente_productos
  add column if not exists stock_cantidad integer;
alter table public.lr_agente_productos
  drop constraint if exists lr_agente_productos_stock_check;
alter table public.lr_agente_productos
  add constraint lr_agente_productos_stock_check check (stock_cantidad is null or stock_cantidad between 0 and 99999);

create or replace function public.lr_agente_guardar_producto(
  p_tenant uuid, p_usuario uuid, p_clave text, p_id uuid, p_datos jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_fotos text[]; v_activo boolean; v_hay_stock boolean; v_stock integer;
begin
  if not exists (select 1 from public.lr_agente_miembros
                  where tenant_id = p_tenant and user_id = p_usuario and rol in ('admin', 'agencia')) then
    raise exception 'Sin permiso para guardar productos';
  end if;
  v_fotos := array(select jsonb_array_elements_text(coalesce(p_datos->'fotos', '[]'::jsonb)));
  if exists (select 1 from unnest(v_fotos) f where f not like p_tenant::text || '/%' or f like '%..%') then
    raise exception 'Una foto no es de este negocio';
  end if;
  -- null = el dueño no dijo nada: al crear queda en venta; al editar no se toca.
  v_activo := case when jsonb_typeof(p_datos->'disponible') = 'boolean' then (p_datos->>'disponible')::boolean end;

  -- stock: si la clave no viene, no se toca; si viene vacía, el dueño dejó de controlarlo (null).
  v_hay_stock := p_datos ? 'stock';
  v_stock := case when v_hay_stock then nullif(p_datos->>'stock', '')::integer end;
  if v_stock is not null and v_stock < 0 then raise exception 'El stock no puede ser negativo'; end if;

  if p_id is null then
    if coalesce(p_clave, '') = '' then raise exception 'Falta la clave de creación'; end if;
    insert into public.lr_agente_productos (tenant_id, nombre, descripcion_comercial, precio_pen,
      precio_oferta_pen, atributos, fotos, clave_creacion, condiciones_entrega, activo, stock_cantidad)
    values (p_tenant, p_datos->>'nombre', nullif(p_datos->>'descripcion', ''), (p_datos->>'precio')::numeric,
      nullif(p_datos->>'oferta', '')::numeric, coalesce(p_datos->'atributos', '{}'::jsonb), v_fotos, p_clave,
      nullif(p_datos->>'entrega', ''), coalesce(v_activo, true), v_stock)
    on conflict (tenant_id, clave_creacion) where clave_creacion is not null do nothing
    returning id into v_id;
    if v_id is null then
      select id into v_id from public.lr_agente_productos
       where tenant_id = p_tenant and clave_creacion = p_clave;
    end if;
  else
    update public.lr_agente_productos
       set nombre = p_datos->>'nombre',
           descripcion_comercial = nullif(p_datos->>'descripcion', ''),
           precio_pen = (p_datos->>'precio')::numeric,
           precio_oferta_pen = nullif(p_datos->>'oferta', '')::numeric,
           atributos = coalesce(p_datos->'atributos', '{}'::jsonb),
           condiciones_entrega = nullif(p_datos->>'entrega', ''),
           activo = coalesce(v_activo, activo),
           stock_cantidad = case when v_hay_stock then v_stock else stock_cantidad end,
           fotos = v_fotos, updated_at = now()
     where id = p_id and tenant_id = p_tenant and archivado_at is null
     returning id into v_id;
    if v_id is null then raise exception 'El producto no existe'; end if;
  end if;
  return v_id;
end $$;
revoke all on function public.lr_agente_guardar_producto(uuid, uuid, text, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.lr_agente_guardar_producto(uuid, uuid, text, uuid, jsonb) to service_role;

commit;
