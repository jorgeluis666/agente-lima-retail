// Nota de voz de un tema: si el cliente nombra una de sus palabras, la nota sale antes de que conteste el
// modelo, una sola vez por conversación y por tema. Sale directo, sin modelo. Si falla, el modelo lo sabe y
// cuenta el contenido por escrito (ver notaDeAudiosParaElModelo).
import { anotar, db } from "./base.ts";
import { enviarMedia, subirMediaAMeta } from "./whatsapp.ts";
import { guardarEstadoIA, guardarMensajePropio, type AudiosDeMomentos, type Tema } from "./datos.ts";
import type { ContextoComercio } from "./comercio.ts";
import { pideCobro, temasActivados } from "../_compartido/modulos.js";
import { audioDeMomentoPendiente, audiosPendientes, rutaDeAudioValida, tipoDeAudio } from "../_compartido/audio.js";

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

  const salida: AudiosDelTurno = { enviados: [], fallidos: [] };
  // Un solo audio por mensaje: dos notas seguidas abruman. El otro tema queda pendiente para otro mensaje.
  const tema = pendientes[0];
  const ok = await mandarAudio(ctx, tema.audio_ruta, tema.nombre, tema.id, estado);
  (ok ? salida.enviados : salida.fallidos).push(tema.nombre);
  ctx.audiosTurno = salida;
}

/** Sube el audio a Meta y lo manda. Apunta `clave` en el estado apenas sale, para que no se repita. */
async function mandarAudio(
  ctx: ContextoComercio,
  ruta: string | null | undefined,
  nombre: string,
  clave: string,
  estado: Record<string, any>,
): Promise<boolean> {
  const cliente = ctx.cliente;
  const waId = ctx.conversacion.wa_id;
  const enviados: string[] = Array.isArray(estado.audios_enviados) ? estado.audios_enviados : [];
  try {
    if (!rutaDeAudioValida(ruta, cliente.tenantId)) throw new Error("ruta de audio no válida");
    const { data: archivo, error } = await db().storage.from(BUCKET_AUDIOS).download(ruta!);
    if (error || !archivo) throw error ?? new Error("audio no disponible");
    if (archivo.size > TOPE_BYTES) throw new Error("el audio pesa más de 4 MB");
    const bytes = new Uint8Array(await archivo.arrayBuffer());
    const mime = tipoDeAudio(bytes);
    if (!mime) throw new Error("el archivo no es un audio que WhatsApp acepte (ogg con Opus, m4a, mp3, aac o amr)");
    const extension = mime === "audio/ogg" ? "ogg" : mime === "audio/mp4" ? "m4a" : mime === "audio/mpeg" ? "mp3" : mime === "audio/aac" ? "aac" : "amr";
    const mediaId = await subirMediaAMeta(cliente, bytes, mime, "nota." + extension);
    const wamid = await enviarMedia(cliente, waId, "audio", mediaId);
    await guardarMensajePropio(cliente, waId, `(nota de voz) ${nombre}`, "asistente", wamid);
    // Se apunta ya, no al final del turno: si algo falla después, la nota no se repite.
    estado.audios_enviados = [...enviados, clave];
    await guardarEstadoIA(cliente, waId, { ...estado, at: new Date().toISOString() });
    await anotar("info", "webhook", "nota de voz enviada", { tema: nombre, mime, bytes: bytes.length }, waId, cliente.tenantId);
    return true;
  } catch (e) {
    await anotar("error", "webhook", "no se pudo enviar la nota de voz", {
      tema: nombre, error: e instanceof Error ? e.message : String(e),
    }, waId, cliente.tenantId);
    return false;
  }
}

/**
 * Nota de voz de «Cobro y pago»: sale antes de la respuesta, cuando el cliente habla de pagar, una vez por
 * conversación y solo si en este mensaje no salió ya la de un tema.
 */
export async function enviarAudioDeCobro(
  ctx: ContextoComercio & { audiosMomentos?: AudiosDeMomentos; audiosTurno?: AudiosDelTurno },
  texto: string,
  estado: Record<string, any>,
): Promise<void> {
  if (ctx.prueba || ctx.audiosTurno?.enviados.length || !pideCobro(texto)) return;
  const a = audioDeMomentoPendiente("cobro", ctx.audiosMomentos, estado.audios_enviados);
  if (!a) return;
  const ok = await mandarAudio(ctx, a.ruta, a.nombre, a.clave, estado);
  const previo = ctx.audiosTurno ?? { enviados: [], fallidos: [] };
  ctx.audiosTurno = ok ? { ...previo, enviados: [...previo.enviados, a.nombre] } : { ...previo, fallidos: [...previo.fallidos, a.nombre] };
}

/**
 * Nota de voz de «Productos y venta»: sale DESPUÉS de la primera respuesta en que se mostraron productos
 * (los productos se buscan mientras el agente contesta, no antes), una vez por conversación. Si en este
 * mensaje ya salió otra nota, espera al siguiente. Devuelve true si la mandó.
 */
export async function enviarAudioDeProductos(
  ctx: ContextoComercio & { audiosMomentos?: AudiosDeMomentos; audiosTurno?: AudiosDelTurno },
  estado: Record<string, any>,
): Promise<boolean> {
  if (ctx.prueba || ctx.audiosTurno?.enviados.length) return false;
  const a = audioDeMomentoPendiente("catalogo", ctx.audiosMomentos, estado.audios_enviados);
  if (!a) return false;
  return await mandarAudio(ctx, a.ruta, a.nombre, a.clave, estado);
}
