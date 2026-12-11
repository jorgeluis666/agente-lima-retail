// conectar-google — el botón «Conectar Google Calendar» del panel.
//
// El cliente autoriza SU cuenta de Google y lo que guardamos es su refresh token. Antes el motor
// entraba con una sola cuenta nuestra, guardada en los secretos del proyecto, y cada cliente tenía
// que compartir su calendario con nosotros a mano. Ahora el calendario es suyo, los eventos salen
// a su nombre, y puede retirarnos el acceso desde su cuenta de Google sin pedirnos nada.
//
// ── Lo que no se cree ───────────────────────────────────────────────────────
//
// El navegador manda un `code` y nada más. El cliente sale del JWT, igual que en conectar-whatsapp:
// si el tenant viniera en el cuerpo, cualquiera con una sesión escribiría la cuenta de Google de
// otro. Y el `code` no vale por sí solo: hay que canjearlo con `GOOGLE_CLIENT_SECRET`, que vive en
// los secretos y no sale de aquí.
//
// ── El refresh token, que es lo delicado ────────────────────────────────────
//
// Google lo entrega UNA vez: en el primer consentimiento, y solo si se pide con
// `access_type=offline` y `prompt=consent`. Si una reconexión llega sin él, NO se borra el que ya
// había: machacar un token bueno con un null deja al cliente sin agenda y sin forma de volver
// atrás salvo revocando el acceso en Google. Se conserva y se sigue.

