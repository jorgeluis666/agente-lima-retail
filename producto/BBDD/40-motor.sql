-- Lo que le falta a la base para que corra el motor del agente, y la doble llave del gasto.
--
-- ⚠️ ESTE ARCHIVO NO SE APLICA AL PROYECTO DE LA AGENCIA. ⚠️ Ver la cabecera de 00-portero.sql.
--
-- Se ejecuta DESPUÉS de 30-planes.sql. Cuatro bloques:
--
--   1. Matar al cliente cero. En la Suite es el respaldo que hace que todo siga funcionando con un
--      solo negocio; aquí es el agujero por el que los datos de un cliente acabarían en la cuenta
--      de otro. Se desarma a propósito y con ruido.
--   2. Las dos tablas que el motor lee y que el instalador no traía: los criterios del revisor y
--      la bitácora de corridas.
--   3. El historial de consumo, una fila por llamada al modelo, con su cliente.
--   4. El contador del periodo y las dos funciones que lo usan: una autoriza antes de llamar a la
--      IA y la otra anota lo gastado después.
begin;

do $guarda$
begin
  if to_regprocedure('public.lr_agente_mis_tenants()') is null then
    raise exception 'Falta public.lr_agente_mis_tenants(). Ejecuta antes producto/BBDD/00-portero.sql';
  end if;
  if to_regclass('public.lr_agente_tenants') is null then
    raise exception 'Falta public.lr_agente_tenants. Ejecuta los pasos anteriores de INSTALAR.md';
  end if;
  -- 30-planes.sql tiene que haber corrido: la doble llave lee sus columnas.
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'lr_agente_tenants' and column_name = 'plan_activo'
  ) then
    raise exception 'Falta la columna plan_activo. Ejecuta antes producto/BBDD/30-planes.sql';
  end if;
end $guarda$;

-- ═══════════════════════════════════════════════════════════════════════════
-- 1. Aquí no hay cliente cero
-- ═══════════════════════════════════════════════════════════════════════════
-- `20261209093000_agente_multicliente.sql` es una migración pensada para una base que YA estaba
-- funcionando con un solo negocio. Para no romper nada aquel día, le puso a cada tabla de la agenda
-- un `default public.lr_agente_tenant_cero()`: toda fila que no diga de quién es, es de Lima Retail.
-- En la Suite eso es exactamente lo correcto.
--
-- En el producto es lo contrario de lo correcto. Un `insert` al que se le olvide el `tenant_id` no
-- falla: acierta, y guarda la conversación de un cliente en la cuenta de otro. Es el fallo que no se
-- nota —nadie ve un error, los datos simplemente aparecen donde no son— y es justo el que un
-- producto multicliente no se puede permitir.
--
-- Así que se quita el default. A partir de aquí, una fila sin `tenant_id` revienta con una
-- violación de `not null`, que es ruidosa, inmediata y aparece en la bitácora de la función que la
-- provocó.
do $sin_default$
declare
  v_tabla text;
  v_tablas text[] := array[
    'lr_suite_agenda_config',
    'lr_suite_agenda_estandares',
    'lr_suite_agenda_conocimiento',
    'lr_suite_agenda_conversaciones',
    'lr_suite_agenda_mensajes',
    'lr_suite_agenda_citas',
    'lr_suite_agenda_revisiones',
    'lr_suite_agenda_solicitudes',
    'lr_suite_agenda_log'
  ];
begin
  foreach v_tabla in array v_tablas loop
    if to_regclass('public.' || v_tabla) is not null then
      execute format('alter table public.%I alter column tenant_id drop default', v_tabla);
    end if;
  end loop;
end $sin_default$;

-- La bitácora es la excepción, y conviene entender por qué antes de "arreglarla".
--
-- Hay eventos que de verdad no son de nadie: «llegó un mensaje a un número que no está dado de
-- alta» ocurre precisamente cuando no se pudo averiguar de quién era. Con `tenant_id not null` ese
-- apunte no se puede escribir, y el único rastro del intento desaparece justo en el caso en que más
-- falta hace. Así que aquí sí se admite nulo: significa «no se supo», no «se olvidó».
do $log_sin_tenant$
begin
  if to_regclass('public.lr_suite_agenda_log') is not null then
    execute 'alter table public.lr_suite_agenda_log alter column tenant_id drop not null';
  end if;
end $log_sin_tenant$;

