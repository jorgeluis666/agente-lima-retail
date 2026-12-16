// Vincular el WhatsApp personal del dueño con «Mi negocio». Código puro, sin red ni base.
//
// El flujo: el dueño, con su sesión del panel, pide un código; el panel se lo muestra; él lo escribe
// desde su WhatsApp al número administrativo. Quien lo escribe queda vinculado a SU negocio. Que el
// código se entregue por la sesión del panel (y no por un canal que cualquiera pueda reenviar) es lo
// que prueba que quien lo escribe es quien lo pidió.

// Seis dígitos, con el generador criptográfico: nada de Math.random para un código de acceso.
export function generarCodigo() {
  const n = new Uint32Array(1);
  let v;
  do { crypto.getRandomValues(n); v = n[0]; } while (v >= 4294000000); // sin sesgo hacia los primeros
  return String(v % 1000000).padStart(6, "0");
}

// El código no se guarda: se guarda su HMAC con una clave que solo tiene el servidor. Con solo
// 10^6 combinaciones, un hash simple se revertiría en un segundo.
export async function hashDelCodigo(codigo, clave) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(String(clave)), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const firma = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode("lr-admin-otp:" + String(codigo)));
  return [...new Uint8Array(firma)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ¿Este mensaje es un código? Solo seis dígitos, solos o con «código». Nada más: una frase que
// contenga un número no cuenta.
export function leerCodigo(texto) {
  const m = String(texto ?? "").trim().match(/^(?:c[oó]digo\s*[:\-]?\s*)?(\d{3})[\s\-]?(\d{3})$/i);
  return m ? m[1] + m[2] : null;
}

// Las órdenes que se entienden sin pasar por el modelo.
export function leerComandoSesion(texto) {
  const t = String(texto ?? "").trim().toLowerCase().replace(/[.!¡]+/g, "");
  if (/^(cerrar sesi[oó]n|salir|desvincular|desvincular mi whatsapp)$/.test(t)) return "cerrar";
  return null;
}

// «51937409733» → «+51 9•• ••• 733». Para mostrar en el panel sin enseñar el número entero.
export function enmascarar(waId) {
  const d = String(waId ?? "").replace(/\D/g, "");
  if (d.length < 8) return "•••";
  return "+" + d.slice(0, 2) + " " + d.slice(2, 3) + "•• ••• " + d.slice(-3);
}

export const TEXTOS = {
  sinVinculo: "Hola. Este número es el asistente privado de «Mi negocio». Para usarlo, entra a tu panel en agente.limaretail.com, abre «Mi negocio», toca «Vincular mi WhatsApp» y escríbeme aquí el código de 6 números que te mostrará.",
  vinculado: (negocio) => `Listo, ya estás vinculado${negocio ? " a " + negocio : ""}. Pregúntame por tus ventas o dime qué quieres hacer. Si quieres salir, escribe «cerrar sesión».`,
  codigoMalo: "Ese código no es válido o ya venció. Pide uno nuevo en tu panel, en «Mi negocio».",
  bloqueado: "Hiciste varios intentos con códigos incorrectos. Espera 15 minutos y pide un código nuevo en tu panel.",
  sinPermiso: "Tu usuario ya no tiene permiso para usar este asistente. Habla con quien administra tu negocio.",
  cerrada: "Listo, cerré tu sesión. Para volver, pide un código nuevo en tu panel.",
  soloTexto: "Solo leo mensajes de texto y notas de voz. Escríbeme o mándame una nota de voz con lo que necesitas.",
  sinVoz: "Todavía no puedo escuchar notas de voz. Escríbeme lo que necesitas.",
  noEntendi: "No logré entender la nota de voz. ¿Me la repites más cerca del micrófono, o me escribes?",
  noPude: "No pude responderte ahora. Inténtalo de nuevo en un momento.",
};
