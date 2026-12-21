// gestionar-contactos — el dueño borra contactos de su bandeja (uno o varios a la vez).
//
// El negocio y el usuario salen del JWT, nunca del cuerpo. Solo `admin` y `agencia`. Se borra con la llave de
// servicio porque los adjuntos viven en Storage y eso se borra por API, pero CADA consulta lleva `tenant_id`:
// lo que llegue en el cuerpo son solo teléfonos, y un teléfono de otro negocio no existe para esta cuenta.
//
// Qué se borra: los mensajes, sus fotos y audios, las solicitudes pendientes y la conversación.
// Qué NO se toca, a propósito: el conteo de clientes del mes (`lr_agente_leads_periodo`; si se borrara,
// borrar y volver a escribir devolvería cupo del plan), los pedidos, los eventos de venta y el origen de anuncios.
// Esos son registros de ventas y de facturación, no de la conversación.
//
// Borrar dos veces lo mismo no es un error: lo que ya no está se cuenta como «omitido».
import { createClient } from "@supabase/supabase-js";
import { anotar } from "../_shared/base.ts";
import { BUCKET } from "../_shared/media.ts";
import { telefonosValidos, MAX_CONTACTOS } from "../_compartido/contactos.js";

const cors = {
  "Access-Control-Allow-Origin": "https://agente.limaretail.com",
  "Access-Control-Allow-Headers": "authorization, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const responder = (cuerpo: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(cuerpo), { status, headers: { ...cors, "content-type": "application/json" } });

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});

Deno.serve(async (peticion) => {
  if (peticion.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (peticion.method !== "POST") return responder({ error: "solo POST" }, 405);

  const jwt = (peticion.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!jwt) return responder({ error: "Entra de nuevo." }, 401);

  let c: Record<string, unknown>;
  try {
    c = await peticion.json();
  } catch {
    return responder({ error: "Petición ilegible." }, 400);
  }
  if (String(c.accion ?? "") !== "eliminar") return responder({ error: "Acción no válida." }, 400);

  const pedidos = telefonosValidos(c.wa_ids);
  if (!pedidos) return responder({ error: `Elige de 1 a ${MAX_CONTACTOS} contactos.` }, 400);

  try {
    const { data: { user }, error: errorUsuario } = await db.auth.getUser(jwt);
    if (errorUsuario || !user) return responder({ error: "Entra de nuevo." }, 401);

    const { data: miembros, error: errorMiembros } = await db.from("lr_agente_miembros")
      .select("tenant_id, rol").eq("user_id", user.id).in("rol", ["admin", "agencia"]);
    if (errorMiembros) throw errorMiembros;
    if (!miembros?.length) return responder({ error: "Solo quien administra el negocio puede eliminar contactos." }, 403);
    if (miembros.length > 1) return responder({ error: "Hay más de una cuenta: abre la que quieres cambiar." }, 409);
    const tenant = miembros[0].tenant_id as string;

    // Solo cuentan los contactos que de verdad son de este negocio.
    const { data: existentes, error: errorExistentes } = await db.from("lr_suite_agenda_conversaciones")
      .select("wa_id").eq("tenant_id", tenant).in("wa_id", pedidos);
    if (errorExistentes) throw errorExistentes;
    const ids = (existentes ?? []).map((f: { wa_id: string }) => f.wa_id);
    if (!ids.length) return responder({ ok: true, eliminados: 0, omitidos: pedidos.length, archivos: 0 });

    // Los archivos: las rutas salen de los propios mensajes y deben empezar por la carpeta de este negocio.
    const { data: conAdjunto, error: errorRutas } = await db.from("lr_suite_agenda_mensajes")
      .select("media_ruta").eq("tenant_id", tenant).in("wa_id", ids).not("media_ruta", "is", null).limit(5000);
    if (errorRutas) throw errorRutas;
    const rutas = [...new Set((conAdjunto ?? []).map((f: { media_ruta: string }) => String(f.media_ruta || ""))
      .filter((r: string) => r.startsWith(tenant + "/") && !r.includes("..")))];

    // Primero las filas y después los archivos: si el borrado de archivos falla, lo peor es un archivo suelto
    // (queda anotado), nunca una conversación que enseña fotos que ya no existen.
    const m = await db.from("lr_suite_agenda_mensajes").delete().eq("tenant_id", tenant).in("wa_id", ids);
    if (m.error) throw m.error;
    const s = await db.from("lr_suite_agenda_solicitudes").delete().eq("tenant_id", tenant).in("wa_id", ids);
    if (s.error) await anotar("error", "panel", "no se borraron las solicitudes", { error: s.error.message }, undefined, tenant);
    const v = await db.from("lr_suite_agenda_conversaciones").delete().eq("tenant_id", tenant).in("wa_id", ids);
    if (v.error) throw v.error;

    let archivos = 0;
    for (let i = 0; i < rutas.length; i += 100) {
      const lote = rutas.slice(i, i + 100);
      const r = await db.storage.from(BUCKET).remove(lote);
      if (r.error) await anotar("error", "panel", "no se borraron algunos adjuntos", { error: r.error.message, cantidad: lote.length }, undefined, tenant);
      else archivos += r.data?.length ?? lote.length;
    }

    // Sin teléfonos ni nombres: solo cuántos, para poder explicar qué pasó si alguien pregunta.
    await anotar("info", "panel", "contactos eliminados", { eliminados: ids.length, archivos }, undefined, tenant);
    return responder({ ok: true, eliminados: ids.length, omitidos: pedidos.length - ids.length, archivos });
  } catch (e) {
    console.error("[gestionar-contactos]", e);
    return responder({ error: "No se pudo eliminar. Vuelve a intentarlo; lo que ya se borró no se repite." }, 502);
  }
});
