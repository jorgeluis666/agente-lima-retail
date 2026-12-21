-- Las tablas de cuentas: quién eres y a qué cliente perteneces.
--
-- ⚠️ ESTE ARCHIVO NO SE APLICA AL PROYECTO DE LA AGENCIA. ⚠️ Ver la cabecera de 00-portero.sql.
--
-- Esto faltaba, y se descubrió construyendo la app: `10-politicas.sql` porta las nueve tablas de la
-- agenda, pero `lr_agente_tenants` y `lr_agente_miembros` se quedaron con las políticas de
-- `20261209093000_agente_multicliente.sql`, que preguntan por `is_lr_suite_pending_user()`. En este
-- proyecto esa función no existe, así que la primera pregunta que hace la app al entrar —«¿de qué
-- cuenta soy miembro?»— fallaba, y sin respuesta no sabe si enseñar la bandeja o la pantalla del
-- primer número.
--
-- Se ejecuta DESPUÉS de 00-portero.sql.
begin;

do $cuentas$
begin
  if to_regprocedure('public.lr_agente_mis_tenants()') is null then
    raise exception 'Falta public.lr_agente_mis_tenants(). Ejecuta antes producto/BBDD/00-portero.sql';
  end if;

  -- ── lr_agente_tenants ────────────────────────────────────────────────────
  -- Solo lectura, y solo de los clientes de los que eres miembro. Crear o cambiar una cuenta no es
  -- cosa del cliente: lo hace el alta, que corre en la Edge Function.
  execute 'alter table public.lr_agente_tenants enable row level security';
  execute 'revoke all on public.lr_agente_tenants from anon, authenticated';
  execute 'grant select on public.lr_agente_tenants to authenticated';

  -- La vieja se quita por nombre. Dejarla viva sería dejar una segunda puerta: dos políticas de
  -- SELECT sobre la misma tabla se suman con OR, así que basta una permisiva olvidada para que no
  -- haya aislamiento, y no daría ningún error.
  execute 'drop policy if exists "tenants lee" on public.lr_agente_tenants';
  execute 'drop policy if exists "producto tenants lee" on public.lr_agente_tenants';
  execute 'create policy "producto tenants lee" on public.lr_agente_tenants for select to authenticated
             using (id in (select public.lr_agente_mis_tenants()))';

  -- ── lr_agente_miembros ───────────────────────────────────────────────────
  -- Ves a los miembros de tu cuenta: es lo que permite mostrar quién atiende cada conversación.
  --
  -- Esta es la política que parece que se va a morder la cola —pregunta por la pertenencia leyendo
  -- la tabla de pertenencias— y no lo hace, porque `lr_agente_mis_tenants()` es `security definer`
  -- y corre como su dueño, que se salta las políticas. Lo que rompería eso es un
  -- `force row level security` sobre esta tabla: con FORCE ni el dueño se las salta y vuelve la
  -- recursión infinita, en la primera consulta que haga cualquiera. No lo pongas.
  execute 'alter table public.lr_agente_miembros enable row level security';
  execute 'revoke all on public.lr_agente_miembros from anon, authenticated';
  execute 'grant select on public.lr_agente_miembros to authenticated';

  execute 'drop policy if exists "miembros lee" on public.lr_agente_miembros';
  execute 'drop policy if exists "producto miembros lee" on public.lr_agente_miembros';
  execute 'create policy "producto miembros lee" on public.lr_agente_miembros for select to authenticated
             using (tenant_id in (select public.lr_agente_mis_tenants()))';

  -- Sin políticas de insert, update ni delete, y a propósito. Invitar al segundo usuario todavía no
  -- existe como pantalla, y una política que concede un poder que ninguna pantalla usa es un poder
  -- que nadie mira. Cuando se construya la invitación, entra aquí y con la prueba delante.

  -- ── lr_agente_numeros ────────────────────────────────────────────────────
  -- Aquí vive el `token` de WhatsApp de cada cliente, en texto. Esta tabla NO se abre a
  -- `authenticated`: ni select. Quien la necesita es el webhook, que corre como `service_role`.
  --
  -- El día que la app tenga que enseñar «tu número conectado», no se concede select a esta tabla:
  -- se hace una vista o una función que devuelva el número y deje el token fuera. Conceder select
  -- «solo para leer el número» entrega también el token, porque RLS filtra filas y no columnas.
  execute 'alter table public.lr_agente_numeros enable row level security';
  execute 'revoke all on public.lr_agente_numeros from anon, authenticated';
  execute 'drop policy if exists "numeros lee" on public.lr_agente_numeros';
end $cuentas$;

-- Y la comprobación de que lo de arriba quedó como dice. Se hace aquí y no en la prueba porque esto
-- corre contra la base de verdad: si alguien concede un permiso sobre la tabla del token, este
-- archivo se niega a terminar la próxima vez que se ejecute.
do $comprobar$
declare
  v_permisos text;
begin
  select string_agg(distinct privilege_type, ', ')
    into v_permisos
    from information_schema.role_table_grants
   where table_schema = 'public'
     and table_name = 'lr_agente_numeros'
     and grantee in ('anon', 'authenticated');

  if v_permisos is not null then
    raise exception
      'lr_agente_numeros tiene permisos para anon/authenticated (%): ahí está el token de WhatsApp de cada cliente y no debe salir de service_role.',
      v_permisos;
  end if;
end $comprobar$;

commit;
