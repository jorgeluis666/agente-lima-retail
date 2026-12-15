// crear-suscripcion — el botón «Activar» de la pantalla de planes.
//
// Crea la suscripción en Mercado Pago y devuelve el enlace donde el cliente pone su tarjeta. Antes
// había tres enlaces `mpago.la` hechos a mano, y por eso el cobro tenía que emparejarse por el
// correo del pagador: un enlace corto no puede llevar una referencia. Pagar con el Mercado Pago
// personal habiéndose registrado con el correo del negocio no era el caso raro, era el normal, y
// acababa en dinero cobrado y cuenta sin activar.
//
// ── Lo que no se cree del navegador ─────────────────────────────────────────
//
// Llega la clave del plan y nada más: ni el importe, ni el correo, ni la cuenta. El importe sale de
// `_compartido/planes.js`; el correo y la cuenta, del JWT. Si el importe viniera del navegador,
// cualquiera contrataría «escala» por un sol cambiando un número en las herramientas de desarrollo,
// y el cobro saldría perfecto.
//
// ── Por qué se escribe una fila antes de devolver el enlace ─────────────────
//
// Las suscripciones creadas por la API no cuelgan de un plan de Mercado Pago —asociar un plan exige
// el token de la tarjeta, o sea recoger tarjetas aquí— y por eso no traen `preapproval_plan_id`,
// que es lo que antes decía qué plan era. Lo sustituye la fila de `lr_agente_suscripciones`, que
// escribimos nosotros con el plan y el precio. `external_reference` lleva el `tenant_id` como
// segunda cuerda: si la fila no llegó a escribirse, al menos se sabrá de quién era el dinero.
//
// Si la fila no se puede escribir, la suscripción se CANCELA en Mercado Pago antes de contestar.
// Más vale no vender que vender sin saber a quién.

import { createClient } from "@supabase/supabase-js";
import { anotar } from "../_shared/base.ts";
import { cicloPorClave, importeDelCiclo, planPorClave } from "../_compartido/planes.js";

const MP_API = "https://api.mercadopago.com";
const VUELTA = "https://agente.limaretail.com/";
const registrar = (...partes: unknown[]) => console.log("[crear-suscripcion]", ...partes);

const cors = {
  "Access-Control-Allow-Origin": "https://agente.limaretail.com",
  "Access-Control-Allow-Headers": "authorization, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const responder = (cuerpo: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(cuerpo), {
    status,
    headers: { ...cors, "content-type": "application/json" },
  });