-- ── Un defecto que venía de la Suite y aquí se arregla ─────────────────────
-- `lr_suite_agenda_log.origen` solo admite cinco valores, y el motor escribe dos más: «datos»
-- (cuando no pudo leer los criterios o el conocimiento) y «voz» (cuando no pudo transcribir una
-- nota). El CHECK los rechaza, `anotar()` se traga el error para no cortar la conversación, y el
-- resultado es que esos dos apuntes no se escriben jamás.
--
-- O sea que el rastro desaparece exactamente en los dos casos en los que alguien iría a buscarlo.
-- No se nota porque nadie echa de menos una línea que nunca existió.
do $origenes$
declare
  v_check text;
begin
  if to_regclass('public.lr_suite_agenda_log') is null then
    return;
  end if;
  select con.conname into v_check
    from pg_constraint con
   where con.conrelid = 'public.lr_suite_agenda_log'::regclass
     and con.contype = 'c'
     and pg_get_constraintdef(con.oid) like '%origen%';
  if v_check is not null then
    execute format('alter table public.lr_suite_agenda_log drop constraint %I', v_check);
  end if;
  execute $$alter table public.lr_suite_agenda_log
              add constraint lr_suite_agenda_log_origen_valido
              check (origen in ('webhook', 'claude', 'validacion', 'calendar', 'panel', 'datos', 'voz'))$$;
end $origenes$;

-- Y la función que devolvía el respaldo deja de devolverlo.
--
-- No se borra: `lr_suite_agenda_huecos`, `lr_suite_agenda_reservar` y `lr_suite_agenda_cancelar` la
-- llaman dentro de un `coalesce(p_tenant, lr_agente_tenant_cero())`, y borrarla las rompería al
-- crearlas. Lo que se hace es que, si alguien llega hasta aquí, se entere: COALESCE no evalúa el
-- segundo argumento cuando el primero no es nulo, así que esto solo salta cuando una llamada se
-- olvidó de decir de qué cliente es. Que es exactamente cuando queremos que salte.
create or replace function public.lr_agente_tenant_cero()
returns uuid
language plpgsql
stable
security definer
set search_path = public
as $cero$
begin
  raise exception
    'En el producto no hay cliente cero: la llamada tiene que decir de qué cliente es (p_tenant). '
    'Si ves esto en la bitácora, hay una función del motor que no está pasando el tenant_id.';
end $cero$;

revoke all on function public.lr_agente_tenant_cero() from public, anon;
grant execute on function public.lr_agente_tenant_cero() to authenticated, service_role;

comment on function public.lr_agente_tenant_cero() is
  'Reventaba a propósito: en el producto no existe el cliente cero. Ver producto/BBDD/40-motor.sql.';

-- La fila `lima-retail` que creó el paso 3 se queda donde está, y no es descuido.
--
-- Borrarla arrastraría en cascada la configuración y los estándares que `agenda.sql` dejó sembrados,
-- que son la plantilla con la que se da de alta un cliente nuevo. Y es inofensiva: nadie es miembro
-- de ella, así que RLS no se la enseña a ningún cliente, y sin el default de arriba ya no le cae
-- nada nuevo encima. Lo que sí se comprueba es que no tenga conversaciones: si las tiene, es que
-- alguien atendió mensajes antes de quitar el default y hay datos mal atribuidos que mirar a mano.
do $cero_vacio$
declare
  v_cero uuid;
  v_conversaciones bigint;
begin
  select id into v_cero from public.lr_agente_tenants where clave = 'lima-retail';
  if v_cero is null then
    return;
  end if;
  select count(*) into v_conversaciones
    from public.lr_suite_agenda_conversaciones where tenant_id = v_cero;
  if v_conversaciones > 0 then
    raise exception
      'La cuenta plantilla «lima-retail» tiene % conversaciones. Son mensajes que se atendieron sin saber de qué cliente eran: revísalos antes de seguir.',
      v_conversaciones;
  end if;
end $cero_vacio$;

-- ═══════════════════════════════════════════════════════════════════════════
-- 2. Las dos tablas que el motor lee y el instalador no traía
-- ═══════════════════════════════════════════════════════════════════════════

