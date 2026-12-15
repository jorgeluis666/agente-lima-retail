// webhook-mercadopago — lo que activa un plan cuando alguien paga.
//
// ── La idea, en una frase ───────────────────────────────────────────────────
// No se cree nada de lo que llega. La notificación de Mercado Pago solo aporta un identificador;
// el estado, el plan y el correo salen de preguntárselo a Mercado Pago con nuestro token.
//
// Eso es lo que sostiene esto, más que la firma. Una notificación falsificada, aunque pasara la
// firma, solo conseguiría que consultemos un identificador: si no existe o no está autorizado, no
// pasa nada. Por eso aquí no hay ni una línea que escriba en la base a partir del cuerpo recibido.
//
// ── De dónde sale el plan ───────────────────────────────────────────────────
// De la fila que `crear-suscripcion` escribió antes de mandar al cliente a pagar. Las suscripciones
// creadas por la API no traen `preapproval_plan_id` —no cuelgan de un plan de Mercado Pago—, así
// que lo que dice qué compró cada quien es nuestro, no suyo. El orden de emparejamiento está escrito
// en `emparejar()` y es la parte de este archivo que hay que entender antes de tocarlo.
//
// ── Qué contesta y por qué ──────────────────────────────────────────────────
// Mercado Pago espera 200 o 201 en menos de 22 segundos, y si no lo recibe reintenta cada 15
// minutos durante días. Eso convierte la elección del código en una decisión de negocio:
//
//   · 200 — lo hemos entendido y lo hemos resuelto o anotado. No reintentes.
//   · 401 — la firma no cuadra. Era basura y no queremos que vuelva.
//   · 500 — algo nuestro está roto (falta un secreto, la base no responde). Reintenta, por favor:
//           cuando lo arreglemos, el reintento recupera el pago solo.
//
// La peor opción sería contestar 200 cuando algo nuestro falla: el pago se perdería para siempre y
// nadie se enteraría. Por eso un pago que no encuentra cuenta se anota y devuelve 200 —ningún
// reintento lo va a arreglar—, pero un fallo nuestro devuelve 500.

import {createClient} from "@supabase/supabase-js";
import {firmaValida} from "./firma.js";
import {
  anotarEstado,
  anotarHuerfano,
  aplicarSuscripcion,
  leerSuscripcion,
  loQuePidio,
  type Plan,
  type Suscripcion,
} from "../_compartido/activar.ts";
import {activaSegunEstado, planDe, planPorClave} from "../_compartido/planes.js";

const MP_API = "https://api.mercadopago.com";

const registrar = (...partes: unknown[]) => console.log("[webhook-mp]", ...partes);

/**
 * Los Mercado Pago con los que hablamos.
 *
 * Son dos cuentas distintas —la real y la de prueba— y una notificación no dice de cuál viene. Se
 * prueba con cada token hasta que una reconozca el identificador: los de una cuenta no existen en
 * la otra, así que no hay ambigüedad posible. El de producción va primero, porque es el que recibe
 * notificaciones todos los días.
 */
type Acceso = {entorno: string; token: string};

function accesos(): Acceso[] {
  const lista: Acceso[] = [];
  const produccion = Deno.env.get("MP_ACCESS_TOKEN");
  const prueba = Deno.env.get("MP_ACCESS_TOKEN_TEST");
  if (produccion) lista.push({entorno: "produccion", token: produccion});
  if (prueba) lista.push({entorno: "prueba", token: prueba});
  return lista;
}

/**
 * Las claves con las que Mercado Pago firma.
 *
 * También son dos, y esto no está en la documentación: cada modo de la aplicación —producción y
 * pruebas— tiene su propia clave en el panel de Webhooks, y cada notificación va firmada con la
 * del modo del que sale. Con una sola configurada, las del otro modo se rechazan todas con «el
 * hash no coincide», que es un mensaje que no insinúa en ningún momento que el problema sea tener
 * la clave equivocada. Así se perdió el primer cobro de prueba.
 */
type Firmante = {entorno: string; secreto: string};

function secretosDeFirma(): Firmante[] {
  const lista: Firmante[] = [];
  const produccion = Deno.env.get("MP_WEBHOOK_SECRET");
  const prueba = Deno.env.get("MP_WEBHOOK_SECRET_TEST");
  if (produccion) lista.push({entorno: "produccion", secreto: produccion});
  if (prueba) lista.push({entorno: "prueba", secreto: prueba});
  return lista;
}

