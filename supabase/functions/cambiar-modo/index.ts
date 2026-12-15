// cambiar-modo — «¿Qué quieres hacer con tu WhatsApp?»: agendar citas o vender productos.
//
// Llega la modalidad que se quiere y si ya está confirmada. La cuenta y el usuario salen del JWT,
// nunca del cuerpo: el navegador no dice de quién es el negocio ni si tiene permiso.
//
// Dos pasadas, a propósito:
//   · confirmar = false  → NO cambia nada. Devuelve cuántas citas futuras y pedidos pendientes hay,
//                          para que la pantalla lo diga antes de pedir el sí.
//   · confirmar = true   → cambia. Las citas y los pedidos NO se cancelan ni se borran: siguen
//                          existiendo y los atiende quien los tenga.
// Solo quien administra el negocio puede (la base lo vuelve a comprobar, no se confía en esto).

import { createClient } from "@supabase/supabase-js";
import { anotar } from "../_shared/base.ts";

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

const MODOS = ["servicios", "ecommerce"];

Deno.serve(async (peticion) => {
  if (peticion.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (peticion.method !== "POST") return responder({ error: "solo POST" }, 405);

  const jwt = (peticion.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!jwt) return responder({ error: "Entra de nuevo." }, 401);

  let cuerpo: { modo?: string; confirmar?: boolean };
  try {
    cuerpo = await peticion.json();
  } catch {
    return responder({ error: "Petición ilegible." }, 400);
  }
  if (!cuerpo.modo || !MODOS.includes(cuerpo.modo)) return responder({ error: "Modalidad no válida." }, 400);

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });

  try {
    const { data: { user }, error: errorUsuario } = await db.auth.getUser(jwt);
    if (errorUsuario || !user) return responder({ error: "Entra de nuevo." }, 401);

    // La cuenta: la de la que este usuario administra. Con más de una (equipo de la agencia) no se
    // adivina cuál: se pide.
    const { data: miembros, error: errorMiembros } = await db
      .from("lr_agente_miembros")
      .select("tenant_id, rol")
      .eq("user_id", user.id)
      .in("rol", ["admin", "agencia"]);
    if (errorMiembros) throw errorMiembros;
    if (!miembros?.length) {
      return responder({ error: "Solo quien administra el negocio puede cambiar esto." }, 403);
    }
    if (miembros.length > 1) return responder({ error: "Hay más de una cuenta: abre la que quieres cambiar." }, 409);
    const tenantId = miembros[0].tenant_id as string;

    const confirmar = cuerpo.confirmar === true;
    const { data, error } = await db.rpc("lr_agente_cambiar_modo", {
      p_tenant: tenantId,
      p_usuario: user.id,
      p_modo: cuerpo.modo,
      p_confirmar: confirmar,
    });
    if (error) {
      const m = error.message ?? "";
      if (/Solo quien administra/.test(m)) return responder({ error: m }, 403);
      throw error;
    }

    if (confirmar) {
      await anotar("info", "panel", "cambio de modalidad", {
        modo: cuerpo.modo,
        citas_futuras: data?.citas_futuras ?? null,
        pedidos_pendientes: data?.pedidos_pendientes ?? null,
      }, null, tenantId);
    }
    return responder({ ok: true, ...data });
  } catch (e) {
    console.error("[cambiar-modo]", e);
    return responder({ error: "No se pudo cambiar. Inténtalo de nuevo." }, 500);
  }
});
