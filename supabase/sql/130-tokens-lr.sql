-- 130 · Tokens LR: lo que cuenta contra el plan, ponderado
--
-- Hasta ahora el contador sumaba entrada + salida + escritura de caché tal cual. Pero una palabra
-- que escribe el modelo cuesta unas cuatro veces lo que una que lee, y vender «3 millones de
-- tokens» sin distinguirlas deja que el margen dependa de cuánto hable el agente. Un Token LR es:
--
--     entrada + escritura de caché + 4 × salida
--
-- La LECTURA de caché sigue fuera, por la misma razón de siempre: el prompt del sistema se relee en
-- cada llamada y el cliente vería evaporarse su cupo sin haber hablado con nadie.
--
-- La fórmula vive AQUÍ y solo aquí. Las Edge Functions mandan los tokens en crudo y la base decide
-- cuántos Tokens LR son; así no hay dos copias que acaben diciendo cosas distintas. Para cambiar el
-- 4, se cambia en `lr_agente_peso_salida()` y nada más.
--
-- Se aplica ANTES de desplegar las funciones. La función vieja (`lr_agente_anotar_consumo`) se queda
-- para que nada se rompa entre un paso y otro.
--
-- Es idempotente: se puede volver a correr.

begin;

-- El historial guarda también lo que se descontó, para poder explicar una cifra del contador mirando
-- la fila que la causó. Nulo en las filas anteriores a esta migración.
alter table public.lr_suite_agente_uso add column if not exists tokens_lr bigint;

create or replace function public.lr_agente_peso_salida()
returns integer
language sql
immutable
as $peso$ select 4 $peso$;

-- Suma al contador del ciclo y devuelve cuántos Tokens LR descontó.
--
-- Un solo UPDATE con `tokens = tokens + x`: dos mensajes a la vez suman los dos, ninguno pisa al
-- otro. (Leer, sumar en TypeScript y escribir sí perdería uno.) Lo que esto no hace es frenar: el
-- freno está en `lr_agente_abrir_atencion`, antes de llamar al modelo. Entre una cosa y otra puede
-- haber mensajes en vuelo, y lo máximo que se pasa de un tope es lo que ellos consuman.
create or replace function public.lr_agente_descontar_tokens(
  p_tenant uuid,
  p_entrada bigint,
  p_salida bigint,
  p_cache_escribe bigint default 0,
  p_costo_usd numeric default 0
)
returns bigint
language plpgsql
security definer
set search_path = public
as $descontar$
declare
  v_inicio timestamptz;
  v_tokens_lr bigint;
begin
  v_tokens_lr := greatest(coalesce(p_entrada, 0), 0)
               + greatest(coalesce(p_cache_escribe, 0), 0)
               + public.lr_agente_peso_salida() * greatest(coalesce(p_salida, 0), 0);

  select vigente_hasta - interval '30 days' into v_inicio
    from public.lr_agente_tenants where id = p_tenant;

  if v_inicio is null then
    return v_tokens_lr;
  end if;

  update public.lr_agente_consumo
     set tokens = tokens + v_tokens_lr,
         costo_usd = costo_usd + greatest(coalesce(p_costo_usd, 0), 0),
         actualizado_at = now()
   where tenant_id = p_tenant and periodo_inicio = v_inicio;

  return v_tokens_lr;
end $descontar$;

revoke all on function public.lr_agente_descontar_tokens(uuid, bigint, bigint, bigint, numeric)
  from public, anon, authenticated;
grant execute on function public.lr_agente_descontar_tokens(uuid, bigint, bigint, bigint, numeric)
  to service_role;

do $comprobar$
begin
  if to_regprocedure('public.lr_agente_descontar_tokens(uuid, bigint, bigint, bigint, numeric)') is null then
    raise exception 'No se creó lr_agente_descontar_tokens';
  end if;
  if public.lr_agente_peso_salida() <> 4 then
    raise exception 'El peso de la salida no es 4';
  end if;
  if exists (
    select 1 from information_schema.role_routine_grants
     where routine_schema = 'public' and routine_name = 'lr_agente_descontar_tokens'
       and grantee in ('anon', 'authenticated', 'PUBLIC')
  ) then
    raise exception 'lr_agente_descontar_tokens quedó abierta a anon/authenticated';
  end if;
end $comprobar$;

commit;