Deno.serve(async (peticion) => {
  if (peticion.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (peticion.method !== "POST") return responder({ error: "solo POST" }, 405);

  const jwt = (peticion.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!jwt) return responder({ error: "Entra de nuevo." }, 401);

  let cuerpo: { plan?: string; ciclo?: string };
  try {
    cuerpo = await peticion.json();
  } catch {
    return responder({ error: "Petición ilegible." }, 400);
  }

  const plan = planPorClave(cuerpo.plan);
  if (!plan) {
    // No se cae a un plan por defecto. El barato le daría menos de lo que quiso pagar y el caro
    // sería regalarlo; las dos cosas sin que nada diera error.
    registrar("plan que no existe:", String(cuerpo.plan));
    return responder({ error: "Ese plan no existe. Recarga la página e inténtalo de nuevo." }, 400);
  }

  // El ciclo, igual que el plan, llega como clave y nada más. Sin ciclo es mensual (así sigue
  // funcionando el navegador viejo); uno que no existe se rechaza en vez de cobrar otra cosa.
  const ciclo = cicloPorClave(cuerpo.ciclo);
  if (!ciclo) {
    registrar("ciclo que no existe:", String(cuerpo.ciclo));
    return responder({ error: "Ese ciclo de pago no existe. Recarga la página e inténtalo de nuevo." }, 400);
  }
  const importe = importeDelCiclo(plan, ciclo);

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const db = createClient(supabaseUrl, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });

  try {
    // ── 1. De quién es esta sesión ──────────────────────────────────────────
    const { data: { user }, error: errorUsuario } = await db.auth.getUser(jwt);
    if (errorUsuario || !user?.email) return responder({ error: "Entra de nuevo." }, 401);

    const { data: miembros, error: errorMiembro } = await db
      .from("lr_agente_miembros").select("tenant_id").eq("user_id", user.id).limit(2);
    if (errorMiembro) throw errorMiembro;

    // ── 1 bis. Y si todavía no tiene cuenta, se le hace aquí ────────────────
    //
    // Registrarse solo crea un usuario: no hay nada que cree la cuenta de cliente. Antes esto
    // contestaba «tu cuenta todavía no está activada» y ahí se acababa el autoservicio — el cliente
    // no podía comprar hasta que alguien de Lima Retail le creara una fila a mano.
    //
    // Se crea aquí y no al registrarse a propósito: así solo nacen cuentas de quien de verdad va a
    // pagar, en vez de llenar la base de registros que no volvieron.
    //
    // Lo hace la base, en `lr_agente_crear_mi_cuenta`, y no tres consultas desde aquí: dos
    // pulsaciones casi a la vez crearían dos cuentas, y el cliente acabaría pagando la que no está
    // mirando. Esa función tiene un candado por usuario que lo impide.
    let tenantId: string;
    if (miembros?.length) {
      tenantId = miembros[0].tenant_id as string;
    } else {
      const { data: nueva, error: errorAlta } = await db.rpc("lr_agente_crear_mi_cuenta", {
        p_user: user.id,
        p_correo: user.email,
      });
      if (errorAlta) throw errorAlta;
      if (!nueva) throw new Error("el alta automática no devolvió cuenta");
      tenantId = String(nueva);
      await anotar("info", "panel", "cuenta creada al ir a pagar", { correo: user.email }, null, tenantId);
      registrar("cuenta creada para", user.email, "|", tenantId);
    }

    const { data: cuenta, error: errorCuenta } = await db
      .from("lr_agente_tenants")
      .select("activo, plan, plan_activo, mp_preapproval_id, mp_prueba")
      .eq("id", tenantId)
      .single();
    if (errorCuenta) throw errorCuenta;

    if (!cuenta.activo) {
      return responder({ error: "Tu cuenta está suspendida. Escríbenos y lo revisamos." }, 403);
    }

    // ── 2. Una suscripción por cuenta ───────────────────────────────────────
    //
    // Si ya tiene una suscripción cobrando, crear otra significa dos cargos al mes. Eso no se hace
    // en silencio ni se arregla luego: un cambio de plan pasa por nosotros, que tenemos que dar de
    // baja la anterior en Mercado Pago. `plan_activo` con `mp_preapproval_id` vacío es una cuenta
    // activada a mano —las primeras lo están— y esa sí puede pasar a pagar.
    if (cuenta.plan_activo && cuenta.mp_preapproval_id) {
      return responder({
        error: "Ya tienes una suscripción activa. Para cambiar de plan escríbenos y la cambiamos " +
          "sin que te cobren dos veces.",
      }, 409);
    }

    // ── 3. Con qué Mercado Pago se habla ────────────────────────────────────
    //
    // `mp_prueba` solo se pone a mano por SQL. Así una cuenta de cliente no puede acabar en el
    // Mercado Pago de prueba ni por error ni a propósito, que sería el producto gratis.
    const entorno = cuenta.mp_prueba ? "prueba" : "produccion";
    const token = cuenta.mp_prueba
      ? Deno.env.get("MP_ACCESS_TOKEN_TEST")
      : Deno.env.get("MP_ACCESS_TOKEN");
    if (!token) {
      registrar("ERROR: falta el token de Mercado Pago para el entorno", entorno);
      return responder({ error: "Ahora mismo no podemos iniciar el pago. Inténtalo en un rato." }, 500);
    }

    // ── 3 bis. Y con qué correo paga ────────────────────────────────────────
    //
    // En producción, el de su cuenta. Da igual con cuál pague después —la suscripción lleva el
    // `tenant_id` dentro—, pero es el que Mercado Pago le propone y el que tiene sentido.
    //
    // En prueba no vale: Mercado Pago exige que el pagador y el cobrador sean los dos del mismo
    // mundo. Con un correo real contra la aplicación de prueba contesta «Both payer and collector
    // must be real or test users» y un 400, que es un mensaje que no dice dónde mirar. Así que en
    // prueba se usa el correo del usuario de prueba, que vive en los secretos junto al token.
    let correoPagador = user.email;
    if (cuenta.mp_prueba) {
      const correoDePrueba = Deno.env.get("MP_PAYER_EMAIL_TEST");
      if (!correoDePrueba) {
        registrar("ERROR: cuenta en modo prueba y no hay MP_PAYER_EMAIL_TEST");
        return responder({
          error: "Esta cuenta está en modo prueba y falta el correo del comprador de prueba. " +
            "Se pone en Supabase, en MP_PAYER_EMAIL_TEST.",
        }, 500);
      }
      correoPagador = correoDePrueba;
      registrar("modo prueba: el pagador es", correoDePrueba);
    }

    // ── 4. Las que dejó a medias ────────────────────────────────────────────
    //
    // Quien pulsa «Activar» tres veces deja tres suscripciones esperando tarjeta. Si luego autoriza
    // dos, le cobran dos. Se cancelan antes de crear la nueva, y si Mercado Pago no coopera se
    // sigue: lo que no puede fallar es lo de abajo.
    await cancelarPendientes(db, tenantId, token, entorno);

    // ── 5. La suscripción ───────────────────────────────────────────────────
    const peticionMp = {
      reason: `Agente Lima Retail — plan ${plan.clave} (${ciclo.clave})`,
      external_reference: tenantId,
      payer_email: correoPagador,
      back_url: VUELTA,
      // Nace `pending`: es lo que hace que Mercado Pago devuelva un `init_point` donde el cliente
      // pone su tarjeta, en vez de pedirnos el token de una tarjeta que no tenemos.
      status: "pending",
      // Que la notificación venga aquí está escrito en la suscripción, no solo configurado en el
      // panel de Mercado Pago. Es lo que hace que el entorno de prueba funcione sin tocar nada del
      // de producción.
      notification_url: `${supabaseUrl}/functions/v1/webhook-mercadopago`,
      auto_recurring: {
        // Cada cuántos meses cobra Mercado Pago, y cuánto: el importe del ciclo completo.
        frequency: ciclo.meses,
        frequency_type: "months",
        transaction_amount: importe,
        currency_id: plan.moneda,
      },
    };

    const r = await fetch(`${MP_API}/preapproval`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(peticionMp),
    });
    const creada = await r.json().catch(() => ({}));

    if (!r.ok || !creada?.id || !creada?.init_point) {
      // El mensaje de Mercado Pago se registra pero no se le devuelve al cliente: suele ser inglés
      // técnico y, cuando no lo es, puede llevar datos de la cuenta.
      registrar("Mercado Pago rechazó la suscripción |", r.status, "|", JSON.stringify(creada));
      return responder({
        error: "Mercado Pago no pudo iniciar el pago ahora. Inténtalo en unos minutos.",
      }, 502);
    }

    const preapprovalId = String(creada.id);

    // ── 6. La fila, antes de devolver el enlace ─────────────────────────────
    const { error: errorFila } = await db.from("lr_agente_suscripciones").insert({
      mp_preapproval_id: preapprovalId,
      tenant_id: tenantId,
      plan: plan.clave,
      // El precio guardado es lo que se cobra cada vez (el del ciclo entero): con él compara el
      // webhook el importe que Mercado Pago dice haber cobrado.
      precio: importe,
      meses: ciclo.meses,
      moneda: plan.moneda,
      entorno,
      estado: String(creada.status ?? "pending"),
      external_reference: tenantId,
    });

    if (errorFila) {
      // Sin fila no sabremos qué plan compró. Se deshace en Mercado Pago para que el cliente no
      // llegue a pagar algo que no vamos a poder activar.
      registrar("ERROR al guardar la suscripción, se cancela en Mercado Pago:", errorFila.message);
      await cancelar(preapprovalId, token).catch((e) =>
        registrar("y la cancelación también falló:", e instanceof Error ? e.message : e)
      );
      return responder({
        error: "No pudimos iniciar el pago. No se te ha cobrado nada. Inténtalo en un rato.",
      }, 500);
    }

    // El origen es «panel» y no «pagos» a propósito: la bitácora tiene un CHECK con la lista de
    // orígenes, y uno nuevo lo rechazaría la base mientras `anotar` se traga el error. Es decir, el
    // apunte no se escribiría y nadie se enteraría.
    await anotar(
      "info",
      "panel",
      "suscripción creada",
      { plan: plan.clave, ciclo: ciclo.clave, precio: importe, entorno },
      null,
      tenantId,
    );
    registrar("creada |", plan.clave, "|", entorno, "| cuenta:", tenantId);

    // Solo el enlace. El identificador de la suscripción no le hace falta al navegador, y lo que no
    // se manda no se puede usar.
    return responder({ init_point: String(creada.init_point) });
  } catch (e) {
    registrar("ERROR:", e instanceof Error ? e.message : e);
    return responder({ error: "Ahora mismo no podemos iniciar el pago. Inténtalo en un rato." }, 500);
  }
});

