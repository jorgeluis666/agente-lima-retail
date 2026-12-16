// vincular-whatsapp — el panel de «Mi negocio» pide aquí el código para vincular el WhatsApp personal
// del dueño, ve qué teléfonos están vinculados y los desvincula.
//
// El negocio y el usuario salen del JWT. Solo admin/agencia pueden vincular. El código se devuelve
// UNA vez, en esta respuesta, a la sesión que lo pidió; en la base queda solo su HMAC.
//
// Acciones:
//   estado       → teléfonos vinculados (enmascarados) y si el número administrativo está configurado.
//   codigo       → crea un código de 6 números que vale 10 minutos.
//   desvincular  → revoca todos los teléfonos vinculados de este usuario.
import { createClient } from "@supabase/supabase-js";
import { enmascarar, generarCodigo, hashDelCodigo } from "../_compartido/vinculo.js";

const cors = {
  "Access-Control-Allow-Origin": "https://agente.limaretail.com",
  "Access-Control-Allow-Headers": "authorization, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const responder = (cuerpo: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(cuerpo), { status, headers: { ...cors, "content-type": "application/json" } });

Deno.serve(async (peticion) => {
  if (peticion.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (peticion.method !== "POST") return responder({ error: "solo POST" }, 405);

  const jwt = (peticion.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!jwt) return responder({ error: "Entra de nuevo." }, 401);

  let c: Record<string, any>;
  try {
    c = await peticion.json();
  } catch {
    return responder({ error: "Petición ilegible." }, 400);
  }
  const accion = String(c.accion ?? "");
  if (!["estado", "codigo", "desvincular"].includes(accion)) return responder({ error: "Acción no válida." }, 400);

  const claveServidor = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const db = createClient(Deno.env.get("SUPABASE_URL")!, claveServidor, { auth: { persistSession: false } });

  try {
    const { data: { user }, error: errorUsuario } = await db.auth.getUser(jwt);
    if (errorUsuario || !user) return responder({ error: "Entra de nuevo." }, 401);

    const { data: miembros, error: errorMiembros } = await db.from("lr_agente_miembros")
      .select("tenant_id, rol").eq("user_id", user.id);
    if (errorMiembros) throw errorMiembros;
    if (!miembros?.length) return responder({ error: "No encontré tu negocio." }, 403);
    if (miembros.length > 1) return responder({ error: "Hay más de una cuenta: abre la que quieres usar." }, 409);
    const tenant = miembros[0].tenant_id as string;
    const puede = miembros[0].rol === "admin" || miembros[0].rol === "agencia";

    const configurado = !!Deno.env.get("NEGOCIO_ADMIN_PHONE_ID") && !!Deno.env.get("NEGOCIO_ADMIN_TOKEN");

    if (accion === "estado") {
      const { data } = await db.from("lr_agente_admin_canales").select("wa_id, vinculado_at")
        .eq("tenant_id", tenant).eq("user_id", user.id).eq("estado", "activo");
      return responder({
        ok: true, puede_vincular: puede, disponible: configurado,
        telefonos: (data ?? []).map((x: any) => ({ telefono: enmascarar(x.wa_id), desde: x.vinculado_at })),
      });
    }

    if (!puede) return responder({ error: "Solo quien administra la cuenta puede vincular su WhatsApp." }, 403);

    if (accion === "codigo") {
      if (!configurado) return responder({ error: "El WhatsApp de «Mi negocio» todavía no está disponible. Lo activamos pronto." }, 409);
      const codigo = generarCodigo();
      const hash = await hashDelCodigo(codigo, claveServidor);
      const { data, error } = await db.rpc("lr_agente_admin_otp_crear", { p_tenant: tenant, p_usuario: user.id, p_hash: hash });
      if (error) throw error;
      if (!data?.ok) {
        return responder({
          error: data?.motivo === "demasiados_codigos"
            ? "Pediste varios códigos seguidos. Espera un rato y vuelve a intentarlo."
            : "No se pudo crear el código.",
        }, 429);
      }
      return responder({ ok: true, codigo, vence_en_minutos: 10 });
    }

    // desvincular
    const { data } = await db.rpc("lr_agente_admin_revocar", { p_tenant: tenant, p_usuario: user.id, p_motivo: "desvinculado desde el panel" });
    return responder({ ok: true, revocados: data ?? 0 });
  } catch (e) {
    console.error("[vincular-whatsapp]", (e as Error).message);
    return responder({ error: "No se pudo completar. Inténtalo de nuevo." }, 500);
  }
});
