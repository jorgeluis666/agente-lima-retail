// Las suscripciones se crean por la API de Mercado Pago, y estas pruebas vigilan las tres cosas que
// podrían romperlo sin dar un solo error:
//
//   · que el importe lo decida el navegador. El cliente contrataría «escala» por un sol cambiando
//     un número en las herramientas de desarrollo, y el cobro saldría perfecto.
//   · que el plan se deduzca del importe. Subir precios o hacer un descuento dejaría de reconocerlo
//     y el cliente pagaría sin que se le active nada.
//   · que una suscripción llegue a Mercado Pago sin que quede escrita aquí. Entonces el cobro
//     entraría y no sabríamos qué plan compró.
//
// Son pruebas sobre el código fuente, no sobre la función corriendo: las Edge Functions necesitan
// Deno, Supabase y un Mercado Pago de verdad. Lo que se puede comprobar sin nada de eso es que las
// decisiones estén donde tienen que estar, y es justo lo que se pierde al refactorizar con prisa.

import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

import {PLANES, planPorClave} from "../supabase/functions/_compartido/planes.js";

const leer = (ruta) => readFileSync(new URL(ruta, import.meta.url), "utf8");

const crear = leer("../supabase/functions/crear-suscripcion/index.ts");
const webhook = leer("../supabase/functions/webhook-mercadopago/index.ts");
const verificar = leer("../supabase/functions/verificar-suscripcion/index.ts");
const activar = leer("../supabase/functions/_compartido/activar.ts");
const sql = leer("../supabase/sql/100-suscripciones.sql");
const alta = leer("../supabase/sql/110-alta-automatica.sql");
const app = leer("../app.js");
const html = leer("../index.html");
const css = leer("../estilos.css");
const config = leer("../lr-config.js");

/** Lo que `lr-config.js` le pone a la página, sin navegador. */
function planesDelEscaparate() {
  const ventana = {};
  new Function("window", config)(ventana);
  return ventana.LR_AGENTE_PLANES;
}

// Quita los comentarios antes de buscar. Sin esto, un comentario que explique lo que NO se hace
// hace fallar la prueba que comprueba que no se hace — ya pasó una vez.
//
// `[^\r\n]*` y no `.*$`: en JavaScript el punto no casa con `\r`, y estos archivos tienen finales
// de línea de Windows. Con `.*$` el comentario se quedaba entero y la prueba pasaba o fallaba por
// el motivo equivocado.
const sinComentarios = (texto) =>
  texto.replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|\s)\/\/[^\r\n]*/g, "$1");

test("el escaparate y el servidor dicen el mismo precio", () => {
  // Dos sitios con el precio es un sitio de más. Si no coinciden, el cliente ve 139 y Mercado Pago
  // le cobra otra cosa: la queja llega después del cargo.
  const escaparate = planesDelEscaparate();
  assert.equal(escaparate.length, 3);

  for (const p of escaparate) {
    const servidor = planPorClave(p.clave);
    assert.ok(servidor, `lr-config.js ofrece «${p.clave}» y planes.js no lo conoce`);
    assert.equal(servidor.precio, p.precio, `el precio de ${p.clave} no coincide`);
    assert.equal(servidor.limite_leads, p.leads, `el tope de leads de ${p.clave} no coincide`);
    assert.equal(servidor.limite_tokens, p.tokens, `el tope de tokens de ${p.clave} no coincide`);
  }

  // Y al revés: un plan en el servidor que no está en el escaparate no se puede contratar, pero sí
  // se puede pedir a mano. Mejor que no exista uno suelto.
  assert.equal(Object.keys(PLANES).length, escaparate.length);
});

test("el navegador manda la clave del plan y nada más", () => {
  // El cuerpo de la petición, tal como lo escribe el panel.
  const cuerpo = app.match(/body: JSON\.stringify\(\{plan: p\.clave, ciclo: cicloElegido\}\)/);
  assert.ok(cuerpo, "app.js debería mandar solo {plan, ciclo} (dos claves) a crear-suscripcion");

  // Y la función lo lee así: el tipo del cuerpo tiene un campo y uno solo.
  const tipo = crear.match(/let cuerpo: \{([^}]*)\}/);
  assert.ok(tipo, "no se encontró el tipo del cuerpo en crear-suscripcion");
  assert.equal(tipo[1].trim(), "plan?: string; ciclo?: string");

  // Lo que de verdad importa: el importe no sale del cuerpo.
  const limpio = sinComentarios(crear);
  assert.doesNotMatch(limpio, /cuerpo\.(precio|importe|monto|amount)/);
  // El importe sale del plan y del ciclo, los dos del servidor: nunca del cuerpo.
  assert.match(limpio, /const importe = importeDelCiclo\(plan, ciclo\)/);
  assert.match(limpio, /transaction_amount: importe/);
});