Deno.serve(async (peticion) => {
  if (peticion.method !== "POST") {
    return new Response("solo POST", {status: 405});
  }

  const secretos = secretosDeFirma();
  let tokens = accesos();
  if (!tokens.length) {
    // 500 a propósito: sin token no se puede preguntar nada, y el reintento de Mercado Pago es
    // justo lo que recupera los pagos que entren mientras falte.
    registrar("ERROR: falta MP_ACCESS_TOKEN en los secretos de la función");
    return new Response("sin configurar", {status: 500});
  }

  const url = new URL(peticion.url);
  let cuerpo: Record<string, unknown> = {};
  try {
    cuerpo = await peticion.json();
  } catch {
    cuerpo = {};
  }

  // El id va en el query (`data.id`) y en el cuerpo (`data.id`). El SDK oficial lee el del query;
  // el del cuerpo queda de reserva porque es lo que mandan las pruebas del panel de Mercado Pago.
  const datos = (cuerpo.data ?? {}) as Record<string, unknown>;
  const dataId = url.searchParams.get("data.id") ?? (datos.id != null ? String(datos.id) : "");
  const tipo = String(cuerpo.type ?? url.searchParams.get("topic") ?? "");

  // ── La firma, cuando la hay ───────────────────────────────────────────────
  //
  // Se prueba contra la clave de cada modo y vale la primera que cuadre. Dos claves no debilitan
  // nada: las dos son de Mercado Pago, y una notificación auténtica solo cuadra con la del modo
  // que la emitió.
  //
  // Lo que sí importa es lo de después: el modo que firmó decide con qué cuenta se pregunta. Sin
  // esa atadura, quien tuviera la clave de pruebas —que se reparte con más alegría, y de hecho
  // aparece en cualquier panel de pruebas— podría mandar el identificador de una suscripción real
  // y hacernos activar la cuenta de un cliente que no ha pagado.
  //
  // Sin ninguna clave configurada esto trabaja sin firma, y se puede: de la notificación solo se
  // toma un identificador, y quien la manda NO elige a quién se le activa el plan —eso lo dice la
  // fila que escribimos al crear la suscripción—. Un impostor tendría que acertar 32 hexadecimales
  // para conseguir que reactivemos a quien ya pagó. Lo que sí lograría es hacernos consultar la
  // API a voluntad, que es abuso de recursos, no de dinero.
  if (secretos.length) {
    let firmante: string | null = null;
    let porque = "ninguna clave cuadra";
    for (const candidato of secretos) {
      const firma = await firmaValida({
        cabeceraFirma: peticion.headers.get("x-signature"),
        requestId: peticion.headers.get("x-request-id") ?? "",
        dataId,
        secreto: candidato.secreto,
      });
      if (firma.ok) {
        firmante = candidato.entorno;
        break;
      }
      porque = firma.porque ?? porque;
    }
    if (!firmante) {
      // El motivo se registra pero no se contesta: decirle a quien prueba firmas si falló el
      // formato, el hash o la fecha es ayudarle a acertar en el siguiente intento.
      registrar("firma rechazada:", porque, "| tipo:", tipo, "| id:", dataId);
      return new Response("no", {status: 401});
    }
    tokens = tokens.filter((t) => t.entorno === firmante);
    if (!tokens.length) {
      // Firma buena de un modo del que no tenemos token. 500 para que Mercado Pago lo reintente
      // cuando esté puesto, en vez de dar el pago por perdido.
      registrar("ERROR: firmó el modo", firmante, "y no hay token de ese modo");
      return new Response("sin configurar", {status: 500});
    }
  } else {
    registrar("AVISO: sin MP_WEBHOOK_SECRET, no se comprueba la firma. Ponlo en cuanto lo tengas.");
  }

  if (!dataId) {
    registrar("notificación sin data.id, tipo:", tipo);
    return new Response("ok", {status: 200});
  }

  const db = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    {auth: {persistSession: false}},
  );

  try {
    const preapprovalId = await idDeSuscripcion(tipo, dataId, tokens);
    if (!preapprovalId) {
      // Pagos sueltos y avisos de otros tipos: no son nuestro negocio y no se tocan.
      registrar("tipo que no activa planes, se ignora:", tipo);
      return new Response("ok", {status: 200});
    }

    const sus = await pedirSuscripcion(preapprovalId, tokens);
    if (!sus) {
      // Mercado Pago no conoce ese identificador. Sin firma esto es justo lo que llega cuando
      // alguien prueba a inventarse notificaciones, y la respuesta tiene que ser la misma que para
      // una buena: un 200 corto. Un 500 haría dos cosas malas a la vez —que Mercado Pago
      // reintentara basura durante días, y que quien prueba sepa que ese identificador no existe,
      // convirtiendo esto en un oráculo para buscar los que sí—.
      registrar("identificador que Mercado Pago no reconoce, se ignora");
      return new Response("ok", {status: 200});
    }
    await emparejar(db, sus);
    return new Response("ok", {status: 200});
  } catch (e) {
    // Cualquier fallo nuestro: 500 para que Mercado Pago vuelva. Un 200 aquí perdería el pago.
    registrar("ERROR al procesar", dataId, "|", e instanceof Error ? e.message : e);
    return new Response("error", {status: 500});
  }
});

