-- 290 · Diagnóstico de respuestas para el panel («Mejora tu Agente» → Diagnóstico)
--
-- La bitácora (lr_suite_agenda_log) está cerrada al navegador. Esta función deja ver SOLO las últimas
-- respuestas del negocio del que quien llama es miembro: la hora, el cliente, cuánto tardó cada parte
-- (en milisegundos) y las etiquetas «lenta» y «repeticion». No devuelve el contenido de los mensajes.
-- Se puede correr más de una vez.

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
             'veredicto', (l.detalle::jsonb) ->> 'veredicto'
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

-- Comprobación (debe devolver true):
-- select to_regprocedure('public.lr_agente_mis_respuestas(uuid,integer)') is not null as existe;
