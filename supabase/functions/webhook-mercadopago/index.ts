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
import {firmaValida, planDe, activaSegunEstado} from "./firma.js";

const MP_API = "https://api.mercadopago.com";

// Treinta días desde el cobro. Es lo acordado y es lo que la app mira para decidir si el plan está
// al día; si Mercado Pago cobra un día tarde, el siguiente aviso lo vuelve a mover hacia adelante.
const DIAS_DE_VIGENCIA = 30;

const registrar = (...partes: unknown[]) => console.log("[webhook-mp]", ...partes);

Deno.serve(async (peticion) => {
  if (peticion.method !== "POST") {
    return new Response("solo POST", {status: 405});
  }

  const secretoFirma = Deno.env.get("MP_WEBHOOK_SECRET");
  const tokenMp = Deno.env.get("MP_ACCESS_TOKEN");
  if (!secretoFirma || !tokenMp) {
    // 500 a propósito: sin esto no se puede trabajar, y el reintento de Mercado Pago es justo lo
    // que recupera los pagos que entren mientras falte el secreto.
    registrar("ERROR: falta MP_WEBHOOK_SECRET o MP_ACCESS_TOKEN en los secretos de la función");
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

  const firma = await firmaValida({
    cabeceraFirma: peticion.headers.get("x-signature"),
    requestId: peticion.headers.get("x-request-id") ?? "",
    dataId,
    secreto: secretoFirma,
  });
  if (!firma.ok) {
    // El motivo se registra pero no se contesta: decirle a quien prueba firmas si falló el formato,
    // el hash o la fecha es ayudarle a acertar en el siguiente intento.
    registrar("firma rechazada:", firma.porque, "| tipo:", tipo, "| id:", dataId);
    return new Response("no", {status: 401});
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
    if (!r.ok) throw new Error(`authorized_payments ${dataId} devolvió ${r.status}`);
    const pago = await r.json();
    return pago.preapproval_id ? String(pago.preapproval_id) : null;
  }

  return null;
}

type Suscripcion = {
  id: string;
  estado: string;
  planId: string;
  correo: string;
};

async function pedirSuscripcion(id: string, token: string): Promise<Suscripcion> {
  const r = await fetch(`${MP_API}/preapproval/${encodeURIComponent(id)}`, {
    headers: {Authorization: `Bearer ${token}`},
  });
  if (!r.ok) throw new Error(`preapproval ${id} devolvió ${r.status}`);
  const s = await r.json();
  return {
    id: String(s.id ?? id),
    estado: String(s.status ?? ""),
    planId: String(s.preapproval_plan_id ?? ""),
    correo: String(s.payer_email ?? ""),
  };
}

async function aplicar(db: ReturnType<typeof createClient>, sus: Suscripcion) {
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

  const plan = planDe(sus.planId);
  const activa = activaSegunEstado(sus.estado);

  if (!tenantId) {
    // Pagó alguien que no tiene cuenta con ese correo. Se anota para que una persona lo resuelva;
    // devolver 200 sin dejar rastro sería perder el pago en silencio.
    await anotarHuerfano(db, sus, "no hay cuenta con ese correo");
    registrar("pago sin cuenta, anotado:", sus.id, "| estado:", sus.estado);
    return;
  }

  if (activa && !plan) {
    // Una suscripción autorizada de un plan que no conocemos: alguien creó un plan en Mercado Pago
    // y no lo añadió a firma.js. Cobrado y sin activar, así que también se anota.
    await anotarHuerfano(db, sus, "preapproval_plan_id desconocido: añádelo a firma.js");
    registrar("plan desconocido:", sus.planId, "| suscripción:", sus.id);
    return;
  }

  if (activa) {
    const hasta = new Date(Date.now() + DIAS_DE_VIGENCIA * 24 * 60 * 60 * 1000).toISOString();
    const {error} = await db
      .from("lr_agente_tenants")
      .update({
        plan: plan!.clave,
        plan_activo: true,
        limite_leads: plan!.limite_leads,
        limite_tokens: plan!.limite_tokens,
        vigente_hasta: hasta,
        mp_preapproval_id: sus.id,
      })
      .eq("id", tenantId);
    if (error) throw error;
    registrar("plan activado:", plan!.clave, "| cuenta:", tenantId, "| hasta:", hasta);
    return;
  }

  // Baja, pausa o una suscripción que todavía no está autorizada. Se apaga el plan y NO se borran
  // ni el plan ni los topes: dicen qué tenía contratado, y hacen falta para entender su consumo
  // pasado y para volver a activarlo si paga de nuevo. `activo` tampoco se toca: es otra cosa.
  const {error} = await db
    .from("lr_agente_tenants")
    .update({plan_activo: false, mp_preapproval_id: sus.id})
    .eq("id", tenantId);
  if (error) throw error;
  registrar("plan desactivado por estado", sus.estado, "| cuenta:", tenantId);
}

async function anotarHuerfano(
  db: ReturnType<typeof createClient>,
  sus: Suscripcion,
  nota: string,
) {
  // `upsert` sobre la suscripción: Mercado Pago reintenta, y no queremos veinte filas del mismo
  // pago escondiendo los demás.
  const {error} = await db.from("lr_agente_pagos_huerfanos").upsert(
    {
      mp_preapproval_id: sus.id,
      payer_email: sus.correo,
      preapproval_plan_id: sus.planId,
      estado: sus.estado,
      nota,
    },
    {onConflict: "mp_preapproval_id"},
  );
  if (error) throw error;
}
