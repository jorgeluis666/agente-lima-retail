// Catálogo en carrusel de WhatsApp: una tarjeta por modelo con su foto, nombre y precio. Si algo falla (sin fotos,
// Meta lo rechaza), devuelve null y el webhook manda la lista o el texto de siempre.
import { anotar, db } from "./base.ts";
import { enviarPayload, enviarTexto } from "./whatsapp.ts";
import type { ContextoComercio } from "./comercio.ts";
import { armarCarrusel } from "../_compartido/payloadwa.js";

const BUCKET = "productos-catalogo";
const SEGUNDOS_DEL_ENLACE = 600;

type Modelo = { id: string; nombre: string };

/** El cuerpo de las tarjetas cuando la respuesta ya salió como mensaje aparte (WhatsApp exige uno). */
const CUERPO_TRAS_EL_TEXTO = "Mira las opciones:";

/**
 * Manda el carrusel con los modelos que el texto nombró. Devuelve el id del mensaje, o null si no se pudo.
 * Con `textoAparte` la respuesta sale primero como texto (WhatsApp tarda en entregar las tarjetas porque baja
 * las fotos) y el id devuelto es el del texto: una vez enviado, ya no se devuelve null.
 */
export async function enviarCarrusel(
  ctx: ContextoComercio,
  texto: string,
  modelos: Modelo[],
  vistos: Record<string, any>[],
  textoAparte = false,
): Promise<string | null> {
  if (ctx.prueba || modelos.length < 2) return null;
  const cliente = ctx.cliente;
  const waId = ctx.conversacion.wa_id;
  let idTexto: string | null = null;
  try {
    const { data, error } = await db().from("lr_agente_productos")
      .select("id, nombre, fotos, activo")
      .eq("tenant_id", cliente.tenantId).is("archivado_at", null).in("id", modelos.map((m) => m.id));
    if (error) throw error;
    const filas = new Map(((data ?? []) as Record<string, any>[]).map((f) => [String(f.id), f]));
    const precios = new Map(vistos.map((p) => [String(p.producto_id), String(p.precio_vigente ?? "")]));
    const tarjetas: { id: string; nombre: string; precio: string; url: string }[] = [];
    for (const m of modelos.slice(0, 10)) {
      const f = filas.get(m.id);
      const ruta = (f?.fotos as string[] | null)?.[0];
      if (!f || !f.activo || !ruta || !ruta.startsWith(cliente.tenantId + "/")) continue;
      const { data: firma } = await db().storage.from(BUCKET).createSignedUrl(ruta, SEGUNDOS_DEL_ENLACE);
      if (firma?.signedUrl) tarjetas.push({ id: m.id, nombre: String(f.nombre), precio: precios.get(m.id) ?? "", url: firma.signedUrl });
    }
    const payload = armarCarrusel(waId, textoAparte ? CUERPO_TRAS_EL_TEXTO : texto, tarjetas);
    if (!payload) return null;
    if (textoAparte) idTexto = (await enviarTexto(cliente, waId, texto)) ?? "";
    const id = await enviarPayload(cliente, payload);
    await anotar("info", "webhook", "catálogo enviado en carrusel", { tarjetas: tarjetas.length }, waId, cliente.tenantId);
    return idTexto ?? id ?? "";
  } catch (e) {
    await anotar("error", "webhook", "no se pudo mandar el carrusel", { error: e instanceof Error ? e.message : String(e) }, waId, cliente.tenantId);
    // Si el texto ya salió no se devuelve null: el que llama lo mandaría otra vez.
    return idTexto;
  }
}
