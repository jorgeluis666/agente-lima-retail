-- 140 · Ventas: freno con reserva, semáforo de leads, seguimiento y ciclos de pago
--
-- Cuatro cosas en una sola migración, porque se tocan entre sí:
--
-- 1. FRENO CON RESERVA. Antes `lr_agente_abrir_atencion` miraba el saldo y dejaba pasar: con veinte
--    mensajes a la vez y el saldo casi en cero, los veinte pasaban y cada uno gastaba lo suyo. Ahora
--    cada atención que pasa APARTA 2500 Tokens LR (una fila en `lr_agente_reservas`) y el siguiente
--    mensaje ve el saldo menos lo apartado. Con 10 000 de saldo solo pasan cuatro. La reserva se
--    libera al terminar el mensaje, y si la función se cae caduca sola a los 2 minutos.
--
-- 2. EL CICLO MENSUAL YA NO DEPENDE DE «vigente_hasta - 30 días». Con pago trimestral o anual esa
--    cuenta pone el ciclo en el último mes del contrato y los anteriores comparten contador. La
--    función `lr_agente_ciclo_inicio` cuenta ciclos de 30 días hacia atrás desde `vigente_hasta`;
--    para un plan mensual da exactamente lo mismo que antes.
--
-- 3. SEMÁFORO de cada conversación (verde / amarillo / gris) y los datos del seguimiento
--    automático (una sola vez por conversación, dentro de las 22 h de la ventana de Meta).
--
-- 4. `meses` en la suscripción, para que el pago trimestral o anual sepa cuántos meses compra.
--
-- Es idempotente: se puede volver a correr. La función vieja `lr_agente_descontar_tokens` conserva
-- su firma, así que las Edge Functions actuales siguen funcionando mientras se despliegan las nuevas.

begin;

-- ── 3 y 4. Columnas ─────────────────────────────────────────────────────────

alter table public.lr_suite_agenda_conversaciones
  add column if not exists semaforo          text not null default 'gris',
  add column if not exists semaforo_at       timestamptz,
  add column if not exists ultimo_cliente_at timestamptz,
  add column if not exists seguimiento_at    timestamptz;

alter table public.lr_suite_agenda_conversaciones
  drop constraint if exists lr_agenda_conversaciones_semaforo_valido;
alter table public.lr_suite_agenda_conversaciones
  add constraint lr_agenda_conversaciones_semaforo_valido
  check (semaforo in ('verde', 'amarillo', 'gris'));

-- Las conversaciones que ya existen: su último mensaje del cliente es el último mensaje, como
-- mejor aproximación, para que el seguimiento no las trate como recientes ni como inexistentes.
update public.lr_suite_agenda_conversaciones c
   set ultimo_cliente_at = coalesce(
         (select max(m.creado_at) from public.lr_suite_agenda_mensajes m
           where m.tenant_id = c.tenant_id and m.wa_id = c.wa_id and m.rol = 'cliente'),
         c.ultimo_mensaje_at)
 where c.ultimo_cliente_at is null;

create index if not exists lr_agenda_conversaciones_seguimiento_idx
  on public.lr_suite_agenda_conversaciones (ultimo_cliente_at)
  where seguimiento_at is null and semaforo in ('verde', 'amarillo');

alter table public.lr_suite_agenda_config
  add column if not exists seguimiento_activo boolean not null default true,
  add column if not exists seguimiento_horas  integer not null default 2;

alter table public.lr_suite_agenda_config
  drop constraint if exists lr_agenda_config_seguimiento_horas_valido;
alter table public.lr_suite_agenda_config
  add constraint lr_agenda_config_seguimiento_horas_valido
  check (seguimiento_horas in (2, 4));

alter table public.lr_agente_suscripciones
  add column if not exists meses integer not null default 1;
alter table public.lr_agente_suscripciones
  drop constraint if exists lr_agente_suscripciones_meses_valido;
alter table public.lr_agente_suscripciones
  add constraint lr_agente_suscripciones_meses_valido check (meses in (1, 3, 12));

-- ── 2. El ciclo mensual ─────────────────────────────────────────────────────
--
-- Ciclos de 30 días contados hacia atrás desde `vigente_hasta`: el actual es el que contiene
-- `ahora`. Con vigencia de 30 días (plan mensual) devuelve `vigente_hasta - 30 días`, igual que
-- antes. Con 90 o 360 días de vigencia devuelve el mes en curso del contrato.