/** Cancela una suscripción en Mercado Pago. */
async function cancelar(preapprovalId: string, token: string) {
  const r = await fetch(`${MP_API}/preapproval/${encodeURIComponent(preapprovalId)}`, {
    method: "PUT",
    headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ status: "cancelled" }),
  });
  if (!r.ok) throw new Error(`cancelar devolvió ${r.status}`);
}

/**
 * Da de baja las suscripciones que esta cuenta dejó esperando tarjeta.
 *
 * Solo las de este entorno y las que siguen `pending`: una autorizada no se toca aquí ni por
 * descuido —eso es dar de baja a alguien que paga— y la comprobación de arriba ya no habría dejado
 * llegar hasta aquí.
 */
async function cancelarPendientes(
  // deno-lint-ignore no-explicit-any
  db: any,
  tenantId: string,
  token: string,
  entorno: string,
) {
  const { data, error } = await db
    .from("lr_agente_suscripciones")
    .select("mp_preapproval_id")
    .eq("tenant_id", tenantId)
    .eq("entorno", entorno)
    .eq("estado", "pending");
  if (error) {
    registrar("aviso: no se pudieron leer las pendientes:", error.message);
    return;
  }

  for (const fila of data ?? []) {
    const id = String(fila.mp_preapproval_id);
    try {
      await cancelar(id, token);
      await db.from("lr_agente_suscripciones").update({ estado: "cancelled" })
        .eq("mp_preapproval_id", id);
      registrar("pendiente cancelada:", id);
    } catch (e) {
      registrar("aviso: no se pudo cancelar la pendiente", id, "|", e instanceof Error ? e.message : e);
    }
  }
}
