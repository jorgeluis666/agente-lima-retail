-- Verificación de 320. Solo lee; todo debe decir OK.
select 'tabla lr_agente_modulos_reglas' as prueba,
  case when to_regclass('public.lr_agente_modulos_reglas') is not null then 'OK' else 'FALLA' end as resultado
union all
select 'RLS encendido en la tabla',
  case when (select relrowsecurity from pg_class where oid = to_regclass('public.lr_agente_modulos_reglas')) then 'OK' else 'FALLA' end
union all
select 'las cuatro políticas del producto',
  case when (select count(*) from pg_policies where schemaname='public'
              and tablename='lr_agente_modulos_reglas' and policyname like 'producto %') = 4
  then 'OK' else 'FALLA' end
union all
select 'trigger del tope de 10 reglas por módulo',
  case when exists (select 1 from pg_trigger where tgrelid = to_regclass('public.lr_agente_modulos_reglas')
                      and tgname = 'lr_agente_modulos_reglas_tope' and not tgisinternal)
  then 'OK' else 'FALLA' end
union all
select 'tenant_id sin valor por defecto',
  case when exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='lr_agente_modulos_reglas'
                       and column_name='tenant_id' and column_default is null)
  then 'OK' else 'FALLA' end
union all
select 'anon sin acceso a la tabla',
  case when not exists (select 1 from information_schema.role_table_grants
                         where table_schema='public' and table_name='lr_agente_modulos_reglas' and grantee='anon')
  then 'OK' else 'FALLA' end
union all
select 'columna modulos_activos en lr_suite_agenda_config',
  case when exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='lr_suite_agenda_config' and column_name='modulos_activos')
  then 'OK' else 'FALLA' end
union all
select 'ninguna cuenta tiene módulos con claves inválidas',
  case when not exists (select 1 from public.lr_suite_agenda_config
                         where not (modulos_activos <@ array['catalogo','cobro','pedido','humano']))
  then 'OK' else 'FALLA' end;