/**
 * Una consulta de lectura a Mercado Pago, probando con cada cuenta.
 *
 * `null` es «ninguna de las dos lo conoce», que no es un fallo nuestro. Un error distinto de
 * 404/400 sí lo es y se lanza, para que acabe en 500 y Mercado Pago reintente: un token caducado no
 * puede quedarse tragando pagos en silencio.
 */
async function pedir(ruta: string, tokens: Acceso[]): Promise<Record<string, unknown> | null> {
  let fallo: Error | null = null;
  for (const acceso of tokens) {
    const r = await fetch(`${MP_API}${ruta}`, {
      headers: {Authorization: `Bearer ${acceso.token}`},
    });
    if (r.status === 404 || r.status === 400) continue;
    if (!r.ok) {
      fallo = new Error(`${ruta} devolvió ${r.status} con el token de ${acceso.entorno}`);
      continue;
    }
    return await r.json();
  }
  if (fallo) throw fallo;
  return null;
}

/** De lo que llega a un id de suscripción, o null si esta notificación no va de suscripciones. */
async function idDeSuscripcion(tipo: string, dataId: string, tokens: Acceso[]): Promise<string | null> {
  if (tipo === "subscription_preapproval") return dataId;

  // Las renovaciones llegan como un pago autorizado, que no trae el plan: hay que preguntar de qué
  // suscripción era y volver a mirar la suscripción, que es la fuente del estado.
  if (tipo === "subscription_authorized_payment") {
    const pago = await pedir(`/authorized_payments/${encodeURIComponent(dataId)}`, tokens);
    if (!pago) return null;
    return pago.preapproval_id ? String(pago.preapproval_id) : null;
  }

  return null;
}

async function pedirSuscripcion(id: string, tokens: Acceso[]): Promise<Suscripcion | null> {
  const datos = await pedir(`/preapproval/${encodeURIComponent(id)}`, tokens);
  if (!datos) return null;
  return leerSuscripcion(datos, id);
}

/**
 * Decidir de quién es el dinero y qué compró, en este orden:
 *
 *   1. Nuestra fila, por el identificador de la suscripción. Es el camino normal y el único que
 *      sabe el plan, porque lo escribimos nosotros al crearla.
 *   2. El `preapproval_plan_id`, para las suscripciones de los tres enlaces `mpago.la` viejos.
 *   3. El `external_reference`, que lleva el `tenant_id`. Dice de quién es el dinero pero no qué
 *      plan compró, así que no activa: se anota con la cuenta señalada para que una persona lo
 *      resuelva en un minuto.
 *   4. El correo del pagador, que es lo único que queda.
 *
 * Lo que NO hay es un quinto paso que deduzca el plan del importe. Subir precios o hacer un
 * descuento dejaría de reconocerlo sin un solo error, y entonces el cliente paga y no se le activa
 * nada. Antes huérfano que adivinado.
 */
