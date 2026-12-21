// Notas de voz por tema. Funciones puras, sin dependencias: las usan Deno y Node.

/**
 * Qué formato es, mirando los primeros bytes. Devuelve el tipo que WhatsApp acepta para audio, o null.
 * Un .ogg que no sea Opus (por ejemplo Vorbis) se rechaza: WhatsApp no lo reproduce.
 */
export function tipoDeAudio(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(0);
  if (b.length < 12) return null;
  const texto = (desde, hasta) => String.fromCharCode(...b.slice(desde, hasta));
  if (texto(0, 4) === 'OggS') {
    const cabeza = String.fromCharCode(...b.slice(0, Math.min(b.length, 128)));
    return cabeza.includes('OpusHead') ? 'audio/ogg' : null;
  }
  if (texto(4, 8) === 'ftyp') return 'audio/mp4';
  if (texto(0, 5) === '#!AMR') return 'audio/amr';
  if (texto(0, 3) === 'ID3') return 'audio/mpeg';
  if (b[0] === 0xff && (b[1] & 0xf6) === 0xf0) return 'audio/aac';      // ADTS
  if (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) return 'audio/mpeg';     // marco MP3
  return null;
}

/** La ruta del audio es de este negocio y no sale de su carpeta. */
export function rutaDeAudioValida(ruta, tenantId) {
  const r = String(ruta ?? '');
  const carpeta = (c) => r.startsWith(String(tenantId) + '/' + c + '/');
  return !!tenantId && (carpeta('temas') || carpeta('momentos')) && !r.includes('..') && r.length <= 200;
}

/** Los momentos fijos del agente que pueden llevar nota de voz, con el nombre que se le dice al modelo. */
export const MOMENTOS_CON_AUDIO = { catalogo: 'Productos y venta', cobro: 'Cobro y pago' };

/**
 * ¿Toca mandar el audio de este momento? Una sola vez por conversación: queda apuntado en `enviados` como
 * «momento:cobro». Devuelve { clave, nombre, ruta } o null.
 */
export function audioDeMomentoPendiente(momento, audios, enviados) {
  const a = audios && typeof audios === 'object' ? audios[momento] : null;
  if (!a || !a.ruta || !MOMENTOS_CON_AUDIO[momento]) return null;
  const clave = 'momento:' + momento;
  if (Array.isArray(enviados) && enviados.includes(clave)) return null;
  return { clave, nombre: MOMENTOS_CON_AUDIO[momento], ruta: a.ruta };
}

/** Temas con nota de voz que aún no se mandaron en esta conversación. */
export function audiosPendientes(temasActivos, enviados) {
  const ya = new Set(Array.isArray(enviados) ? enviados : []);
  return (Array.isArray(temasActivos) ? temasActivos : []).filter((t) => t && t.audio_ruta && !ya.has(t.id));
}

/** Lo que se le dice al modelo en este mensaje sobre las notas de voz. Sin audios, nada. */
export function notaDeAudiosParaElModelo(enviados, fallidos) {
  const e = Array.isArray(enviados) ? enviados : [];
  const f = Array.isArray(fallidos) ? fallidos : [];
  const partes = [];
  if (e.length) {
    partes.push(`Ya le enviaste al cliente una nota de voz sobre: ${e.join(', ')}. No la conoces: no repitas ni resumas lo que dice ` +
      'y no digas que se la vas a mandar. Sigue con lo que las reglas de este tema indiquen para después (por ejemplo, mostrar opciones) ' +
      'y con lo que el cliente preguntó.');
  }
  if (f.length) {
    partes.push(`No se pudo enviar la nota de voz de: ${f.join(', ')}. No la menciones. Explica tú, por escrito y con tus palabras, ` +
      'lo que las reglas de ese tema dicen.');
  }
  return partes.join('\n');
}