create or replace function public.lr_agente_ciclo_inicio(p_vigente_hasta timestamptz, p_ahora timestamptz default now())
returns timestamptz
language sql
immutable
as $ciclo$
  select p_vigente_hasta - interval '30 days' *
         greatest(1, ceil(extract(epoch from (p_vigente_hasta - p_ahora)) / (30 * 86400.0)))::int
$ciclo$;

-- ── 1. Las reservas ─────────────────────────────────────────────────────────

create table if not exists public.lr_agente_reservas (
  id        uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.lr_agente_tenants(id) on delete cascade,
  tokens    integer not null default 2500,
  creado_at timestamptz not null default now()
);

create index if not exists lr_agente_reservas_tenant_idx
  on public.lr_agente_reservas (tenant_id, creado_at);

alter table public.lr_agente_reservas enable row level security;
revoke all on table public.lr_agente_reservas from anon, authenticated;
grant all privileges on table public.lr_agente_reservas to service_role;

comment on table public.lr_agente_reservas is
  'Tokens LR apartados por atenciones en curso. Solo la tocan las funciones del freno; caducan a los 2 minutos.';

-- El freno. Mismo contrato que antes (jsonb con ok y motivo) más `reserva_id` cuando pasa.
--
-- Lo nuevo: exige que el plan esté activo en la cuenta (`activo`), que `limite - tokens - reservas`
-- alcance para una atención (2500) y aparta esa atención. El `for update` de la fila de consumo es
-- lo que serializa a los mensajes simultáneos: el segundo espera al primero y ve su reserva.
create or replace function public.lr_agente_abrir_atencion(p_tenant uuid, p_wa_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $abrir$
declare
  v_t public.lr_agente_tenants;
  v_inicio timestamptz;
  v_fin timestamptz;
  v_leads integer;
  v_tokens bigint;
  v_reservado bigint;
  v_ya boolean;
  v_nuevo boolean := false;
  v_reserva uuid;
  c_reserva constant integer := 2500;
begin
  select * into v_t from public.lr_agente_tenants where id = p_tenant;
  if not found then
    return jsonb_build_object('ok', false, 'motivo', 'sin_cuenta');
  end if;

  if not v_t.activo or not v_t.plan_activo then
    return jsonb_build_object('ok', false, 'motivo', 'plan_inactivo');
  end if;

  -- Sin fecha de vencimiento no hay periodo que calcular, así que tampoco hay cómo contar. Un plan
  -- activo sin `vigente_hasta` es una fila incoherente, y lo seguro es no atender.
  if v_t.vigente_hasta is null or v_t.vigente_hasta <= now() then
    return jsonb_build_object('ok', false, 'motivo', 'plan_vencido',
                              'vigente_hasta', v_t.vigente_hasta);
  end if;

  v_inicio := public.lr_agente_ciclo_inicio(v_t.vigente_hasta);
  v_fin := v_inicio + interval '30 days';

  insert into public.lr_agente_consumo (tenant_id, periodo_inicio, periodo_fin)
  values (p_tenant, v_inicio, v_fin)
  on conflict (tenant_id, periodo_inicio) do nothing;

  -- El candado. Todo lo de abajo ocurre con la fila de consumo bloqueada.
  select c.leads, c.tokens into v_leads, v_tokens
    from public.lr_agente_consumo c
   where c.tenant_id = p_tenant and c.periodo_inicio = v_inicio
     for update;

  -- Con cero se comporta como lo que es: un periodo recién empezado. Un nulo en una comparación no
  -- es falso, es nulo, y en un `if` pasa de largo: la llave se abriría sola.
  v_leads := coalesce(v_leads, 0);
  v_tokens := coalesce(v_tokens, 0);

  -- Las reservas muertas (una función que se cayó) no cuentan y se limpian.
  delete from public.lr_agente_reservas
   where tenant_id = p_tenant and creado_at < now() - interval '10 minutes';
  select coalesce(sum(tokens), 0) into v_reservado
    from public.lr_agente_reservas
   where tenant_id = p_tenant and creado_at >= now() - interval '2 minutes';

  -- Los tokens cortan todo, también una conversación empezada: sin saldo no hay modelo al que
  -- preguntar. Hace falta margen para una atención entera, no solo que quede algo.
  if v_t.limite_tokens - v_tokens - v_reservado < c_reserva then
    return jsonb_build_object('ok', false, 'motivo', 'sin_tokens',
                              'tokens', v_tokens, 'limite', v_t.limite_tokens);
  end if;

  select exists (
    select 1 from public.lr_agente_leads_periodo l
     where l.tenant_id = p_tenant and l.periodo_inicio = v_inicio and l.wa_id = p_wa_id
  ) into v_ya;

  -- Un lead que ya contaba este periodo se atiende hasta el final aunque el cupo esté lleno: un
  -- negocio que nos paga no puede quedarse a medias de una negociación porque entró el lead 151.
  if not v_ya then
    if v_leads >= v_t.limite_leads then
      return jsonb_build_object('ok', false, 'motivo', 'sin_leads',
                                'leads', v_leads, 'limite', v_t.limite_leads);
    end if;

    insert into public.lr_agente_leads_periodo (tenant_id, periodo_inicio, wa_id)
    values (p_tenant, v_inicio, p_wa_id)
    on conflict do nothing;

    update public.lr_agente_consumo
       set leads = leads + 1, actualizado_at = now()
     where tenant_id = p_tenant and periodo_inicio = v_inicio;
    v_nuevo := true;
  end if;

  insert into public.lr_agente_reservas (tenant_id, tokens)
  values (p_tenant, c_reserva)
  returning id into v_reserva;

  return jsonb_build_object('ok', true, 'lead_nuevo', v_nuevo, 'periodo_inicio', v_inicio,
                            'reserva_id', v_reserva);
end $abrir$;

revoke all on function public.lr_agente_abrir_atencion(uuid, text) from public, anon, authenticated;
grant execute on function public.lr_agente_abrir_atencion(uuid, text) to service_role;

-- Suelta lo apartado cuando la atención terminó (o falló). Idempotente.
create or replace function public.lr_agente_liberar_reserva(p_reserva uuid)
returns void
language sql
security definer
set search_path = public
as $liberar$
  delete from public.lr_agente_reservas where id = p_reserva;
$liberar$;

revoke all on function public.lr_agente_liberar_reserva(uuid) from public, anon, authenticated;
grant execute on function public.lr_agente_liberar_reserva(uuid) to service_role;

-- El descuento calcula el ciclo igual que el freno. Misma firma y misma fórmula de Tokens LR.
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
  v_vigente timestamptz;
  v_inicio timestamptz;
  v_tokens_lr bigint;
begin
  v_tokens_lr := greatest(coalesce(p_entrada, 0), 0)
               + greatest(coalesce(p_cache_escribe, 0), 0)
               + public.lr_agente_peso_salida() * greatest(coalesce(p_salida, 0), 0);

  select vigente_hasta into v_vigente from public.lr_agente_tenants where id = p_tenant;
  if v_vigente is null then
    return v_tokens_lr;
  end if;

  v_inicio := public.lr_agente_ciclo_inicio(v_vigente);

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

-- ── Comprobación ────────────────────────────────────────────────────────────

do $comprobar$
begin
  if to_regprocedure('public.lr_agente_liberar_reserva(uuid)') is null then
    raise exception 'No se creó lr_agente_liberar_reserva';
  end if;
  if to_regprocedure('public.lr_agente_ciclo_inicio(timestamptz, timestamptz)') is null then
    raise exception 'No se creó lr_agente_ciclo_inicio';
  end if;
  -- Un plan mensual: vigente en 20 días → el ciclo empezó hace 10, que es vigente_hasta - 30 días.
  if public.lr_agente_ciclo_inicio(now() + interval '20 days', now()) <> now() - interval '10 days' then
    raise exception 'El ciclo de un plan mensual no coincide con vigente_hasta - 30 días';
  end if;
  -- Un trimestre: vigente en 70 días → faltan 70, el ciclo actual es el tercero y empezó hace 20.
  if public.lr_agente_ciclo_inicio(now() + interval '70 days', now()) <> now() + interval '70 days' - interval '90 days' then
    raise exception 'El ciclo de un plan trimestral está mal calculado';
  end if;
  if not exists (select 1 from pg_tables where schemaname = 'public'
                  and tablename = 'lr_agente_reservas' and rowsecurity) then
    raise exception 'lr_agente_reservas no existe o quedó sin RLS';
  end if;
  if exists (
    select 1 from information_schema.role_routine_grants
     where routine_schema = 'public'
       and routine_name in ('lr_agente_abrir_atencion', 'lr_agente_liberar_reserva',
                            'lr_agente_descontar_tokens')
       and grantee in ('anon', 'authenticated', 'PUBLIC')
  ) then
    raise exception 'Una función del freno quedó abierta a anon/authenticated';
  end if;
  if exists (
    select 1 from information_schema.role_table_grants
     where table_schema = 'public' and table_name = 'lr_agente_reservas'
       and grantee in ('anon', 'authenticated')
  ) then
    raise exception 'lr_agente_reservas está al alcance del navegador';
  end if;
end $comprobar$;

commit;