test("la suscripción lleva el tenant dentro y nace sin pagar", () => {
  const limpio = sinComentarios(crear);

  // `external_reference` es la segunda cuerda: si la fila no se escribió, al menos se sabrá de
  // quién era el dinero. Vale el tenant y no el correo, que es lo que era frágil.
  assert.match(limpio, /external_reference: tenantId/);
  assert.doesNotMatch(limpio, /external_reference: *(user\.email|correo)/);

  // `pending` es lo que hace que Mercado Pago devuelva un enlace donde el cliente pone su tarjeta,
  // en vez de pedirnos el token de una tarjeta que no tenemos ni queremos tener.
  assert.match(limpio, /status: "pending"/);

  // Y el cliente y la cuenta salen del JWT, no del cuerpo.
  assert.match(limpio, /db\.auth\.getUser\(jwt\)/);
  assert.doesNotMatch(limpio, /cuerpo\.(tenant|tenant_id|tenantId|correo|email)/);
});

test("si la fila no se puede escribir, la suscripción se cancela", () => {
  // Más vale no vender que vender sin saber a quién: sin fila, el cobro entraría y no sabríamos qué
  // plan compró.
  const insercion = crear.indexOf('.from("lr_agente_suscripciones").insert');
  const respuesta = crear.indexOf("init_point: String(creada.init_point)");
  assert.ok(insercion > 0, "crear-suscripcion no escribe la fila");
  assert.ok(respuesta > 0, "crear-suscripcion no devuelve el enlace");
  assert.ok(insercion < respuesta, "la fila tiene que escribirse ANTES de devolver el enlace");

  const trozo = crear.slice(insercion, respuesta);
  assert.match(trozo, /if \(errorFila\)/, "no se comprueba si la inserción falló");
  assert.match(trozo, /await cancelar\(preapprovalId, token\)/, "no se cancela en Mercado Pago");
});

test("la respuesta al navegador es solo el enlace", () => {
  // Cada `responder(...)` de la función: ninguno puede llevar el identificador de la suscripción,
  // el token, ni lo que contestó Mercado Pago.
  const respuestas = crear.match(/responder\(\{[^}]*\}/g) ?? [];
  assert.ok(respuestas.length >= 5);
  for (const r of respuestas) {
    assert.doesNotMatch(r, /preapprovalId|creada\.id|token|MP_ACCESS/,
      `esta respuesta enseña algo que no debería: ${r}`);
  }
});

test("el plan de un cobro sale de nuestra fila, en el orden documentado", () => {
  const limpio = sinComentarios(webhook);

  const fila = limpio.indexOf("loQuePidio(db, sus.id)");
  const viejo = limpio.indexOf("planDe(sus.planId)");
  const referencia = limpio.indexOf("sus.referencia");
  // El último, porque `cuentaDe` se usa dos veces: en el camino de los enlaces viejos y como
  // recurso final. El que importa aquí es el final.
  const correo = limpio.lastIndexOf("cuentaDe(db, sus)");

  assert.ok(fila > 0, "el webhook no busca la fila de la suscripción");
  assert.ok(viejo > fila, "el plan viejo de Mercado Pago no puede mirarse antes que nuestra fila");
  assert.ok(referencia > viejo, "el external_reference va después del plan viejo");
  assert.ok(correo > referencia, "el correo del pagador es el último recurso, no el primero");
});