// deno-lint-ignore no-explicit-any
async function emparejar(db: any, sus: Suscripcion) {
  // ── 1 ──
  const pedido = await loQuePidio(db, sus.id);
  if (pedido) {
    // La fila guarda en qué quedó, que es lo que se mira al depurar «pagó y no se activó».
    await anotarEstado(db, sus.id, sus.estado);

    const plan = planPorClave(pedido.plan);
    if (!plan) {
      await anotarHuerfano(
        db,
        sus,
        `el plan «${pedido.plan}» de la cuenta ${pedido.tenantId} ya no está en planes.js`,
      );
      registrar("plan que estaba en la fila y ya no existe:", pedido.plan);
      return;
    }

    // El importe que Mercado Pago dice cobrar contra el que le dijimos que cobrara. No es para
    // deducir el plan —eso nunca— sino para no activar un plan de 499 con un cobro de 1. Se compara
    // contra el precio GUARDADO, no contra el de hoy: así subir precios no rompe las renovaciones
    // de quien contrató antes.
    if (activaSegunEstado(sus.estado) && sus.importe > 0 && Math.abs(sus.importe - pedido.precio) > 0.01) {
      await anotarHuerfano(
        db,
        sus,
        `el importe (${sus.importe}) no es el del plan ${plan.clave} (${pedido.precio}) ` +
          `de la cuenta ${pedido.tenantId}`,
      );
      registrar("importe que no cuadra:", sus.importe, "esperado", pedido.precio);
      return;
    }

    await escribir(db, pedido.tenantId, sus, plan, pedido.meses);
    return;
  }

  // ── 2 ──
  const planViejo = planDe(sus.planId) as Plan | null;
  if (planViejo) {
    const tenantId = await cuentaDe(db, sus);
    if (!tenantId) {
      await anotarHuerfano(db, sus, "pago por un enlace viejo y no hay cuenta con ese correo");
      registrar("enlace viejo sin cuenta | estado:", sus.estado);
      return;
    }
    registrar("suscripción de los enlaces viejos:", planViejo.clave);
    await escribir(db, tenantId, sus, planViejo);
    return;
  }

  // ── 3 ──
  if (sus.referencia) {
    const {data} = await db
      .from("lr_agente_tenants").select("id, clave").eq("id", sus.referencia).maybeSingle();
    if (data) {
      await anotarHuerfano(
        db,
        sus,
        `es de la cuenta ${data.clave} (${data.id}) por external_reference, pero no hay fila en ` +
          `lr_agente_suscripciones y no sabemos qué plan pidió`,
      );
      registrar("pago con referencia pero sin fila | cuenta:", data.clave);
      return;
    }
  }

  // ── 4 ──
  const tenantId = await cuentaDe(db, sus);
  if (!tenantId) {
    // Pagó alguien que no tiene cuenta con ese correo. Se anota para que una persona lo resuelva;
    // devolver 200 sin dejar rastro sería perder el pago en silencio.
    await anotarHuerfano(db, sus, "no hay cuenta con ese correo");
    registrar("pago sin cuenta, anotado | estado:", sus.estado);
    return;
  }
  await anotarHuerfano(
    db,
    sus,
    `la cuenta ${tenantId} pagó algo que no sabemos identificar: ni fila nuestra, ni plan conocido`,
  );
  registrar("suscripción sin plan identificable | cuenta:", tenantId);
}

/** La cuenta de una suscripción que no es nuestra: por el emparejamiento previo o por el correo. */
// deno-lint-ignore no-explicit-any
async function cuentaDe(db: any, sus: Suscripcion): Promise<string | null> {
  const porSuscripcion = await db
    .from("lr_agente_tenants")
    .select("id")
    .eq("mp_preapproval_id", sus.id)
    .maybeSingle();
  if (porSuscripcion.error) throw porSuscripcion.error;
  if (porSuscripcion.data) return porSuscripcion.data.id as string;

  if (!sus.correo) return null;
  const porCorreo = await db.rpc("lr_agente_tenant_por_correo", {p_correo: sus.correo});
  if (porCorreo.error) throw porCorreo.error;
  return (porCorreo.data as string | null) ?? null;
}

// deno-lint-ignore no-explicit-any
async function escribir(db: any, tenantId: string, sus: Suscripcion, plan: Plan, meses = 1) {
  const r = await aplicarSuscripcion(db, tenantId, sus, plan, meses);
  if (r.hecho === "ya_es_de_otra_cuenta") {
    await anotarHuerfano(db, sus, "esa suscripción ya está asignada a otra cuenta");
    registrar("suscripción de otra cuenta, anotada");
    return;
  }
  registrar(r.hecho, "| cuenta:", tenantId);
}
