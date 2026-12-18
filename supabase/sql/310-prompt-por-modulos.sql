-- 310 · Prompt por módulos (etapa 2)
--
-- Añade un interruptor por negocio a lr_suite_agenda_config: con «prompt_por_modulos» encendido, el
-- agente de un negocio que vende lleva el módulo de cobro solo cuando el cliente habla de pagar.
-- Apagado (por defecto) todo sigue como hasta ahora. Se puede correr más de una vez y se corre ANTES
-- de desplegar webhook-whatsapp.
--
-- También actualiza la función del Diagnóstico para devolver los módulos que llevó cada respuesta y
-- cuántos caracteres tuvo el prompt. Sigue sin devolver el contenido de ningún mensaje.

alter table public.lr_suite_agenda_config
  add column if not exists prompt_por_modulos boolean not null default false;

create or replace function public.lr_agente_mis_respuestas(p_tenant uuid, p_limite integer default 60)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(t.f order by t.cuando desc), '[]'::jsonb)
  from (
    select l.creado_at as cuando,
           jsonb_build_object(
             'creado_at', l.creado_at,
             'wa_id', l.wa_id,
             'evento', l.evento,
             'ms', (l.detalle::jsonb) -> 'ms',
             'etiquetas', coalesce((l.detalle::jsonb) -> 'etiquetas', '[]'::jsonb),
             'veredicto', (l.detalle::jsonb) ->> 'veredicto',
             'modulos', (l.detalle::jsonb) -> 'modulos',
             'prompt_chars', (l.detalle::jsonb) -> 'prompt_chars'
           ) as f
      from public.lr_suite_agenda_log l
     where l.tenant_id::text = p_tenant::text
       and l.origen = 'webhook'
       and l.evento in ('respondido', 'atajo de fotos', 'atajo de fotos: se pidió elegir')
       and exists (select 1 from public.lr_agente_miembros m where m.user_id = auth.uid() and m.tenant_id = p_tenant)
     order by l.creado_at desc
     limit least(greatest(coalesce(p_limite, 60), 1), 200)
  ) t;
$$;
revoke all on function public.lr_agente_mis_respuestas(uuid, integer) from public, anon;
grant execute on function public.lr_agente_mis_respuestas(uuid, integer) to authenticated, service_role;

-- Comprobación (debe devolver una fila con existe = true):
-- select exists (select 1 from information_schema.columns
--                 where table_name = 'lr_suite_agenda_config' and column_name = 'prompt_por_modulos') as existe;

-- Para encender el interruptor solo en tu cuenta de pruebas (cambia 'jorgeluis' si es otra):
-- update public.lr_suite_agenda_config set prompt_por_modulos = true
--  where tenant_id = (select id from public.lr_agente_tenants where clave = 'jorgeluis');
