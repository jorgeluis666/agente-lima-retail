// conectar-whatsapp — el botón «Conectar con Meta» del panel.
//
// El cliente entra en una ventana de Meta con su propia cuenta, elige su número, y Meta le devuelve
// al navegador un `code` de un solo uso. Ese `code` no sirve para nada hasta que se canjea con
// `META_APP_SECRET`, que vive en los secretos del proyecto y no sale de aquí. Esta función es el
// único sitio donde ese canje puede ocurrir.
//
// ── De quién es el número que se está conectando ────────────────────────────
//
// El navegador manda tres cosas: el `code`, el `phone_number_id` y el `waba_id`. Las tres las
// escribe él, así que ninguna se cree sin comprobarla:
//
//   · El cliente NO lo dice el navegador. Sale del JWT: se abre una sesión con el token de quien
//     llama y se le pregunta a la base por su cuenta, pasando por las políticas RLS. Si el tenant
//     viniera en el cuerpo, cualquiera con una sesión podría escribir en la cuenta de otro, que es
//     el peor fallo posible en un producto multicliente.
//
//   · El número tampoco. Se le pregunta a Meta por los números de esa WABA con el token recién
//     canjeado, y el `phone_number_id` tiene que estar en la lista. Sin esto, alguien podría
//     reclamar el número de otro cliente, y como el motor enruta por `phone_number_id`, se le
//     quedaría con sus conversaciones.
//
//   · Y si ese `phone_number_id` ya está asignado a OTRA cuenta, no se toca nada. Dos cuentas
//     apuntando al mismo número es un enredo que no se arregla solo.
//
// ── Qué se escribe y cuándo ─────────────────────────────────────────────────
//
// Nada hasta que el canje del `code` y la suscripción de la app a la WABA hayan salido bien. Una
// fila en `lr_agente_numeros` con el `phone_number_id` y sin token deja al motor rechazando los
// mensajes de ese cliente en silencio: `clienteDelMensaje` devuelve null y el aviso se descarta.
// Es el fallo más caro de los posibles, porque no se nota hasta que alguien pregunta por qué no le
// contestan.
//
// El alta del número en Meta (`/register`) se intenta después, y si falla NO se deshace lo
// anterior: el número ya es suyo y está suscrito. Se devuelve el aviso para que el panel lo diga.

// Por el alias de deno.json, que es npm, y no por jsr: este archivo ya importa base.ts, que usa
// el alias. Con las dos formas se empaquetarían dos copias del cliente en la misma función.
import {createClient} from "@supabase/supabase-js";
import {anotar} from "../_shared/base.ts";

const GRAFO = "https://graph.facebook.com/v21.0";
const registrar = (...partes: unknown[]) => console.log("[conectar-whatsapp]", ...partes);

const cors = {
  "Access-Control-Allow-Origin": "https://agente.limaretail.com",
  "Access-Control-Allow-Headers": "authorization, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const responder = (cuerpo: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(cuerpo), {
    status,
    headers: {...cors, "content-type": "application/json"},
  });

// Lo que Meta contesta cuando algo va mal trae el motivo dentro de `error.message`. Se registra
// entero —en la bitácora de la función, que no ve el cliente— y al cliente se le da una frase que
// pueda entender. Devolverle el error de Meta en crudo no le dice nada y a veces dice de más.
async function pedirAMeta(url: string, opciones?: RequestInit) {
  const r = await fetch(url, opciones);
  const cuerpo = await r.json().catch(() => ({}));
  if (!r.ok) {
    const mensaje = (cuerpo as {error?: {message?: string}})?.error?.message ?? `HTTP ${r.status}`;
    throw new Error(mensaje);
  }
  return cuerpo as Record<string, unknown>;
}

