-- 380 · Verificación (solo lectura). Una fila con 6 columnas; las seis deben salir en true.
select
  to_regclass('public.lr_agente_prompt_versiones') is not null as tabla_versiones,
  to_regclass('public.lr_agente_config_chats') is not null as tabla_chats,
  exists (select 1 from pg_indexes where schemaname = 'public'
          and indexname = 'lr_agente_prompt_versiones_activa_ux') as una_sola_activa,
  not has_table_privilege('authenticated', 'public.lr_agente_prompt_versiones', 'select')
    and not has_table_privilege('anon', 'public.lr_agente_prompt_versiones', 'select') as versiones_cerradas,
  not has_function_privilege('authenticated', 'public.lr_agente_guardar_prompt(text, text, text, text, uuid)', 'execute')
    and not has_function_privilege('anon', 'public.lr_agente_activar_prompt(text, integer)', 'execute') as funciones_cerradas,
  (select count(*) from pg_catalog.pg_policies where schemaname = 'public'
     and tablename = 'lr_agente_config_chats' and policyname = 'chat propio') = 1 as chat_propio;