-- ── Criterios del revisor ──────────────────────────────────────────────────
-- El asistente escribe un borrador y un segundo pase lo juzga antes de enviarlo. Lo que juzga sale
-- de aquí: una fila por criterio, por cliente. Sin esta tabla el revisor no tiene contra qué
-- comparar y el motor arranca sin su mitad de seguridad.
-- Las tres columnas son las que lee `leerCriterios` en `datos.ts`, con sus nombres exactos: la
-- pregunta que llegó, la respuesta que el equipo dejó bien escrita, y qué se corrigió. El revisor
-- los usa como ejemplos, de ahí que no sean reglas sino pares.
create table if not exists public.lr_suite_agenda_criterio (
  id bigserial primary key,
  tenant_id uuid not null references public.lr_agente_tenants(id) on delete cascade,
  pregunta text not null default '',
  respuesta_pulida text not null default '',
  criterio text not null default '',
  activo boolean not null default true,
  orden integer not null default 0,
  created_at timestamptz not null default now()
);

create index if not exists lr_suite_agenda_criterio_tenant_idx
  on public.lr_suite_agenda_criterio(tenant_id, activo, orden);

-- ── Corridas del motor ─────────────────────────────────────────────────────
-- En la Suite esto va al módulo «Control de Automatización», que son cinco tablas y sus cron. Aquí
-- no se porta ese módulo: el cliente no lo tiene y nosotros solo necesitamos poder contestar «¿este
-- cliente está siendo atendido, y cuándo fue lo último?».
--
-- Lo que sí se conserva es la FIRMA de la función, para que `base.ts` se porte sin tocar su cuerpo y
-- la diferencia entre la Suite y el producto siga cabiendo en un archivo. Lo único que se le añade
-- es el cliente, que allí no hacía falta.
create table if not exists public.lr_agente_corridas (
  id bigserial primary key,
  tenant_id uuid references public.lr_agente_tenants(id) on delete cascade,
  pieza text not null,
  estado text not null check (estado in ('ok', 'error')),
  detalle jsonb not null default '{}'::jsonb,
  error text,
  desde timestamptz,
  hasta timestamptz not null default now()
);

create index if not exists lr_agente_corridas_mirar_idx
  on public.lr_agente_corridas(tenant_id, pieza, hasta desc);

-- Una corrida correcta por pieza, por cliente y por hora; los errores, todos. Es la misma regla de
-- la Suite y por el mismo motivo: cien mensajes al día no pueden tapar lo que de verdad hay que ver
-- ni hacer crecer la tabla sin freno.
create or replace function public.lr_suite_agenda_automation_anotar(
  p_pieza text,
  p_estado text,
  p_detalle jsonb default '{}'::jsonb,
  p_error text default null,
  p_desde timestamptz default null,
  p_tenant uuid default null
)
returns bigint
language plpgsql
security definer
set search_path = public
as $anotar$
declare
  v_ultima timestamptz;
  v_id bigint;
begin
  if p_pieza not like 'asistente-%' then
    raise exception 'Esta función solo anota las piezas del asistente: %', p_pieza;
  end if;

  if p_estado = 'ok' then
    select max(c.hasta) into v_ultima
      from public.lr_agente_corridas c
     where c.pieza = p_pieza
       and c.estado = 'ok'
       and c.tenant_id is not distinct from p_tenant;
    if v_ultima is not null and v_ultima > now() - interval '1 hour' then
      return null;
    end if;
  end if;

  insert into public.lr_agente_corridas (tenant_id, pieza, estado, detalle, error, desde)
  values (p_tenant, p_pieza, p_estado, coalesce(p_detalle, '{}'::jsonb), p_error, p_desde)
  returning id into v_id;

  return v_id;
end $anotar$;

revoke all on function public.lr_suite_agenda_automation_anotar(text, text, jsonb, text, timestamptz, uuid)
  from public, anon, authenticated;
grant execute on function public.lr_suite_agenda_automation_anotar(text, text, jsonb, text, timestamptz, uuid)
  to service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- 3. El historial de consumo
-- ═══════════════════════════════════════════════════════════════════════════
-- Una fila por llamada al modelo. El costo se congela al anotarlo, no al mirarlo: los precios
-- cambian, y si se calculara al leer, el gasto de marzo se recalcularía con los precios de agosto y
-- las cifras de un mes cerrado cambiarían solas.
--
-- Esta tabla es el archivo: sirve para auditar, para discutir una factura y para ver el margen real.
-- NO es lo que se lee para frenar —eso sería un escaneo que crece, y el cliente que más paga sería
-- el que más lento responde—. Para frenar está el contador del bloque 4.
create table if not exists public.lr_suite_agente_uso (
  id bigserial primary key,
  tenant_id uuid not null references public.lr_agente_tenants(id) on delete cascade,
  agente text not null,
  llamada text not null default 'chat',
  wa_id text,
  audio_bytes integer not null default 0,
  usuario text,
  modelo text not null default 'desconocido',
  esfuerzo text,
  entrada integer not null default 0,
  salida integer not null default 0,
  cache_lee integer not null default 0,
  cache_escribe integer not null default 0,
  busquedas integer not null default 0,
  codigo integer not null default 0,
  costo_usd numeric(12, 6) not null default 0,
  creado_at timestamptz not null default now()
);

