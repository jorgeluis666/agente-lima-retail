// mi-negocio — la conversación privada del dueño con su asistente, en el panel.
//
// El negocio y el usuario salen del JWT, nunca del cuerpo. Aquí pueden entrar `admin`, `agencia` y
// `miembro`: el miembro pregunta, pero solo admin/agencia puede proponer y confirmar cambios (y la
// base lo vuelve a comprobar en cada función). El historial es de CADA usuario: lo que le pregunta
// uno no lo lee otro, ni siquiera dentro del mismo negocio.
//
// Acciones:
//   inicio   → modalidad, rol, hilo reciente y dos sugerencias según los datos.
//   mensaje  → un mensaje del dueño. `op_id` evita contestar o cobrar dos veces el mismo intento.
import { createClient } from "@supabase/supabase-js";
import { leerHilo, turnoNegocio, type Quien } from "../_shared/negocio.ts";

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
  if (!["inicio", "mensaje"].includes(accion)) return responder({ error: "Acción no válida." }, 400);

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });

  try {
    const { data: { user }, error: errorUsuario } = await db.auth.getUser(jwt);
    if (errorUsuario || !user) return responder({ error: "Entra de nuevo." }, 401);

    const { data: miembros, error: errorMiembros } = await db.from("lr_agente_miembros")
      .select("tenant_id, rol").eq("user_id", user.id);
    if (errorMiembros) throw errorMiembros;
    if (!miembros?.length) return responder({ error: "No encontré tu negocio." }, 403);
    if (miembros.length > 1) return responder({ error: "Hay más de una cuenta: abre la que quieres usar." }, 409);
    const tenantId = miembros[0].tenant_id as string;

    const { data: cuenta } = await db.from("lr_agente_tenants").select("modo_negocio").eq("id", tenantId).maybeSingle();
    const q: Quien = {
      tenantId, userId: user.id, rol: miembros[0].rol as Quien["rol"], canal: "web",
      modo: cuenta?.modo_negocio === "ecommerce" ? "ecommerce" : "servicios",
    };

    if (accion === "inicio") {
      const hilo = await leerHilo(tenantId, user.id, 30);
      let sugerencias: string[] = [];
      let primerProducto = false;
      if (q.modo === "ecommerce") {
        const { count } = await db.from("lr_agente_productos").select("id", { count: "exact", head: true })
          .eq("tenant_id", tenantId).is("archivado_at", null);
        if (!count) primerProducto = true;
        else {
          const { count: pend } = await db.from("lr_agente_pedidos").select("id", { count: "exact", head: true })
            .eq("tenant_id", tenantId).eq("estado", "pendiente");
          sugerencias = ["¿Cuánto vendí esta semana?"];
          sugerencias.push(pend ? "Muéstrame los clientes interesados que todavía no compraron" : "¿Qué producto me recomiendan promocionar?");
        }
      }
      return responder({
        ok: true, modo: q.modo, rol: q.rol, puede_cambiar: q.rol !== "miembro", primer_producto: primerProducto, sugerencias,
        hilo: hilo.map((m: any) => ({ rol: m.rol, texto: m.texto, canal: m.canal, cuando: m.creado_at })),
      });
    }

    // mensaje
    const op = String(c.op_id ?? "");
    if (!/^[\w-]{8,64}$/.test(op)) return responder({ error: "Falta la clave del mensaje." }, 400);
    const r = await turnoNegocio(q, String(c.texto ?? ""), op);
    if (r.error) return responder({ error: r.error }, r.status ?? 400);
    return responder({ ok: true, texto: r.texto, repetido: r.repetido === true });
  } catch (e) {
    console.error("[mi-negocio]", e);
    return responder({ error: "No se pudo completar. Inténtalo de nuevo." }, 500);
  }
});
