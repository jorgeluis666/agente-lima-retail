// gestionar-pedidos — el dueño atiende los pedidos de su tienda: registrar una venta a mano,
// corregir un pedido pendiente, confirmarlo (con cómo pagó) o anularlo.
//
// La cuenta y el usuario salen del JWT, nunca del cuerpo. Solo `admin` y `agencia`; `miembro` mira
// pero no toca (y la base lo vuelve a comprobar en cada función). El agente de WhatsApp NO pasa por
// aquí: él solo deja pedidos PENDIENTES, y confirmar es siempre de una persona.
//
// El TOTAL de una venta lo calcula la base desde las líneas guardadas. Aquí no se manda ningún
// importe de la venta, solo el descuento: un navegador manipulado no puede inventar el total.
//
// Cada acción que cambia algo trae una clave (`clave`) generada una vez por intento en el panel:
// pulsar dos veces o reintentar tras un corte devuelve la misma venta, no una segunda.
import { createClient } from "@supabase/supabase-js";
import { anotar } from "../_shared/base.ts";
import { esClaveValida, esMetodoValido, validarItems } from "../_compartido/pedidos.js";

const cors = {
  "Access-Control-Allow-Origin": "https://agente.limaretail.com",
  "Access-Control-Allow-Headers": "authorization, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const responder = (cuerpo: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(cuerpo), { status, headers: { ...cors, "content-type": "application/json" } });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
  if (!["crear_manual", "editar", "confirmar", "anular"].includes(accion)) {
    return responder({ error: "Acción no válida." }, 400);
  }

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });

  try {
    const { data: { user }, error: errorUsuario } = await db.auth.getUser(jwt);
    if (errorUsuario || !user) return responder({ error: "Entra de nuevo." }, 401);

    const { data: miembros, error: errorMiembros } = await db.from("lr_agente_miembros")
      .select("tenant_id, rol").eq("user_id", user.id).in("rol", ["admin", "agencia"]);
    if (errorMiembros) throw errorMiembros;
    if (!miembros?.length) return responder({ error: "Solo quien administra el negocio puede atender pedidos." }, 403);
    if (miembros.length > 1) return responder({ error: "Hay más de una cuenta: abre la que quieres cambiar." }, 409);
    const tenant = miembros[0].tenant_id as string;

    const { data: cuenta } = await db.from("lr_agente_tenants").select("modo_negocio").eq("id", tenant).maybeSingle();
    if (cuenta?.modo_negocio !== "ecommerce") {
      return responder({ error: "Esta cuenta no está en la modalidad «Vender productos»." }, 409);
    }

    const pedido = String(c.pedido_id ?? "");
    let salida: unknown;

    if (accion === "crear_manual") {
      const v = validarItems(c.items);
      if (!v.ok) return responder({ error: v.error }, 400);
      if (!esClaveValida(c.clave)) return responder({ error: "Falta la clave de la operación." }, 400);
      const { data, error } = await db.rpc("lr_agente_crear_pedido_manual", {
        p_tenant: tenant, p_usuario: user.id, p_items: v.items, p_clave: c.clave,
      });
      if (error) throw error;
      salida = { pedido_id: data };
    } else if (accion === "editar") {
      if (!UUID.test(pedido)) return responder({ error: "Pedido no válido." }, 400);
      const v = validarItems(c.items ?? [], { permitirCero: true });
      if (!v.ok && !(Array.isArray(c.items) && c.items.length === 0 && c.actualizar_precios === true)) {
        return responder({ error: v.error }, 400);
      }
      const { data, error } = await db.rpc("lr_agente_pedido_editar", {
        p_tenant: tenant, p_usuario: user.id, p_pedido: pedido,
        p_items: v.ok ? v.items : [], p_actualizar_precios: c.actualizar_precios === true,
      });
      if (error) throw error;
      salida = data;
    } else if (accion === "confirmar") {
      if (!UUID.test(pedido)) return responder({ error: "Pedido no válido." }, 400);
      if (!esMetodoValido(c.metodo)) return responder({ error: "Elige cómo pagó el cliente." }, 400);
      if (!esClaveValida(c.clave)) return responder({ error: "Falta la clave de la operación." }, 400);
      const descuento = c.descuento === "" || c.descuento == null ? 0 : Number(c.descuento);
      if (!Number.isFinite(descuento) || descuento < 0) return responder({ error: "El descuento no es válido." }, 400);
      const { data, error } = await db.rpc("lr_agente_confirmar_pedido_calc", {
        p_tenant: tenant, p_pedido: pedido, p_usuario: user.id,
        p_descuento: descuento, p_metodo: c.metodo, p_clave: c.clave,
      });
      if (error) throw error;
      salida = data;
    } else {
      if (!UUID.test(pedido)) return responder({ error: "Pedido no válido." }, 400);
      const motivo = String(c.motivo ?? "").trim();
      if (motivo.length < 3) return responder({ error: "Escribe el motivo de la anulación." }, 400);
      const { error } = await db.rpc("lr_agente_anular_pedido", {
        p_tenant: tenant, p_pedido: pedido, p_usuario: user.id, p_motivo: motivo,
      });
      if (error) throw error;
      salida = { pedido_id: pedido };
    }

    await anotar("info", "panel", `pedido: ${accion}`, { pedido_id: pedido || null }, null, tenant);
    return responder({ ok: true, ...(salida as Record<string, unknown>) });
  } catch (e) {
    // Los errores de la base escritos para personas («El pedido no está pendiente», «Sin permiso…»)
    // se dicen tal cual; los demás son nuestros y no se enseñan.
    const err = e as { code?: string; message?: string };
    if (err?.code === "P0001" && err.message) {
      return responder({ error: err.message }, /Sin permiso/.test(err.message) ? 403 : 409);
    }
    console.error("[gestionar-pedidos]", e);
    return responder({ error: "No se pudo completar. Inténtalo de nuevo." }, 500);
  }
});
