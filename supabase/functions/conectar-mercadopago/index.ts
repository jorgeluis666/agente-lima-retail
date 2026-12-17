// conectar-mercadopago — autoservicio: cada negocio conecta SU Mercado Pago para cobrar por link, y el
// dinero va directo a su cuenta. Está listo pero APAGADO hasta que existan MP_APP_CLIENT_ID y
// MP_APP_CLIENT_SECRET (los de una aplicación de Mercado Pago con OAuth); sin ellos `iniciar` contesta
// «no disponible» y no se puede conectar nada.
//
// Tres caminos, una sola función:
//   POST {accion:"iniciar"}       con sesión: devuelve la dirección de Mercado Pago donde el dueño autoriza.
//   POST {accion:"desconectar"}   con sesión: borra los tokens de SU negocio (solo si es cuenta propia).
//   GET  ?code=…&state=…          la vuelta de Mercado Pago (sin sesión: es el navegador que regresa).
//
// ── Lo que no se cree ───────────────────────────────────────────
// El negocio sale del JWT al iniciar y de `state` al volver. `state` va firmado (HMAC con el secreto de la
// aplicación) y caduca en 15 minutos: un `code` pegado por otra persona en un enlace no se canjea.
// Los tokens se guardan solo en `lr_agente_mp_cuentas`, que ni el navegador ni el panel pueden leer.
import { createClient } from "@supabase/supabase-js";
import { anotar } from "../_shared/base.ts";

const MP_API = "https://api.mercadopago.com";
const AUTORIZAR = "https://auth.mercadopago.com.pe/authorization";
const PANEL = "https://agente.limaretail.com/";
const cors = {
  "Access-Control-Allow-Origin": "https://agente.limaretail.com",
  "Access-Control-Allow-Headers": "authorization, content-type",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};
const responder = (cuerpo: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(cuerpo), { status, headers: { ...cors, "content-type": "application/json" } });

const aHex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
async function firmar(secreto: string, texto: string): Promise<string> {
  const clave = await crypto.subtle.importKey("raw", new TextEncoder().encode(secreto), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return aHex(await crypto.subtle.sign("HMAC", clave, new TextEncoder().encode(texto)));
}
function iguales(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

const redirigir = (resultado: string) =>
  new Response(null, { status: 302, headers: { location: `${PANEL}?mp=${resultado}#agente` } });

Deno.serve(async (peticion) => {
  if (peticion.method === "OPTIONS") return new Response("ok", { headers: cors });

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const db = createClient(supabaseUrl, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const clientId = Deno.env.get("MP_APP_CLIENT_ID");
  const clientSecret = Deno.env.get("MP_APP_CLIENT_SECRET");
  const vuelta = `${supabaseUrl}/functions/v1/conectar-mercadopago`;

  // ── La vuelta de Mercado Pago ───────────────────────────────────
  if (peticion.method === "GET") {
    const url = new URL(peticion.url);
    const code = url.searchParams.get("code") ?? "";
    const state = url.searchParams.get("state") ?? "";
    if (!clientId || !clientSecret || !code || !state) return redirigir("error");

    const [tenantId, vence, firma] = state.split(".");
    const esperada = await firmar(clientSecret, `${tenantId}.${vence}`);
    if (!tenantId || !firma || !iguales(esperada, firma) || Number(vence) < Date.now()) return redirigir("error");

    try {
      const r = await fetch(`${MP_API}/oauth/token`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          client_id: clientId, client_secret: clientSecret, grant_type: "authorization_code",
          code, redirect_uri: vuelta,
        }),
      });
      const c = await r.json().catch(() => ({}));
      if (!r.ok || !c.access_token || !c.user_id) throw new Error(`Mercado Pago contestó ${r.status}`);
      const { error } = await db.from("lr_agente_mp_cuentas").upsert({
        tenant_id: tenantId,
        modo: "propia",
        activo: true,
        mp_user_id: String(c.user_id),
        access_token: c.access_token,
        refresh_token: c.refresh_token ?? null,
        expira_at: new Date(Date.now() + Number(c.expires_in ?? 15552000) * 1000).toISOString(),
        conectado_at: new Date().toISOString(),
      }, { onConflict: "tenant_id" });
      if (error) throw error;
      await anotar("info", "panel", "negocio conectó su Mercado Pago", { mp_user: String(c.user_id) }, null, tenantId);
      return redirigir("ok");
    } catch (e) {
      await anotar("error", "panel", "no se pudo conectar Mercado Pago", { error: String(e) }, null, tenantId);
      return redirigir("error");
    }
  }

  if (peticion.method !== "POST") return responder({ error: "solo POST" }, 405);

  // ── Con sesión: iniciar o desconectar ───────────────────────────
  const jwt = (peticion.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!jwt) return responder({ error: "Entra de nuevo." }, 401);
  let c: Record<string, any> = {};
  try { c = await peticion.json(); } catch { return responder({ error: "Petición ilegible." }, 400); }

  const { data: { user }, error: eu } = await db.auth.getUser(jwt);
  if (eu || !user) return responder({ error: "Entra de nuevo." }, 401);
  const { data: miembros, error: em } = await db.from("lr_agente_miembros")
    .select("tenant_id").eq("user_id", user.id).in("rol", ["admin", "agencia"]);
  if (em) return responder({ error: "No se pudo comprobar tu cuenta." }, 500);
  if (!miembros?.length) return responder({ error: "Solo quien administra el negocio puede conectar Mercado Pago." }, 403);
  if (miembros.length > 1) return responder({ error: "Hay más de una cuenta: abre la que quieres cambiar." }, 409);
  const tenantId = miembros[0].tenant_id as string;

  if (c.accion === "iniciar") {
    if (!clientId || !clientSecret) return responder({ ok: true, disponible: false });
    const vence = Date.now() + 15 * 60 * 1000;
    const state = `${tenantId}.${vence}.${await firmar(clientSecret, `${tenantId}.${vence}`)}`;
    const destino = `${AUTORIZAR}?client_id=${encodeURIComponent(clientId)}&response_type=code&platform_id=mp` +
      `&state=${encodeURIComponent(state)}&redirect_uri=${encodeURIComponent(vuelta)}`;
    return responder({ ok: true, disponible: true, url: destino });
  }

  if (c.accion === "desconectar") {
    // Solo una cuenta PROPIA se desconecta desde aquí: la de la plataforma (demo) la maneja Lima Retail.
    const { error } = await db.from("lr_agente_mp_cuentas")
      .update({ activo: false, access_token: null, refresh_token: null, expira_at: null })
      .eq("tenant_id", tenantId).eq("modo", "propia");
    if (error) return responder({ error: "No se pudo desconectar." }, 500);
    await anotar("info", "panel", "negocio desconectó su Mercado Pago", {}, null, tenantId);
    return responder({ ok: true });
  }

  return responder({ error: "Acción no válida." }, 400);
});
