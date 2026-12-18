-- Verificación de 330. Solo lee; todo debe decir OK.
select 'tabla lr_agente_temas' as prueba,
  case when to_regclass('public.lr_agente_temas') is not null then 'OK' else 'FALLA' end as resultado
union all
select 'RLS encendido en la tabla',
  case when (select relrowsecurity from pg_class where oid = to_regclass('public.lr_agente_temas')) then 'OK' else 'FALLA' end
union all
select 'las cuatro políticas del producto',
  case when (select count(*) from pg_policies where schemaname='public'
              and tablename='lr_agente_temas' and policyname like 'producto %') = 4
  then 'OK' else 'FALLA' end
union all
select 'trigger de validación y tope de 5 temas',
  case when exists (select 1 from pg_trigger where tgrelid = to_regclass('public.lr_agente_temas')
                      and tgname = 'lr_agente_temas_valida' and not tgisinternal)
  then 'OK' else 'FALLA' end
union all
select 'tenant_id sin valor por defecto',
  case when exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='lr_agente_temas'
                       and column_name='tenant_id' and column_default is null)
  then 'OK' else 'FALLA' end
union all
select 'anon sin acceso a la tabla',
  case when not exists (select 1 from information_schema.role_table_grants
                         where table_schema='public' and table_name='lr_agente_temas' and grantee='anon')
  then 'OK' else 'FALLA' end;