import { createClient } from "@supabase/supabase-js";
import { anotar } from "../_shared/base.ts";
import { listarCalendarios } from "../_shared/google.ts";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const USERINFO = "https://www.googleapis.com/oauth2/v2/userinfo";
const registrar = (...partes: unknown[]) => console.log("[conectar-google]", ...partes);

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

  const clientId = Deno.env.get("GOOGLE_CLIENT_ID");
  const clientSecret = Deno.env.get("GOOGLE_CLIENT_SECRET");
  if (!clientId || !clientSecret) {
    registrar("ERROR: falta GOOGLE_CLIENT_ID o GOOGLE_CLIENT_SECRET");
    return responder({ error: "La conexión con Google no está configurada. Avísanos." }, 500);
  }

  const jwt = (peticion.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!jwt) return responder({ error: "Entra de nuevo." }, 401);

  let cuerpo: { accion?: string; code?: string; redirect_uri?: string };
  try {
    cuerpo = await peticion.json();
  } catch {
    return responder({ error: "Petición ilegible." }, 400);
  }

  const accion = String(cuerpo.accion ?? "conectar").trim();
  const code = String(cuerpo.code ?? "").trim();
  // El `redirect_uri` tiene que ser EL MISMO que se usó al pedir el consentimiento, o Google
  // rechaza el canje. Se acepta del cuerpo pero no se cree: solo vale el del panel.
  const redirectUri = "https://agente.limaretail.com/";
  if (accion === "conectar" && !code) {
    return responder({ error: "Google no devolvió la autorización. Vuelve a intentarlo." }, 400);
  }

  const url = Deno.env.get("SUPABASE_URL")!;
  const db = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });

  try {
    // ── 1. De quién es esta sesión ──────────────────────────────────────────
    const { data: { user }, error: errorUsuario } = await db.auth.getUser(jwt);
    if (errorUsuario || !user) return responder({ error: "Entra de nuevo." }, 401);

    const { data: miembros, error: errorMiembro } = await db
      .from("lr_agente_miembros").select("tenant_id").eq("user_id", user.id).limit(2);
    if (errorMiembro) throw errorMiembro;
    if (!miembros?.length) return responder({ error: "Tu cuenta todavía no está activada." }, 403);
    const tenantId = miembros[0].tenant_id as string;

    // ── 2. Desconectar ──────────────────────────────────────────────────────
    // Sin mirar el plan: quien se queda sin plan tiene que poder retirarnos el acceso igual.
    if (accion === "desconectar") {
      const { data: fila } = await db.from("lr_agente_google")
        .select("refresh_token").eq("tenant_id", tenantId).maybeSingle();

      // Se le dice a Google que olvide el permiso. Si falla —ya revocado desde su cuenta, token
      // caducado— se sigue: dejar la fila porque Google no contestó sería peor, porque el cliente
      // cree que desconectó.
      if (fila?.refresh_token) {
        try {
          await fetch(REVOKE_URL, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ token: String(fila.refresh_token) }),
          });
        } catch (e) {
          registrar("aviso: Google no aceptó la revocación:", e instanceof Error ? e.message : e);
        }
      }

      const { error: errorBaja } = await db.from("lr_agente_google")
        .delete().eq("tenant_id", tenantId);
      if (errorBaja) throw errorBaja;

      // El calendario configurado se queda a null: si no hay cuenta, apuntar a un calendario solo
      // sirve para que el motor lo intente y falle en cada cita.
      await db.from("lr_suite_agenda_config")
        .update({ calendar_id: null }).eq("tenant_id", tenantId);

      await anotar("info", "calendar", "cuenta de Google desconectada", {}, null, tenantId);
      return responder({ ok: true, desconectado: true });
    }

    // ── 3. El canje ─────────────────────────────────────────────────────────
    const respuesta = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
      }),
    });
    const canje = await respuesta.json().catch(() => ({}));
    if (!respuesta.ok || !canje.access_token) {
      registrar("el canje falló:", canje.error_description || canje.error || respuesta.status);
      return responder({
        error: "Google no aceptó la autorización. Vuelve a intentarlo desde el botón.",
      }, 502);
    }

    // ── 4. De quién es la cuenta que acaba de autorizar ─────────────────────
    let correo = "";
    try {
      const quien = await fetch(USERINFO, {
        headers: { authorization: `Bearer ${canje.access_token}` },
      }).then((r) => r.json());
      correo = String(quien?.email ?? "");
    } catch {
      // Sin el correo se puede seguir: es para que el cliente vea cuál de sus cuentas conectó.
      registrar("aviso: no se pudo leer el correo de la cuenta");
    }

    // ── 5. Guardar ──────────────────────────────────────────────────────────
    // Si Google no mandó refresh_token —pasa en una reautorización sin prompt=consent—, se conserva
    // el que había. Machacarlo con null dejaría al cliente sin agenda y sin forma de arreglarlo.
    const fila: Record<string, unknown> = {
      tenant_id: tenantId,
      correo,
      activo: true,
      updated_at: new Date().toISOString(),
    };
    if (canje.refresh_token) fila.refresh_token = String(canje.refresh_token);

    const { data: existia } = await db.from("lr_agente_google")
      .select("refresh_token").eq("tenant_id", tenantId).maybeSingle();
    if (!canje.refresh_token && !existia?.refresh_token) {
      // Ni viene ahora ni había antes: la conexión no serviría de nada y es mejor decirlo que
      // dejar un «conectado» que no agenda.
      registrar("rechazado: Google no entregó refresh token y no había uno guardado");
      return responder({
        error: "Google no nos dio permiso permanente. Entra en tu cuenta de Google, quita el " +
          "acceso a Agente Lima Retail y vuelve a conectar.",
      }, 409);
    }

    const { error: errorGuardar } = await db.from("lr_agente_google")
      .upsert(fila, { onConflict: "tenant_id" });
    if (errorGuardar) throw errorGuardar;

    // ── 6. Qué calendarios tiene, para que elija ────────────────────────────
    let calendarios: { id: string; nombre: string; puedeEscribir: boolean }[] = [];
    try {
      calendarios = await listarCalendarios({
        refreshToken: String(canje.refresh_token ?? existia?.refresh_token ?? ""),
      });
    } catch (e) {
      registrar("aviso: no se pudo listar los calendarios:", e instanceof Error ? e.message : e);
    }

    await anotar("info", "calendar", "cuenta de Google conectada", {
      correo,
      calendarios: calendarios.length,
    }, null, tenantId);

    registrar("conectada", { tenantId, calendarios: calendarios.length });
    return responder({ ok: true, correo, calendarios });
  } catch (e) {
    const texto = e instanceof Error ? e.message : String(e);
    registrar("ERROR:", texto);
    return responder({
      error: "No se pudo completar la conexión con Google. Vuelve a intentarlo.",
    }, 502);
  }
});
