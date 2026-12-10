// Los archivos de la bandeja de WhatsApp: guardarlos y volver a enseñarlos.
//
// Viven en el bucket privado «wa-media» de Supabase Storage (migración 20261207120000). Privado y
// sin políticas: solo la clave de servicio escribe y lee, y la bandeja ve los archivos por URL
// firmadas que caducan. Nada de bucket público, que sería publicar las conversaciones de los
// clientes en un sitio que cualquiera puede leer con la clave anónima.
//
// En la tabla de mensajes no se guarda ninguna URL, solo la ruta: una URL firmada caduca y
// guardarla sería guardar basura que mañana da 400.
import { anotar, db } from "./base.ts";

export const BUCKET = "wa-media";

// El mismo tope que aplica el webhook al bajar de Meta, repetido aquí porque este camino también
// lo recorre lo que alguien sube desde la bandeja. El bucket lo exige por su cuenta; esto es para
// poder decir por qué en lugar de soltar el error crudo de Storage.
export const MEDIA_MAX = 4 * 1024 * 1024;

export type Clase = "imagen" | "sticker" | "audio" | "video" | "documento" | "otro";

// De qué tipo es, visto desde WhatsApp. Es lo que decide el type del mensaje al enviar y cómo se
// pinta en el hilo; el mime manda, no la extensión del nombre, que miente a menudo.
export function claseDeMime(mime: string, nombre = ""): Clase {
  const limpio = (mime || "").toLowerCase().split(";")[0].trim();
  if (limpio === "image/webp") return "sticker";
  if (limpio.startsWith("image/")) return "imagen";
  if (limpio.startsWith("audio/")) return "audio";
  if (limpio.startsWith("video/")) return "video";
  if (limpio) return "documento";
  return /\.(jpe?g|png|gif)$/i.test(nombre) ? "imagen" : "documento";
}

// La extensión con la que se guarda. Importa poco para nosotros —el mime va en la tabla— pero
// mucho para quien descargue el archivo desde la bandeja y lo quiera abrir.
const EXTENSIONES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
  "audio/ogg": "ogg",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/amr": "amr",
  "audio/aac": "aac",
  "video/mp4": "mp4",
  "video/3gpp": "3gp",
  "application/pdf": "pdf",
};

export function extensionDe(mime: string, nombre = ""): string {
  const limpio = (mime || "").toLowerCase().split(";")[0].trim();
  if (EXTENSIONES[limpio]) return EXTENSIONES[limpio];
  const delNombre = (nombre.match(/\.([a-z0-9]{1,8})$/i)?.[1] || "").toLowerCase();
  return delNombre || "bin";
}

// Un nombre de archivo que se pueda escribir en un bucket y leer en una descarga. Storage no
// acepta cualquier cosa en la ruta y los nombres que llegan de un celular traen de todo.
export function nombreLimpio(nombre: string): string {
  return (nombre || "")
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Za-z0-9._ -]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

// Guardar el archivo. La ruta lleva el número y el mes: así una conversación entera se mira junta
// en el panel de Storage y nada se pisa, porque el id del mensaje de WhatsApp es único.
//
// Devuelve la ruta, o null si no se pudo: un adjunto que no se guarda no puede tumbar la
// conversación, que es lo que de verdad importa.
// La ruta empieza por el cliente, y en LR Suite no. Allí era `<wa_id>/<mes>/<ref>`, que con un solo
// negocio identifica un archivo sin ambigüedad. Aquí no: el mismo consumidor puede escribirle a dos
// negocios distintos, y sus adjuntos acabarían en la misma carpeta. Los nombres no chocarían —la
// referencia es el id del mensaje, que Meta hace único—, pero la carpeta sería compartida, y de una
// carpeta compartida sale tarde o temprano un listado que enseña lo que no toca.
export async function guardarMedia(
  tenantId: string,
  waId: string,
  referencia: string,
  bytes: Uint8Array,
  mime: string,
  nombre = "",
  // De dónde viene: lo que entra por WhatsApp o lo que alguien manda desde la bandeja. Solo
  // cambia cómo se anota el fallo, y leer «webhook» cuando falló una subida a mano despista.
  origen: "webhook" | "panel" = "webhook",
): Promise<string | null> {
  if (!bytes.byteLength || bytes.byteLength > MEDIA_MAX) return null;
  const mes = new Date().toISOString().slice(0, 7);
  const limpia = referencia.replace(/[^A-Za-z0-9_-]/g, "").slice(-40) || crypto.randomUUID();
  const ruta = `${tenantId}/${waId.replace(/\D/g, "")}/${mes}/${limpia}.${extensionDe(mime, nombre)}`;
  const { error } = await db().storage.from(BUCKET).upload(ruta, bytes, {
    contentType: mime || "application/octet-stream",
    upsert: true,
  });
  if (error) {
    await anotar("error", origen, "no se pudo guardar el adjunto", {
      ruta,
      error: error.message,
      // Sin el bucket creado esto falla en todos los mensajes: que el motivo se lea de una vez.
      pista: /not found|bucket/i.test(error.message)
        ? "falta aplicar la migración 20261207120000_agenda_media.sql"
        : undefined,
    }, waId, tenantId);
    return null;
  }
  return ruta;
}

// Las URL con las que la bandeja enseña los archivos. Una hora alcanza de sobra para mirar una
// conversación y deja de valer sola, que es lo que se quiere de un enlace a datos de un cliente.
export async function firmarMedia(
  rutas: string[],
  segundos = 3600,
): Promise<Record<string, string>> {
  const limpias = [...new Set(rutas.map((r) => String(r || "").trim()).filter(Boolean))].slice(0, 120);
  if (!limpias.length) return {};
  const { data, error } = await db().storage.from(BUCKET).createSignedUrls(limpias, segundos);
  if (error) throw new Error(`No se pudieron firmar los adjuntos: ${error.message}`);
  const salida: Record<string, string> = {};
  for (const firma of data ?? []) {
    // createSignedUrls devuelve una entrada por ruta pedida, con su propio error si esa falló.
    if (firma?.path && firma?.signedUrl) salida[firma.path] = firma.signedUrl;
  }
  return salida;
}
