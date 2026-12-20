// Nota de voz de un tema: si el cliente nombra una de sus palabras, la nota sale antes de que conteste el
// modelo, una sola vez por conversación y por tema. Sale directo, sin modelo. Si falla, el modelo lo sabe y
// cuenta el contenido por escrito (ver notaDeAudiosParaElModelo).
import { anotar, db } from "./base.ts";
import { enviarMedia, subirMediaAMeta } from "./whatsapp.ts";
import { guardarEstadoIA, guardarMensajePropio, type Tema } from "./datos.ts";
import type { ContextoComercio } from "./comercio.ts";
import { temasActivados } from "../_compartido/modulos.js";
import { audiosPendientes, rutaDeAudioValida, tipoDeAudio } from "../_compartido/audio.js";

const BUCKET_AUDIOS = "audios-agente";
const TOPE_BYTES = 4 * 1024 * 1024;

export type AudiosDelTurno = { enviados: string[]; fallidos: string[] };

/** Manda las notas de voz que correspondan a este mensaje. Anota el resultado en ctx.audiosTurno. */
export async function enviarAudiosDeTemas(
  ctx: ContextoComercio & { temas?: Tema[]; audiosTurno?: AudiosDelTurno },
  texto: string,
  estado: Record<string, any>,
): Promise<void> {
  if (ctx.prueba) return;
  const activos = temasActivados([texto], ctx.temas ?? []) as Tema[];
  const enviados: string[] = Array.isArray(estado.audios_enviados) ? estado.audios_enviados : [];
  const pendientes = audiosPendientes(activos, enviados) as Tema[];
  if (!pendientes.length) return;

  const cliente = ctx.cliente;
  const waId = ctx.conversacion.wa_id;
  const salida: AudiosDelTurno = { enviados: [], fallidos: [] };
  // Un solo audio por mensaje: dos notas seguidas abruman. El otro tema queda pendiente para otro mensaje.
  const tema = pendientes[0];
  try {
    if (!rutaDeAudioValida(tema.audio_ruta, cliente.tenantId)) throw new Error("ruta de audio no válida");
    const { data: archivo, error } = await db().storage.from(BUCKET_AUDIOS).download(tema.audio_ruta!);
    if (error || !archivo) throw error ?? new Error("audio no disponible");
    if (archivo.size > TOPE_BYTES) throw new Error("el audio pesa más de 4 MB");
    const bytes = new Uint8Array(await archivo.arrayBuffer());
    const mime = tipoDeAudio(bytes);
    if (!mime) throw new Error("el archivo no es un audio que WhatsApp acepte (ogg con Opus, m4a, mp3, aac o amr)");
    const extension = mime === "audio/ogg" ? "ogg" : mime === "audio/mp4" ? "m4a" : mime === "audio/mpeg" ? "mp3" : mime === "audio/aac" ? "aac" : "amr";
    const mediaId = await subirMediaAMeta(cliente, bytes, mime, "nota." + extension);
    const wamid = await enviarMedia(cliente, waId, "audio", mediaId);
    await guardarMensajePropio(cliente, waId, `(nota de voz) ${tema.nombre}`, "asistente", wamid);
    salida.enviados.push(tema.nombre);
    // Se apunta ya, no al final del turno: si algo falla después, la nota no se repite.
    estado.audios_enviados = [...enviados, tema.id];
    await guardarEstadoIA(cliente, waId, { ...estado, at: new Date().toISOString() });
    await anotar("info", "webhook", "nota de voz enviada", { tema: tema.nombre, mime, bytes: bytes.length }, waId, cliente.tenantId);
  } catch (e) {
    salida.fallidos.push(tema.nombre);
    await anotar("error", "webhook", "no se pudo enviar la nota de voz", {
      tema: tema.nombre, error: e instanceof Error ? e.message : String(e),
    }, waId, cliente.tenantId);
  }
  ctx.audiosTurno = salida;
}
