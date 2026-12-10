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

import {createClient} from "jsr:@supabase/supabase-js@2";
import {firmaValida} from "./firma.js";
import {
  aplicarSuscripcion,
  anotarHuerfano,
  leerSuscripcion,
  type Suscripcion,
} from "../_compartido/activar.ts";

const MP_API = "https://api.mercadopago.com";

const registrar = (...partes: unknown[]) => console.log("[webhook-mp]", ...partes);

Deno.serve(async (peticion) => {
  if (peticion.method !== "POST") {
    return new Response("solo POST", {status: 405});
  }

  const secretoFirma = Deno.env.get("MP_WEBHOOK_SECRET");
  const tokenMp = Deno.env.get("MP_ACCESS_TOKEN");
  if (!tokenMp) {
    // 500 a propósito: sin el token no se puede preguntar nada, y el reintento de Mercado Pago es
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
  // Mercado Pago todavía no ha dado la clave de firma. Mientras no esté, esto trabaja sin ella, y
  // la razón por la que se puede es la misma por la que la firma nunca fue lo que sostenía esto:
  // de la notificación solo se toma un identificador, y quien la manda NO elige a quién se le
  // activa el plan —eso lo decide el `payer_email` que contesta Mercado Pago—. Un impostor tendría
  // que acertar un identificador de 32 hexadecimales, y al acertarlo conseguiría que volvamos a
  // activar a quien ya había pagado. Es decir, nada.
  //
  // Lo que sí consigue sin firma es hacernos consultar la API de Mercado Pago a voluntad. Eso es
  // abuso de recursos, no de dinero, y se nota en la factura de nadie: por eso se acepta el riesgo
  // mientras llega la clave, y no después.
  //
  // El día que el secreto exista, la firma vuelve a ser obligatoria sin tocar una línea.
  if (secretoFirma) {
    const firma = await firmaValida({
      cabeceraFirma: peticion.headers.get("x-signature"),
      requestId: peticion.headers.get("x-request-id") ?? "",
      dataId,
      secreto: secretoFirma,
    });
    if (!firma.ok) {
      // El motivo se registra pero no se contesta: decirle a quien prueba firmas si falló el
      // formato, el hash o la fecha es ayudarle a acertar en el siguiente intento.
      registrar("firma rechazada:", firma.porque, "| tipo:", tipo, "| id:", dataId);
      return new Response("no", {status: 401});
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
    const preapprovalId = await idDeSuscripcion(tipo, dataId, tokenMp);
    if (!preapprovalId) {
      // Pagos sueltos y avisos de otros tipos: no son nuestro negocio y no se tocan.
      registrar("tipo que no activa planes, se ignora:", tipo);
      return new Response("ok", {status: 200});
    }

    const sus = await pedirSuscripcion(preapprovalId, tokenMp);
    if (!sus) {
      // Mercado Pago no conoce ese identificador. Sin firma esto es justo lo que llega cuando
      // alguien prueba a inventarse notificaciones, y la respuesta tiene que ser la misma que para
      // una buena: un 200 corto. Un 500 haría dos cosas malas a la vez —que Mercado Pago
      // reintentara basura durante días, y que quien prueba sepa que ese identificador no existe,
      // convirtiendo esto en un oráculo para buscar los que sí—.
      registrar("identificador que Mercado Pago no reconoce, se ignora");
      return new Response("ok", {status: 200});
    }
    await aplicar(db, sus);
    return new Response("ok", {status: 200});
  } catch (e) {
    // Cualquier fallo nuestro: 500 para que Mercado Pago vuelva. Un 200 aquí perdería el pago.
    registrar("ERROR al procesar", dataId, "|", e instanceof Error ? e.message : e);
    return new Response("error", {status: 500});
  }
});

/** De lo que llega a un id de suscripción, o null si esta notificación no va de suscripciones. */
async function idDeSuscripcion(tipo: string, dataId: string, token: string): Promise<string | null> {
  if (tipo === "subscription_preapproval") return dataId;

  // Las renovaciones llegan como un pago autorizado, que no trae el plan: hay que preguntar de qué
  // suscripción era y volver a mirar la suscripción, que es la fuente del estado.
  if (tipo === "subscription_authorized_payment") {
    const r = await fetch(`${MP_API}/authorized_payments/${encodeURIComponent(dataId)}`, {
      headers: {Authorization: `Bearer ${token}`},
    });
    // Igual que arriba: «no existe» no es un fallo nuestro y no debe reintentarse.
    if (r.status === 404 || r.status === 400) return null;
    if (!r.ok) throw new Error(`authorized_payments devolvió ${r.status}`);
    const pago = await r.json();
    return pago.preapproval_id ? String(pago.preapproval_id) : null;
  }

  return null;
}

type _Sus = Suscripcion;

async function pedirSuscripcion(id: string, token: string): Promise<Suscripcion | null> {
  const r = await fetch(`${MP_API}/preapproval/${encodeURIComponent(id)}`, {
    headers: {Authorization: `Bearer ${token}`},
  });
  // null es «Mercado Pago no lo conoce», que no es un fallo nuestro. Una excepción es «algo va mal
  // de nuestro lado o del suyo», y esa sí tiene que acabar en 500 para que reintenten.
  if (r.status === 404 || r.status === 400) return null;
  if (!r.ok) throw new Error(`preapproval devolvió ${r.status}`);
  return leerSuscripcion(await r.json(), id);
}

// deno-lint-ignore no-explicit-any
async function aplicar(db: any, sus: _Sus) {
  // Primero por la suscripción: en renovaciones y bajas es lo único fiable, porque el correo del
  // pagador puede no ser el de la cuenta y porque la cuenta ya quedó emparejada en el alta.
  let tenantId: string | null = null;

  const porSuscripcion = await db
    .from("lr_agente_tenants")
    .select("id")
    .eq("mp_preapproval_id", sus.id)
    .maybeSingle();
  if (porSuscripcion.error) throw porSuscripcion.error;
  if (porSuscripcion.data) tenantId = porSuscripcion.data.id as string;

  // Y si no la conocemos todavía, es un alta: por el correo del pagador, que es lo único que hay.
  if (!tenantId && sus.correo) {
    const porCorreo = await db.rpc("lr_agente_tenant_por_correo", {p_correo: sus.correo});
    if (porCorreo.error) throw porCorreo.error;
    tenantId = (porCorreo.data as string | null) ?? null;
  }

  if (!tenantId) {
    // Pagó alguien que no tiene cuenta con ese correo. Se anota para que una persona lo resuelva;
    // devolver 200 sin dejar rastro sería perder el pago en silencio.
    await anotarHuerfano(db, sus, "no hay cuenta con ese correo");
    registrar("pago sin cuenta, anotado | estado:", sus.estado);
    return;
  }

  const r = await aplicarSuscripcion(db, tenantId, sus);
  if (r.hecho === "plan_desconocido") {
    // Alguien creó un plan en Mercado Pago y no lo añadió a _compartido/planes.js. Cobrado y sin
    // activar, así que también se anota.
    await anotarHuerfano(db, sus, "preapproval_plan_id desconocido: añádelo a _compartido/planes.js");
    registrar("plan desconocido:", sus.planId);
    return;
  }
  if (r.hecho === "ya_es_de_otra_cuenta") {
    await anotarHuerfano(db, sus, "esa suscripción ya está asignada a otra cuenta");
    registrar("suscripción de otra cuenta, anotada");
    return;
  }
  registrar(r.hecho, "| cuenta:", tenantId);
}