test("la firma admite los dos modos, y el que firma manda", () => {
  const limpio = sinComentarios(webhook);

  // Cada modo de la aplicación firma con su propia clave. Con una sola, las del otro modo se
  // rechazan todas con «el hash no coincide», que no insinúa que la clave sea la equivocada.
  assert.match(limpio, /Deno\.env\.get\("MP_WEBHOOK_SECRET"\)/);
  assert.match(limpio, /Deno\.env\.get\("MP_WEBHOOK_SECRET_TEST"\)/);

  // Lo que sostiene la seguridad: el modo que firmó decide con qué cuenta se pregunta. Sin esta
  // línea, la clave de pruebas serviría para activar la cuenta de un cliente que no ha pagado.
  assert.match(limpio, /tokens = tokens\.filter\(\(t\) => t\.entorno === firmante\)/);

  const filtro = limpio.indexOf("tokens.filter");
  const pregunta = limpio.indexOf("idDeSuscripcion(tipo, dataId, tokens)");
  assert.ok(filtro > 0 && pregunta > filtro, "el filtro tiene que ir ANTES de preguntar a la API");

  // Y un 401 sigue sin decir qué falló.
  assert.doesNotMatch(limpio, /return new Response\(porque/);
});

test("ni el webhook ni el panel deducen el plan del importe", () => {
  // La trampa: mapear por importe funciona hasta el día que subes precios, haces un descuento o
  // Mercado Pago informa el neto. Entonces deja de reconocer el plan y el cliente paga sin que se
  // le active nada, sin un solo error. El importe solo sirve para comprobar.
  for (const [nombre, fuente] of [["webhook", webhook], ["verificar", verificar]]) {
    const limpio = sinComentarios(fuente);
    assert.doesNotMatch(limpio, /planPorPrecio|porImporte|planDe\(sus\.importe/,
      `${nombre} parece buscar el plan por el importe`);
    // Y el importe se compara contra el precio guardado, no contra el de hoy.
    assert.match(limpio, /sus\.importe/, `${nombre} no comprueba el importe`);
  }

  // En el webhook, contra el precio de la fila. Así subir precios no rompe las renovaciones de
  // quien contrató antes.
  assert.match(webhook, /Math\.abs\(sus\.importe - pedido\.precio\)/);
});

test("activar.ts aplica el plan que le dan, no el que adivina", () => {
  const limpio = sinComentarios(activar);

  // Recibe el plan resuelto. La decisión de qué plan es vive en quien llama, que es quien tiene la
  // fila; aquí solo se escribe.
  assert.match(limpio, /plan: Plan,/);
  assert.doesNotMatch(limpio, /planDe\(/, "activar.ts no debería traducir identificadores");
  assert.match(limpio, /plan: plan\.clave/);
  assert.match(limpio, /limite_leads: plan\.limite_leads/);

  // Y `loQuePidio` saca la cuenta y el plan de la MISMA fila: así «de quién es» y «qué compró» no
  // pueden contradecirse.
  const pedido = limpio.match(/select\("tenant_id, plan, precio, entorno, meses"\)/);
  assert.ok(pedido, "loQuePidio debería leer la cuenta y el plan de la misma fila");
});

test("la tabla de suscripciones no la alcanza la clave pública", () => {
  // Ahí dentro está el rastro de lo que paga cada cliente, y la clave anónima es pública por
  // diseño. El panel no la lee nunca: el estado del plan se ve en lr_agente_tenants.
  assert.match(sql, /alter table public\.lr_agente_suscripciones enable row level security/);
  assert.match(sql, /revoke all on table public\.lr_agente_suscripciones from anon, authenticated/);
  assert.match(sql, /grant all privileges on table public\.lr_agente_suscripciones to service_role/);

  // Y el panel, de hecho, no la nombra.
  assert.doesNotMatch(app, /lr_agente_suscripciones/);
});

test("las columnas del cobro no se escriben desde un navegador", () => {
  // RLS filtra filas, no columnas. El día que alguien añada una política de UPDATE para que el
  // cliente se cambie el nombre del negocio, con ella llegaría gratis la posibilidad de escribirse
  // `plan_activo = true`. Esto es lo que lo impide, y la guarda del SQL comprueba lo mismo al
  // aplicarse.
  for (const columna of [
    "plan", "plan_activo", "limite_leads", "limite_tokens",
    "vigente_hasta", "mp_preapproval_id", "mp_prueba",
  ]) {
    assert.ok(sql.includes(`new.${columna}`),
      `el disparador del cobro no vigila ${columna}`);
  }
  assert.match(sql, /current_user in \('anon', 'authenticated'\)/);
  assert.match(sql, /before update on public\.lr_agente_tenants/);
});

test("el modo prueba no lo elige el cliente", () => {
  // Si una cuenta de cliente pudiera marcarse de prueba, tendría el producto gratis: los cobros
  // irían al Mercado Pago de prueba y el plan se activaría igual.
  assert.match(sql, /add column if not exists mp_prueba boolean not null default false/);
  assert.doesNotMatch(sinComentarios(crear), /mp_prueba: *(true|cuerpo)/);
  assert.match(crear, /cuenta\.mp_prueba\s*\n?\s*\?\s*Deno\.env\.get\("MP_ACCESS_TOKEN_TEST"\)/);

  // Y el panel no sabe ni que existe.
  assert.doesNotMatch(app, /mp_prueba/);
});

test("en prueba paga un usuario de prueba, y eso no cambia de quién es el pago", () => {
  const limpio = sinComentarios(crear);

  // Mercado Pago exige que pagador y cobrador sean del mismo mundo: un correo real contra la
  // aplicación de prueba se rechaza con un 400 que no dice dónde mirar.
  assert.match(limpio, /let correoPagador = user\.email/);
  assert.match(limpio, /payer_email: correoPagador/);

  // Y el correo de prueba solo entra si la cuenta está marcada: en producción paga quien paga.
  const marca = limpio.indexOf("if (cuenta.mp_prueba)");
  const secreto = limpio.indexOf('Deno.env.get("MP_PAYER_EMAIL_TEST")');
  assert.ok(marca > 0, "el correo de prueba tiene que ir dentro del if de mp_prueba");
  assert.ok(secreto > marca, "el correo de prueba no puede leerse fuera del modo prueba");

  // Lo que no cambia: de quién es el dinero lo dice el tenant, no el correo. Si el correo mandara,
  // cambiarlo en prueba desviaría el pago.
  assert.match(limpio, /external_reference: tenantId/);
});

test("verificar no pregunta por las canceladas ni se rinde con la primera que falle", () => {
  const limpio = sinComentarios(verificar);

  // Pulsar «Activar» varias veces deja canceladas detrás. Preguntar por ellas gasta consultas de
  // las pocas seguidas que Mercado Pago deja, y acaba en 429: el botón se vuelve más propenso a
  // fallar cuanto más lo ha intentado el cliente.
  assert.match(limpio, /if \(String\(fila\.estado\) === "cancelled"\) continue/);
  assert.match(limpio, /\.select\("mp_preapproval_id, plan, precio, entorno, estado, meses"\)/);

  // Y que una falle no puede tapar a las demás, ni convertirse en «no vemos tu pago», que es
  // mentira y manda al cliente a escribirnos.
  assert.match(limpio, /falloPreguntar = e/);
  assert.match(limpio, /if \(falloPreguntar\) throw falloPreguntar/);
  const guardado = limpio.indexOf("if (falloPreguntar) throw falloPreguntar");
  const sinPago = limpio.indexOf('estado: "sin_pago"');
  assert.ok(guardado > 0 && sinPago > guardado, "primero se descarta el fallo, luego el sin_pago");
});

test("una cuenta que ya paga no puede abrir una segunda suscripción", () => {
  // Dos suscripciones autorizadas son dos cargos al mes. Un cambio de plan pasa por nosotros, que
  // tenemos que dar de baja la anterior en Mercado Pago.
  assert.match(crear, /if \(cuenta\.plan_activo && cuenta\.mp_preapproval_id\)/);

  // Y las que dejó a medias se cancelan antes de crear otra, porque si autoriza dos le cobran dos.
  const cancelar = crear.indexOf("await cancelarPendientes(");
  const crearla = crear.indexOf("fetch(`${MP_API}/preapproval`");
  assert.ok(cancelar > 0 && crearla > cancelar,
    "las pendientes se cancelan ANTES de crear la nueva");
  assert.match(crear, /\.eq\("estado", "pending"\)/,
    "solo se cancelan las pendientes: una autorizada es alguien que paga");
});

test("quien no tiene cuenta la consigue al ir a pagar", () => {
  const limpio = sinComentarios(crear);

  // Antes esto contestaba «tu cuenta todavía no está activada» y ahí se acababa el autoservicio.
  assert.doesNotMatch(limpio, /todavía no está activada/);
  assert.match(limpio, /db\.rpc\("lr_agente_crear_mi_cuenta"/);
  assert.match(limpio, /p_user: user\.id/);
  assert.match(limpio, /p_correo: user\.email/);

  // Y la Edge Function no crea cuentas por su cuenta: si insertara el tenant desde aquí, dos
  // pulsaciones a la vez crearían dos.
  assert.doesNotMatch(limpio, /from\("lr_agente_tenants"\)\s*\n?\s*\.insert/);
  assert.doesNotMatch(limpio, /from\("lr_agente_miembros"\)\s*\n?\s*\.insert/);

  // Un alta que falla no puede seguir adelante y acabar cobrando sin cuenta donde aplicar el plan.
  assert.match(limpio, /if \(errorAlta\) throw errorAlta/);
});

test("el alta automática no la puede llamar un navegador", () => {
  // Con permiso para `authenticated`, cualquiera con sesión se fabricaría cuentas a voluntad.
  assert.match(alta, /revoke all on function public\.lr_agente_crear_mi_cuenta\(uuid, text\) from public, anon, authenticated/);
  assert.match(alta, /grant execute on function public\.lr_agente_crear_mi_cuenta\(uuid, text\) to service_role/);
  assert.match(alta, /security definer/);

  // El candado. Sin él la función compila igual y falla solo cuando dos pulsaciones coinciden.
  assert.match(alta, /pg_advisory_xact_lock\(hashtext\(p_user::text\)\)/);
  // Y la relectura después del candado, que es lo que lo hace servir de algo.
  const candado = alta.indexOf("pg_advisory_xact_lock");
  const relectura = alta.indexOf("from public.lr_agente_miembros m");
  assert.ok(relectura > candado, "hay que volver a mirar si ya tiene cuenta DESPUÉS del candado");

  // El panel no la nombra: no es suya.
  assert.doesNotMatch(app, /lr_agente_crear_mi_cuenta/);
});

test("la clave que se inventa el alta cumple lo que exige la tabla", () => {
  // El CHECK de `clave` es ^[a-z0-9-]{2,40}$. Pasarse de largo o colar un carácter raro rompería
  // el alta justo al final, con el cliente ya decidido a pagar.
  assert.match(alta, /regexp_replace\(v_base, '\[\^a-z0-9-\]\+', '-', 'g'\)/);
  assert.match(alta, /left\(v_base, 36\)/);
  assert.match(alta, /if length\(v_base\) < 2 then/);

  // Y la clave viaja como `app_id` al sembrar la configuración, con `on conflict do nothing`: si
  // chocara con uno que ya existe, la cuenta se quedaría sin configuración y sin un solo error.
  assert.match(alta, /from public\.lr_suite_agenda_config c where c\.app_id = v_candidata/);

  // El rol tiene que ser uno de los que admite el CHECK de la tabla.
  assert.match(alta, /values \(p_user, v_tenant, 'admin'\)/);
  assert.doesNotMatch(sinComentarios(alta), /'owner'/);
});

test("el diálogo de confirmar el correo ya no existe en ninguna parte", () => {
  // Era la única defensa cuando el cobro se emparejaba por el correo del pagador. Ahora la
  // suscripción lleva la cuenta dentro, y dejar el diálogo sería pedirle al cliente que confirme
  // algo que ya no decide nada.
  for (const [nombre, fuente] of [["index.html", html], ["app.js", app], ["estilos.css", css]]) {
    for (const resto of ["dialogoPago", "dialogoCorreo", "copiarCorreo", "irAPagar\"", "correo-pago"]) {
      assert.doesNotMatch(fuente, new RegExp(resto),
        `queda ${resto} en ${nombre}: o se usa o se borra`);
    }
  }

  // Y no quedan enlaces de pago pegados a mano. Se comprueba sobre los planes ya evaluados, no
  // sobre el texto del archivo: ahí los comentarios cuentan la historia y la nombran.
  for (const p of planesDelEscaparate()) {
    assert.equal(p.enlace, undefined, `el plan ${p.clave} todavía lleva un enlace de pago`);
  }
  assert.doesNotMatch(sinComentarios(config), /mpago\.la/);
  assert.doesNotMatch(sinComentarios(app), /p\.enlace/);
});

test("ir a pagar navega en la misma pestaña", () => {
  // `window.open` después de un `await` ya no cuenta como gesto del usuario y el bloqueador de
  // ventanas se lo come sin decir nada: el botón parecería roto y el cliente no pagaría.
  assert.match(app, /window\.location\.assign\(respuesta\.init_point\)/);
  const limpio = sinComentarios(app);
  const trozo = limpio.slice(limpio.indexOf("async function irAPagar"), limpio.indexOf('$("botonVerificar")'));
  assert.ok(trozo.length > 200, "no se encontró el cuerpo de irAPagar");
  assert.doesNotMatch(trozo, /window\.open/);
});
