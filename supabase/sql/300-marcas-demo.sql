-- 300 · Marca de los productos que ya existen (demo «jorgeluis»)
--
-- La marca se guarda en los atributos del producto (clave «marca»). Los productos nuevos la traen del
-- asistente de carga; los que ya estaban se completan aquí con la primera palabra del nombre
-- (Hoka, Brooks, Saucony, On, Autry). No pisa una marca que ya exista. Se puede correr más de una vez.

update public.lr_agente_productos p
   set atributos = coalesce(p.atributos, '{}'::jsonb) || jsonb_build_object('marca', initcap(split_part(trim(p.nombre), ' ', 1)))
  from public.lr_agente_tenants t
 where t.id = p.tenant_id
   and t.clave = 'jorgeluis'
   and p.archivado_at is null
   and not (coalesce(p.atributos, '{}'::jsonb) ? 'marca');

-- Comprobación: cada producto con su marca.
-- select p.nombre, p.atributos->>'marca' as marca
--   from public.lr_agente_productos p join public.lr_agente_tenants t on t.id = p.tenant_id
--  where t.clave = 'jorgeluis' and p.archivado_at is null order by p.nombre;
