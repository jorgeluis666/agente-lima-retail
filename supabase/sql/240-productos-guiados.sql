-- 240 · Productos guiados: cómo se entrega cada producto, y «Agotado» desde la entrevista.
--
-- Qué hace:
--   1. Agrega `condiciones_entrega` a lr_agente_productos (texto corto, opcional).
--   2. Reemplaza lr_agente_guardar_producto para guardar `entrega` y `disponible` (en venta / agotado).
-- No cambia RLS ni toca datos existentes: los productos de hoy quedan con la columna en null.
--
-- ORDEN: corre esto ANTES de desplegar webhook-whatsapp y asistente-catalogo; el agente de compradores
-- lee la columna nueva y fallaría si todavía no existe.
--
-- Revertir:
--   alter table public.lr_agente_productos drop column if exists condiciones_entrega;
--   y volver a correr la función de 190-catalogo.sql (create or replace).

begin;

alter table public.lr_agente_productos
  add column if not exists condiciones_entrega text
  check (condiciones_entrega is null or length(condiciones_entrega) <= 300);

create or replace function public.lr_agente_guardar_producto(
  p_tenant uuid, p_usuario uuid, p_clave text, p_id uuid, p_datos jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_fotos text[]; v_activo boolean;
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

  if p_id is null then
    if coalesce(p_clave, '') = '' then raise exception 'Falta la clave de creación'; end if;
    insert into public.lr_agente_productos (tenant_id, nombre, descripcion_comercial, precio_pen,
      precio_oferta_pen, atributos, fotos, clave_creacion, condiciones_entrega, activo)
    values (p_tenant, p_datos->>'nombre', nullif(p_datos->>'descripcion', ''), (p_datos->>'precio')::numeric,
      nullif(p_datos->>'oferta', '')::numeric, coalesce(p_datos->'atributos', '{}'::jsonb), v_fotos, p_clave,
      nullif(p_datos->>'entrega', ''), coalesce(v_activo, true))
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
