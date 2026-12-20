// El nombre del cliente. Con el interruptor «Pedir el nombre primero», la primera respuesta de una
// conversación nueva es solo la pregunta; el nombre que conteste se guarda y desde ahí se le llama así.
// Funciones puras, sin dependencias: las usan Deno y Node.

export const PREGUNTA_POR_DEFECTO = "¡Hola! ¿Cómo estás? ¿Cuál es tu nombre para ayudarte mejor?";
const MAX_NOMBRE = 30;
// Respuestas que no son un nombre aunque el modelo las pase por tal.
const NO_ES_NOMBRE = new Set(["hola", "holaa", "buenas", "buenos", "buen", "dia", "dias", "tardes", "noches", "si", "no", "ok", "gracias", "hey"]);

/**
 * Deja un nombre de pila limpio: solo letras, sin emojis ni números, hasta 3 palabras y 30 caracteres,
 * cada una con su inicial en mayúscula. Devuelve "" si lo que llegó no puede ser un nombre.
 */
export function limpiarNombre(valor) {
  const palabras = String(valor ?? "").normalize("NFC")
    .replace(/^\s*(?:hola[\s,!.]*)?(?:soy|me llamo|mi nombre es|con)\s+/i, "")
    .replace(/[^\p{L}\s'’-]/gu, " ").split(/\s+/).filter(Boolean).slice(0, 3);
  if (!palabras.length) return "";
  const limpio = palabras
    .map((p) => p.toLowerCase().replace(/^./u, (c) => c.toUpperCase()))
    .join(" ").slice(0, MAX_NOMBRE).trim();
  const solo = limpio.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  if (solo.replace(/[^a-zñ]/g, "").length < 2) return "";
  if (solo.split(/\s+/).every((p) => NO_ES_NOMBRE.has(p))) return "";
  return limpio;
}

/** La frase con la que el negocio pregunta el nombre; si no escribió una, la genérica. */
export function preguntaDeNombre(texto) {
  const t = String(texto ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  return t || PREGUNTA_POR_DEFECTO;
}

/**
 * ¿Toca preguntar el nombre ahora? Solo con el interruptor encendido, sin nombre guardado, sin haberlo
 * preguntado ya y en una conversación donde el agente todavía no ha contestado nada: así encender el
 * interruptor no interrumpe a quien ya estaba hablando.
 */
export function debePreguntarNombre({activo, nombre, preguntado, hayRespuestasPrevias}) {
  return activo === true && !nombre && preguntado !== true && !hayRespuestasPrevias;
}