create index if not exists lr_suite_agente_uso_tenant_idx
  on public.lr_suite_agente_uso(tenant_id, creado_at desc);

-- ═══════════════════════════════════════════════════════════════════════════
-- 4. El contador del periodo y la doble llave
-- ═══════════════════════════════════════════════════════════════════════════
-- El periodo es la ventana de 30 días que termina en `vigente_hasta`, no el mes del calendario.
-- Cobramos cada 30 días desde que pagan: si el contador se reiniciara el día 1, quien paga el 20
-- estrenaría cupo dos veces en diez días. Al renovarse `vigente_hasta` el periodo se mueve solo y
-- nace una fila nueva; las viejas se quedan como historia.
create table if not exists public.lr_agente_consumo (
  tenant_id uuid not null references public.lr_agente_tenants(id) on delete cascade,
  periodo_inicio timestamptz not null,
  periodo_fin timestamptz not null,
  leads integer not null default 0,
  tokens bigint not null default 0,
  costo_usd numeric(12, 6) not null default 0,
  actualizado_at timestamptz not null default now(),
  primary key (tenant_id, periodo_inicio)
);

-- Quién contó ya como lead en este periodo.
--
-- Hace falta la lista y no solo el número: la regla es que una conversación empezada se termina.
-- Para saber si este `wa_id` ya contó hay que poder preguntarlo, y preguntarlo por su índice.
create table if not exists public.lr_agente_leads_periodo (
  tenant_id uuid not null references public.lr_agente_tenants(id) on delete cascade,
  periodo_inicio timestamptz not null,
  wa_id text not null,
  primera_vez timestamptz not null default now(),
  primary key (tenant_id, periodo_inicio, wa_id)
);

-- Ninguna de las tres se abre al navegador. El cliente ve su consumo por el panel, que lo pide a
-- una función: conceder `select` aquí sería enseñarle también el costo en dólares de cada llamada,
-- porque RLS filtra filas y no columnas.
alter table public.lr_suite_agente_uso      enable row level security;
alter table public.lr_agente_consumo        enable row level security;
alter table public.lr_agente_leads_periodo  enable row level security;
alter table public.lr_agente_corridas       enable row level security;
revoke all on public.lr_suite_agente_uso      from anon, authenticated;
revoke all on public.lr_agente_consumo        from anon, authenticated;
revoke all on public.lr_agente_leads_periodo  from anon, authenticated;
revoke all on public.lr_agente_corridas       from anon, authenticated;

-- Los criterios sí: son del cliente y los va a editar desde su panel. Van por el mismo bucle de
-- políticas que las otras nueve tablas de la agenda.
alter table public.lr_suite_agenda_criterio enable row level security;
revoke all on public.lr_suite_agenda_criterio from anon, authenticated;
grant select, insert, update, delete on public.lr_suite_agenda_criterio to authenticated;
grant usage, select on sequence public.lr_suite_agenda_criterio_id_seq to authenticated;

drop policy if exists "producto criterio lee"     on public.lr_suite_agenda_criterio;
drop policy if exists "producto criterio escribe" on public.lr_suite_agenda_criterio;
drop policy if exists "producto criterio cambia"  on public.lr_suite_agenda_criterio;
drop policy if exists "producto criterio borra"   on public.lr_suite_agenda_criterio;

create policy "producto criterio lee" on public.lr_suite_agenda_criterio
  for select to authenticated using (tenant_id in (select public.lr_agente_mis_tenants()));
create policy "producto criterio escribe" on public.lr_suite_agenda_criterio
  for insert to authenticated with check (tenant_id in (select public.lr_agente_mis_tenants()));
-- Las dos mitades del update, y la segunda es la que se olvida: sin el `with check`, un cliente
-- podría coger una fila suya y cambiarle el tenant_id para dejarla en la cuenta de otro.
create policy "producto criterio cambia" on public.lr_suite_agenda_criterio
  for update to authenticated
  using (tenant_id in (select public.lr_agente_mis_tenants()))
  with check (tenant_id in (select public.lr_agente_mis_tenants()));
create policy "producto criterio borra" on public.lr_suite_agenda_criterio
  for delete to authenticated using (tenant_id in (select public.lr_agente_mis_tenants()));

