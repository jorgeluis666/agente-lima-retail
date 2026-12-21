-- El portero del producto: «¿de qué clientes eres miembro?».
--
-- ⚠️ ESTE ARCHIVO NO SE APLICA AL PROYECTO DE LA AGENCIA. ⚠️
--
-- Vive en `producto/BBDD/` y NO en `supabase/migrations/` justamente para que el workflow «Aplicar
-- una migración» no lo encuentre. Aplicado a la base de `suite.limaretail.com` reemplazaría las
-- políticas de la Suite por otras que preguntan por una pertenencia que ahí no existe, y la Suite se
-- quedaría sin ver sus propios datos. Va al proyecto de `agente.limaretail.com` y a ninguno más.
--
-- ── Qué sustituye y por qué no basta con renombrar ─────────────────────────
-- En la Suite el portero es `is_lr_suite_pending_user()`: compara el correo del usuario contra dos
-- escritos a mano, el equipo de la agencia. Eso es correcto para una herramienta de dos personas y no
-- significa nada en un producto donde los usuarios son clientes.
--
-- El atajo que hay que NO tomar, porque es el que sale solo: definir aquí una función con ese mismo
-- nombre que devuelva «es miembro de alguna cuenta». Las 83 políticas y la guarda de instalación de
-- `agenda.sql` pasarían sin tocar una línea… y cada cliente leería las conversaciones de todos los
-- demás, porque ese predicado no mira el `tenant_id`. Es el riesgo 1 del plan convertido en atajo:
-- el aislamiento tiene que estar EN la comparación, no al lado.
--
-- Por eso el portero nuevo no devuelve un sí o un no: devuelve **de qué clientes eres miembro**, y
-- la política compara el `tenant_id` de cada fila contra esa lista.
begin;

-- Devuelve los clientes de los que el usuario de la sesión es miembro. Normalmente uno; los de rol
-- 'agencia' —personal de Lima Retail— pueden ser varios.
--
-- Devuelve un conjunto y no un solo uuid a propósito. Hay una función hermana en la Suite,
-- `lr_agente_tenant_actual()`, que hace `limit 1` sobre esta misma tabla: sirve para rellenar el
-- `tenant_id` de una fila nueva, donde hay que elegir uno. Para decidir qué se puede LEER, `limit 1`
-- es un error silencioso: a alguien con dos clientes le escondería uno de los dos sin avisar, y el
-- síntoma sería «faltan conversaciones», que nadie relaciona con un portero.
create or replace function public.lr_agente_mis_tenants()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $mis$
  select m.tenant_id
  from public.lr_agente_miembros m
  where m.user_id = auth.uid()
$mis$;

-- `security definer` no es cosmético aquí, y quitarlo rompe la base entera de una forma que cuesta
-- diagnosticar: `lr_agente_miembros` también tiene RLS, y sus políticas preguntan por la pertenencia.
-- Sin `security definer`, leer la tabla llamaría a esta función, que leería la tabla, que llamaría a
-- la función: recursión infinita en la primera consulta que haga cualquiera.
--
-- Funciona porque una función `security definer` corre como su dueño, y el dueño de la tabla se
-- salta las políticas. **Lo que rompe eso es `alter table public.lr_agente_miembros force row level
-- security`**: con FORCE, ni el dueño se las salta, y vuelve la recursión. Si alguien añade esa
-- línea un día «por seguridad», esto se cae. No la añadas.
revoke all on function public.lr_agente_mis_tenants() from public, anon;
grant execute on function public.lr_agente_mis_tenants() to authenticated, service_role;

comment on function public.lr_agente_mis_tenants() is
  'Los clientes de los que el usuario de la sesión es miembro. Es el portero del producto: las políticas comparan el tenant_id de la fila contra esta lista.';

-- Y la guarda de la que depende el resto: si alguien instala las tablas antes que el portero, las
-- políticas se crearían contra una función que no existe. Postgres no se queja al crear la política
-- —comprueba la expresión al usarla—, así que el fallo aparecería en la primera consulta de un
-- cliente y no al instalar. Mejor reventar aquí.
--
-- La Suite tiene esta misma guarda para su portero en `agenda.sql:290`, y es la razón por la que
-- portar las políticas son DOS cambios y no uno: si solo se cambia el predicado del bucle y se deja
-- la guarda vieja, el instalador aborta pidiendo una función que en este proyecto no debe existir.
do $comprobar$
begin
  if to_regprocedure('public.lr_agente_mis_tenants()') is null then
    raise exception 'El portero no quedó instalado: revisa este mismo archivo antes de seguir.';
  end if;

  -- Y al revés: el portero de la Suite no pinta nada aquí. Si aparece, es que alguien ejecutó en
  -- este proyecto un archivo de la agencia, y lo que viene detrás son políticas que dejan entrar a
  -- dos correos de Lima Retail a los datos de los clientes.
  if to_regprocedure('public.is_lr_suite_pending_user()') is not null then
    raise exception 'Aquí existe is_lr_suite_pending_user(), que es el portero de la herramienta interna. Este proyecto es el del producto: revisa qué se ejecutó antes.';
  end if;
end $comprobar$;

commit;
