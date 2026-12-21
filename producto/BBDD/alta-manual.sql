-- Alta manual del primer cliente, para ver la bandeja funcionando.
--
-- ⚠️ ESTE ARCHIVO NO SE APLICA AL PROYECTO DE LA AGENCIA. ⚠️
--
-- ── Qué NO es ──────────────────────────────────────────────────────────────
-- Esto **no es el alta de cliente**. La de verdad vive en la Edge Function `whatsapp`, pide el
-- número y el token y **los verifica contra Meta antes de escribir nada** —el caso que importa es
-- un token válido pegado para el cliente equivocado, al que Meta contesta 200 y todo parece
-- correcto—. Esto de aquí solo crea la cuenta y te mete dentro, para poder mirar la pantalla.
--
-- Por eso no conecta ningún número y no guarda ningún token: `lr_agente_numeros` se queda vacía.
-- Sin número conectado el agente no contesta a nadie, que es lo correcto mientras no haya pasado
-- por la verificación de Meta.
--
-- Esto se borra el día que la Edge Function esté desplegada en este proyecto.
--
-- ── Antes de correrlo ──────────────────────────────────────────────────────
-- Crea tu cuenta en la app (pestaña «Crear cuenta») y confirma el correo. Hasta que ese usuario no
-- exista, esto se niega a hacer nada: sin él no hay a quién hacer miembro.
--
-- Cambia los tres valores de abajo y ejecútalo entero.
do $alta$
declare
  v_correo text := 'CAMBIA_ESTO@tucorreo.com';   -- el correo con el que te registraste
  v_nombre text := 'Clínica Sur';                -- cómo se llama el negocio
  v_clave  text := 'clinica-sur';                -- minúsculas, números y guiones; 2 a 40

  v_user_id uuid;
  v_tenant  uuid;
begin
  select id into v_user_id from auth.users where lower(email) = lower(v_correo);

  -- Decirlo con estas palabras y no dejar que falle con un error de clave nula: la causa casi
  -- siempre es que todavía no te has registrado en la app, o que el correo no coincide.
  if v_user_id is null then
    raise exception 'No hay ningún usuario con el correo %. Regístrate primero en la app y confirma el correo.', v_correo;
  end if;

  insert into public.lr_agente_tenants(clave, nombre)
  values (v_clave, v_nombre)
  on conflict (clave) do update set nombre = excluded.nombre
  returning id into v_tenant;

  -- 'admin' es el rol de quien contrató: compra créditos, recibe los avisos del tope y da de alta
  -- al segundo usuario. Hay exactamente uno por cuenta.
  insert into public.lr_agente_miembros(user_id, tenant_id, rol)
  values (v_user_id, v_tenant, 'admin')
  on conflict (user_id, tenant_id) do update set rol = excluded.rol;

  raise notice 'Listo: % es admin de «%». Recarga la app y verás la bandeja vacía en vez de la pantalla del primer número.',
    v_correo, v_nombre;
end $alta$;
