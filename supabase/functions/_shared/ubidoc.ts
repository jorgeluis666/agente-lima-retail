// Ubicación de la tienda y documentos (PDF): lo que sale DESPUÉS del texto cuando el «Formato inteligente» lo pide.
// El modelo solo elige; aquí se comprueba que el dato sea del negocio y se arma el mensaje. Si algo falla, el texto ya
// salió: el cliente no se queda sin respuesta.
import { anotar, db } from "./base.ts";
import { enviarMedia, enviarPayload, subirMediaAMeta } from "./whatsapp.ts";
import { guardarMensajePropio, type Config } from "./datos.ts";
import type { Cliente } from "./cliente.ts";
import { esPdf, nombreDeArchivo, rutaDeDocumentoValida, TOPE_DOC_BYTES } from "../_compartido/ubidoc.js";

const BUCKET_DOCUMENTOS = "documentos-agente";

/** El pin de la tienda. Devuelve si salió. */
export async function enviarUbicacionDeTienda(cliente: Cliente, waId: string, config: Config): Promise<boolean> {
  const u = config.ubicacion;
  if (!u) return false;
  try {
    const wamid = await enviarPayload(cliente, {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: waId,
      type: "location",
      location: { latitude: u.lat, longitude: u.lng, ...(u.nombre ? { name: u.nombre } : {}), ...(u.direccion ? { address: u.direccion } : {}) },
    });
    await guardarMensajePropio(cliente, waId, `(ubicación) ${u.nombre || u.direccion || "tienda"}`, "asistente", wamid);
    await anotar("info", "webhook", "ubicación enviada", { nombre: u.nombre }, waId, cliente.tenantId);
    return true;
  } catch (e) {
    await anotar("error", "webhook", "no se pudo enviar la ubicación", { error: e instanceof Error ? e.message : String(e) }, waId, cliente.tenantId);
    return false;
  }
}

/** Un PDF del negocio, por su nombre exacto. Devuelve si salió. */
export async function enviarDocumentoDelNegocio(cliente: Cliente, waId: string, config: Config, nombre: string): Promise<boolean> {
  const doc = (config.documentos ?? []).find((d) => d.nombre.trim().toLowerCase() === nombre.trim().toLowerCase());
  if (!doc) return false;
  try {
    if (!rutaDeDocumentoValida(doc.ruta, cliente.tenantId)) throw new Error("ruta de documento no válida");
    const { data: archivo, error } = await db().storage.from(BUCKET_DOCUMENTOS).download(doc.ruta);
    if (error || !archivo) throw error ?? new Error("documento no disponible");
    if (archivo.size > TOPE_DOC_BYTES) throw new Error("el documento pesa más de 5 MB");
    const bytes = new Uint8Array(await archivo.arrayBuffer());
    if (!esPdf(bytes)) throw new Error("el archivo no es un PDF");
    const archivoNombre = nombreDeArchivo(doc.nombre);
    const mediaId = await subirMediaAMeta(cliente, bytes, "application/pdf", archivoNombre);
    const wamid = await enviarMedia(cliente, waId, "documento", mediaId, doc.nombre, archivoNombre);
    await guardarMensajePropio(cliente, waId, `(documento) ${doc.nombre}`, "asistente", wamid);
    await anotar("info", "webhook", "documento enviado", { documento: doc.nombre, bytes: bytes.length }, waId, cliente.tenantId);
    return true;
  } catch (e) {
    await anotar("error", "webhook", "no se pudo enviar el documento", { documento: doc.nombre, error: e instanceof Error ? e.message : String(e) }, waId, cliente.tenantId);
    return false;
  }
}