Deno.serve(async (peticion) => {
  if (peticion.method === "OPTIONS") return new Response("ok", {headers: cors});
  if (peticion.method !== "POST") return responder({error: "solo POST"}, 405);

  const appId = Deno.env.get("META_APP_ID");
  const appSecret = Deno.env.get("META_APP_SECRET");
  if (!appId || !appSecret) {
    registrar("ERROR: falta META_APP_ID o META_APP_SECRET");
    return responder({error: "La conexión con Meta no está configurada. Avísanos."}, 500);
  }

  const jwt = (peticion.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!jwt) return responder({error: "Entra de nuevo."}, 401);

  let cuerpo: {
    accion?: string;
    code?: string;
    phone_number_id?: string;
    waba_id?: string;
    // El PIN de verificación en dos pasos del número. Si el cliente nunca puso uno, Meta acepta
    // 000000; si lo puso, hay que dárselo o el alta falla y el número no puede enviar.
    pin?: string;
  };
  try {
    cuerpo = await peticion.json();
  } catch {
    return responder({error: "Petición ilegible."}, 400);
  }

  const accion = String(cuerpo.accion ?? "conectar").trim();
  const code = String(cuerpo.code ?? "").trim();
  const phoneNumberId = String(cuerpo.phone_number_id ?? "").trim();
  const wabaId = String(cuerpo.waba_id ?? "").trim();
  const pin = String(cuerpo.pin ?? "").trim() || "000000";
  if (accion === "conectar" && (!code || !phoneNumberId || !wabaId)) {
    return responder({error: "La ventana de Meta no devolvió los datos del número. Vuelve a intentarlo."}, 400);
  }

  const url = Deno.env.get("SUPABASE_URL")!;
  const db = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: {persistSession: false},
  });

  try {
    // ── 1. De quién es esta sesión, según la base y no según el cuerpo ──────
    const {data: {user}, error: errorUsuario} = await db.auth.getUser(jwt);
    if (errorUsuario || !user) return responder({error: "Entra de nuevo."}, 401);

    // El filtro es por `user.id`, y ese identificador lo ha devuelto `getUser(jwt)`, o sea que lo
    // ha verificado Supabase con la firma del token. No sale del cuerpo de la petición, que es lo
    // único que no se puede creer. Da igual que la consulta vaya con el service_role: el que manda
    // aquí es el `eq`, y viene de un token comprobado.
    const {data: miembros, error: errorMiembro} = await db
      .from("lr_agente_miembros").select("tenant_id").eq("user_id", user.id).limit(2);
    if (errorMiembro) throw errorMiembro;
    if (!miembros || !miembros.length) {
      return responder({error: "Tu cuenta todavía no está activada."}, 403);
    }
    const tenantId = miembros[0].tenant_id as string;

    // ── 1.bis Desconectar ───────────────────────────────────────────────────
    // Va antes de mirar el plan a propósito: quien se queda sin plan tiene que poder soltar su
    // número igual. Atar la salida al pago es de las cosas que hacen que un cliente no vuelva.
    if (accion === "desconectar") {
      const {data: fila} = await db.from("lr_agente_numeros")
        .select("phone_number_id, waba_id, token")
        .eq("tenant_id", tenantId).eq("activo", true).maybeSingle();

      // Primero se le dice a Meta que deje de mandarnos los mensajes de esa cuenta. Si esto falla
      // —token caducado, permisos retirados— se sigue igual: dejar la fila activa porque Meta no
      // contestó sería peor, porque el cliente cree que desconectó y el agente sigue contestando.
      if (fila?.waba_id && fila?.token) {
        try {
          await pedirAMeta(`${GRAFO}/${encodeURIComponent(String(fila.waba_id))}/subscribed_apps`, {
            method: "DELETE",
            headers: {Authorization: `Bearer ${String(fila.token)}`},
          });
        } catch (e) {
          registrar("aviso: Meta no aceptó la baja de la suscripción:",
            e instanceof Error ? e.message : String(e));
        }
      }

      // El token se borra, no se guarda «por si acaso». Un token que nadie usa es un token que
      // alguien encuentra.
      const {error: errorBaja} = await db.from("lr_agente_numeros")
        .update({activo: false, token: null, updated_at: new Date().toISOString()})
        .eq("tenant_id", tenantId);
      if (errorBaja) throw errorBaja;

      const {error: errorTenant2} = await db.from("lr_agente_tenants")
        .update({numero_conectado: false}).eq("id", tenantId);
      if (errorTenant2) throw errorTenant2;

      await anotar("info", "panel", "número de WhatsApp desconectado", {
        phone_number_id: String(fila?.phone_number_id ?? ""),
      }, null, tenantId);

      registrar("desconectado", {tenantId});
      return responder({ok: true, desconectado: true});
    }

    // ── 2. El plan, que es lo que autoriza a empezar a gastar ───────────────
    // Conectar el número es justo el momento en que el agente puede empezar a contestar, así que
    // aquí se vuelve a mirar el plan aunque el panel ya esconda el botón: el panel es una comodidad
    // y esto es la puerta.
    const {data: tenant, error: errorTenant} = await db
      .from("lr_agente_tenants")
      .select("plan_activo, vigente_hasta, activo")
      .eq("id", tenantId).maybeSingle();
    if (errorTenant) throw errorTenant;
    const vigente = tenant?.vigente_hasta
      ? Date.parse(tenant.vigente_hasta as string) > Date.now()
      : false;
    if (!tenant?.activo || !tenant?.plan_activo || !vigente) {
      return responder({error: "Activa tu plan antes de conectar el número."}, 403);
    }

    // ── 3. ¿Ese número es de alguien más? ───────────────────────────────────
    const {data: yaEsta, error: errorYa} = await db
      .from("lr_agente_numeros").select("tenant_id").eq("phone_number_id", phoneNumberId).maybeSingle();
    if (errorYa) throw errorYa;
    if (yaEsta && yaEsta.tenant_id !== tenantId) {
      registrar("rechazado: el número ya está en otra cuenta", {phoneNumberId});
      return responder({
        error: "Ese número ya está conectado a otra cuenta. Escríbenos y lo resolvemos.",
      }, 409);
    }

    // ── 4. El canje. Sin esto no se escribe nada ────────────────────────────
    const canje = await pedirAMeta(
      `${GRAFO}/oauth/access_token?client_id=${encodeURIComponent(appId)}` +
      `&client_secret=${encodeURIComponent(appSecret)}&code=${encodeURIComponent(code)}`,
    );
    const token = String(canje.access_token ?? "");
    if (!token) throw new Error("Meta no devolvió el token");

    // ── 5. Que el número sea de verdad de esa WABA y de este token ──────────
    // Se pregunta CON el token recién canjeado: si el cliente no manda sobre esa WABA, Meta
    // contesta un error y aquí se acaba. Es la comprobación que impide reclamar el número de otro.
    const numeros = await pedirAMeta(
      `${GRAFO}/${encodeURIComponent(wabaId)}/phone_numbers` +
      `?fields=id,display_phone_number,verified_name,code_verification_status`,
      {headers: {Authorization: `Bearer ${token}`}},
    );
    const lista = Array.isArray(numeros.data) ? numeros.data as Record<string, unknown>[] : [];
    const suyo = lista.find((n) => String(n.id) === phoneNumberId);
    if (!suyo) {
      registrar("rechazado: el número no está en esa WABA", {wabaId, phoneNumberId});
      return responder({
        error: "El número que elegiste no pertenece a esa cuenta de WhatsApp. Vuelve a intentarlo.",
      }, 403);
    }

    // ── 6. Suscribir la app a la WABA: sin esto no llega ni un mensaje ──────
    await pedirAMeta(`${GRAFO}/${encodeURIComponent(wabaId)}/subscribed_apps`, {
      method: "POST",
      headers: {Authorization: `Bearer ${token}`},
    });

    // ── 7. Ahora sí, se escribe ─────────────────────────────────────────────
    const {error: errorGuardar} = await db.from("lr_agente_numeros").upsert({
      phone_number_id: phoneNumberId,
      tenant_id: tenantId,
      waba_id: wabaId,
      numero: String(suyo.display_phone_number ?? ""),
      token,
      activo: true,
      updated_at: new Date().toISOString(),
    }, {onConflict: "phone_number_id"});
    if (errorGuardar) throw errorGuardar;

    // Un cliente, un número. Si reconecta con otro, el anterior se apaga: dejarlo activo significa
    // que un teléfono viejo sigue moviendo al agente y gastando su plan, y nadie lo estaría mirando.
    const {error: errorApagar} = await db.from("lr_agente_numeros")
      .update({activo: false, updated_at: new Date().toISOString()})
      .eq("tenant_id", tenantId).neq("phone_number_id", phoneNumberId);
    if (errorApagar) registrar("aviso: no se pudieron apagar los números anteriores", errorApagar.message);

    const {error: errorMarcar} = await db.from("lr_agente_tenants")
      .update({numero_conectado: true}).eq("id", tenantId);
    if (errorMarcar) throw errorMarcar;

    // ── 8. El alta del número, que ya no deshace nada ───────────────────────
    // Si esto falla, el número está conectado y suscrito igual; lo que puede no funcionar es
    // enviar. Se devuelve el aviso en vez de tragárselo, porque es la diferencia entre un agente
    // que lee y no contesta y uno que funciona.
    let aviso = "";
    try {
      await pedirAMeta(`${GRAFO}/${encodeURIComponent(phoneNumberId)}/register`, {
        method: "POST",
        headers: {Authorization: `Bearer ${token}`, "content-type": "application/json"},
        body: JSON.stringify({messaging_product: "whatsapp", pin}),
      });
    } catch (e) {
      const texto = e instanceof Error ? e.message : String(e);
      registrar("el alta del número no salió:", texto);
      // Si ya estaba dado de alta, no es un problema: es el caso normal al reconectar.
      if (!/already.*registered|has already been registered/i.test(texto)) {
        aviso = "Tu número quedó conectado, pero Meta no completó el alta. " +
          "Si el agente recibe mensajes y no contesta, escríbenos.";
      }
    }

    registrar("conectado", {tenantId, phoneNumberId, wabaId});
    // En la bitácora del negocio, no solo en la de la función: es un hecho de su cuenta y quien lo
    // mira después es él o nosotros desde el panel, no la consola de Supabase. Sin el token, que
    // aquí no pinta nada.
    await anotar("info", "panel", "número de WhatsApp conectado", {
      phone_number_id: phoneNumberId,
      waba_id: wabaId,
      numero: String(suyo.display_phone_number ?? ""),
      verificacion: String(suyo.code_verification_status ?? ""),
    }, null, tenantId);

    return responder({
      ok: true,
      numero: String(suyo.display_phone_number ?? ""),
      verified_name: String(suyo.verified_name ?? ""),
      phone_number_id: phoneNumberId,
      aviso,
    });
  } catch (e) {
    const texto = e instanceof Error ? e.message : String(e);
    registrar("ERROR:", texto);
    return responder({
      error: "No se pudo completar la conexión con Meta. Vuelve a intentarlo; si sigue igual, avísanos.",
    }, 502);
  }
});