-- ── La llave que autoriza ──────────────────────────────────────────────────
-- Se llama ANTES de gastar un token, y hace dos cosas en la misma vuelta: decide y reserva.
--
-- Que reserve no es un descuido de diseño, es el diseño. Si solo decidiera, entre el «sí» y el
-- apunte del lead cabría otro mensaje, y dos conversaciones nuevas a la vez podrían pasar las dos
-- por el último hueco del plan. El `for update` sobre la fila del contador serializa eso por
-- cliente, que a este volumen no cuesta nada y hace que el tope sea un tope y no una sugerencia.
--
-- Devuelve jsonb y no un booleano porque el motivo importa: «sin tokens» y «plan vencido» se le
-- cuentan distinto al cliente, y en la bitácora son dos problemas distintos.
create or replace function public.lr_agente_abrir_atencion(
  p_tenant uuid,
  p_wa_id text
)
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
  v_ya boolean;
begin
  select * into v_t from public.lr_agente_tenants where id = p_tenant;
  if not found then
    return jsonb_build_object('ok', false, 'motivo', 'sin_cuenta');
  end if;

  if not v_t.plan_activo then
    return jsonb_build_object('ok', false, 'motivo', 'plan_inactivo');
  end if;

  -- Sin fecha de vencimiento no hay periodo que calcular, así que tampoco hay cómo contar. Un plan
  -- activo sin `vigente_hasta` es una fila incoherente, y lo seguro es no atender.
  if v_t.vigente_hasta is null or v_t.vigente_hasta <= now() then
    return jsonb_build_object('ok', false, 'motivo', 'plan_vencido',
                              'vigente_hasta', v_t.vigente_hasta);
  end if;

  v_fin := v_t.vigente_hasta;
  v_inicio := v_fin - interval '30 days';

  insert into public.lr_agente_consumo (tenant_id, periodo_inicio, periodo_fin)
  values (p_tenant, v_inicio, v_fin)
  on conflict (tenant_id, periodo_inicio) do nothing;

  select c.leads, c.tokens into v_leads, v_tokens
    from public.lr_agente_consumo c
   where c.tenant_id = p_tenant and c.periodo_inicio = v_inicio
     for update;

  -- Si por lo que sea no hay fila, los contadores se quedarían nulos, y una comparación contra nulo
  -- no es falsa: es nula, que en un `if` pasa de largo. O sea que la llave se abriría sola. Con
  -- cero se comporta como lo que es: un periodo recién empezado.
  v_leads := coalesce(v_leads, 0);
  v_tokens := coalesce(v_tokens, 0);

  -- Los tokens cortan todo, también una conversación empezada. No hay matiz posible: sin tokens no
  -- hay modelo al que preguntar.
  if v_tokens >= v_t.limite_tokens then
    return jsonb_build_object('ok', false, 'motivo', 'sin_tokens',
                              'tokens', v_tokens, 'limite', v_t.limite_tokens);
  end if;

  select exists (
    select 1 from public.lr_agente_leads_periodo l
     where l.tenant_id = p_tenant and l.periodo_inicio = v_inicio and l.wa_id = p_wa_id
  ) into v_ya;

  if v_ya then
    -- Ya contaba este periodo: se le sigue atendiendo hasta el final aunque el cupo esté lleno. Un
    -- negocio que nos paga no puede quedarse a medias de una negociación porque entró el lead 151.
    return jsonb_build_object('ok', true, 'lead_nuevo', false, 'periodo_inicio', v_inicio);
  end if;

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

  return jsonb_build_object('ok', true, 'lead_nuevo', true, 'periodo_inicio', v_inicio);
end $abrir$;

revoke all on function public.lr_agente_abrir_atencion(uuid, text) from public, anon, authenticated;
grant execute on function public.lr_agente_abrir_atencion(uuid, text) to service_role;

-- ── Lo que se anota después ────────────────────────────────────────────────
-- Qué cuenta como «token consumido», que es una decisión de producto y no de ingeniería:
--
--   entrada + salida + cache_escribe.  La lectura de caché NO cuenta.
--
-- El motivo es que contarla sería cobrarle al cliente por nuestra optimización. El prompt del
-- sistema va cacheado y se relee en cada llamada: con veinte mil tokens de prompt, cien mensajes
-- harían dos millones de `cache_lee` que a nosotros nos cuestan céntimos —se facturan al 10 %— y
-- se comerían dos tercios del plan Emprendedor. El cliente vería su cupo evaporarse sin haber
-- hablado con nadie, y tendría razón en quejarse.
--
-- El costo en dólares sí se acumula entero, con caché incluida: ese es nuestro número, el que dice
-- si el margen de S/ 100 se está cumpliendo. Uno es la promesa que vendimos; el otro, la verdad.
create or replace function public.lr_agente_anotar_consumo(
  p_tenant uuid,
  p_tokens bigint,
  p_costo_usd numeric default 0
)
returns void
language plpgsql
security definer
set search_path = public
as $anotar_consumo$
declare
  v_inicio timestamptz;
