-- ════════════════════════════════════════════════════════════════════════════
-- Paso 12 · Que el panel pueda enseñar el número conectado
--
-- El panel enseñaba «conectado» o «no conectado» y nada más, porque `lr_agente_numeros` guarda el
-- token y está cerrada entera a cualquier sesión de navegador. Eso está bien y no se toca: el día
-- que esa tabla se abrió «un momentito», el token de WhatsApp quedó legible con la clave pública.
--
-- Lo que hace falta es enseñar el número, no el token. Para eso está esta función: `security
-- definer`, devuelve solo las columnas que no son secretas y filtra por las cuentas de quien llama.
-- La tabla sigue cerrada; lo que se abre es una ventana del tamaño exacto.
--
-- Es idempotente.
-- ════════════════════════════════════════════════════════════════════════════

begin;

create or replace function public.lr_agente_mi_numero()
returns table (
  phone_number_id text,
  waba_id text,
  numero text,
  activo boolean,
  conectado_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $mio$
  -- `token` no está en la lista de arriba y no puede estarlo: lo que esta función devuelve va a un
  -- navegador. Si alguna vez hace falta otra columna, que se añada mirando esta frase.
  select n.phone_number_id, n.waba_id, n.numero, n.activo, n.updated_at
    from public.lr_agente_numeros n
   where n.tenant_id in (select public.lr_agente_mis_tenants())
     and n.activo
   order by n.updated_at desc
   limit 1
$mio$;

revoke all on function public.lr_agente_mi_numero() from public, anon;
grant execute on function public.lr_agente_mi_numero() to authenticated, service_role;

comment on function public.lr_agente_mi_numero() is
  'El número conectado del cliente que llama, SIN el token. La tabla lr_agente_numeros sigue cerrada a anon y a authenticated: esta función es la única ventana, y devuelve solo lo que puede verse en un navegador.';

do $comprobar$
begin
  if to_regprocedure('public.lr_agente_mi_numero()') is null then
    raise exception 'No quedó creada lr_agente_mi_numero().';
  end if;

  -- Si alguien abre la tabla «un momentito», que este paso lo diga.
  if exists (
    select 1 from information_schema.role_table_grants
     where table_schema = 'public' and table_name = 'lr_agente_numeros'
       and grantee in ('anon', 'authenticated')) then
    raise exception 'lr_agente_numeros está abierta a una sesión de navegador: ahí vive el token.';
  end if;

  raise notice 'Paso 12 listo: el panel puede enseñar el número y la tabla del token sigue cerrada.';
end $comprobar$;

commit;