begin
  select vigente_hasta - interval '30 days' into v_inicio
    from public.lr_agente_tenants where id = p_tenant;

  if v_inicio is null then
    return;
  end if;

  update public.lr_agente_consumo
     set tokens = tokens + greatest(coalesce(p_tokens, 0), 0),
         costo_usd = costo_usd + greatest(coalesce(p_costo_usd, 0), 0),
         actualizado_at = now()
   where tenant_id = p_tenant and periodo_inicio = v_inicio;
end $anotar_consumo$;

revoke all on function public.lr_agente_anotar_consumo(uuid, bigint, numeric) from public, anon, authenticated;
grant execute on function public.lr_agente_anotar_consumo(uuid, bigint, numeric) to service_role;

-- ── Lo que el panel puede preguntar ────────────────────────────────────────
-- El cliente ve cuánto lleva gastado del plan, y solo eso: ni el costo en dólares, ni los de otros.
create or replace function public.lr_agente_mi_consumo()
returns table (
  leads integer,
  limite_leads integer,
  tokens bigint,
  limite_tokens bigint,
  periodo_inicio timestamptz,
  periodo_fin timestamptz
)
language sql
stable
security definer
set search_path = public
as $mio$
  select
    coalesce(c.leads, 0),
    t.limite_leads,
    coalesce(c.tokens, 0),
    t.limite_tokens,
    t.vigente_hasta - interval '30 days',
    t.vigente_hasta
  from public.lr_agente_tenants t
  left join public.lr_agente_consumo c
    on c.tenant_id = t.id
   and c.periodo_inicio = t.vigente_hasta - interval '30 days'
  where t.id in (select public.lr_agente_mis_tenants())
$mio$;

revoke all on function public.lr_agente_mi_consumo() from public, anon;
grant execute on function public.lr_agente_mi_consumo() to authenticated, service_role;

-- ── Y la comprobación de que todo lo de arriba quedó como dice ─────────────
do $comprobar$
declare
  v_faltan text[] := '{}';
  v_tabla text;
  v_con_default text;
begin
  foreach v_tabla in array array[
    'lr_suite_agenda_criterio', 'lr_agente_corridas', 'lr_suite_agente_uso',
    'lr_agente_consumo', 'lr_agente_leads_periodo'
  ] loop
    if to_regclass('public.' || v_tabla) is null then
      v_faltan := v_faltan || v_tabla;
    end if;
  end loop;
  if array_length(v_faltan, 1) is not null then
    raise exception 'No se crearon estas tablas: %', array_to_string(v_faltan, ', ');
  end if;

  if to_regprocedure('public.lr_agente_abrir_atencion(uuid, text)') is null then
    raise exception 'No se creó lr_agente_abrir_atencion';
  end if;
  if to_regprocedure('public.lr_agente_anotar_consumo(uuid, bigint, numeric)') is null then
    raise exception 'No se creó lr_agente_anotar_consumo';
  end if;

  -- Lo importante del bloque 1: que no quede ni un default apuntando al cliente cero.
  select string_agg(c.table_name, ', ') into v_con_default
    from information_schema.columns c
   where c.table_schema = 'public'
     and c.column_name = 'tenant_id'
     and c.column_default is not null;
  if v_con_default is not null then
    raise exception
      'Estas tablas siguen con un default en tenant_id (%): una fila sin cliente acabaría en la cuenta plantilla en vez de fallar.',
      v_con_default;
  end if;

  -- Y que el cliente no pueda leer el contador ni el costo por su cuenta.
  if exists (
    select 1 from information_schema.role_table_grants
     where table_schema = 'public'
       and table_name in ('lr_suite_agente_uso', 'lr_agente_consumo', 'lr_agente_leads_periodo')
       and grantee in ('anon', 'authenticated')
  ) then
    raise exception 'El contador o el historial de consumo quedaron abiertos a anon/authenticated.';
  end if;
end $comprobar$;

commit;
