// «Formato inteligente»: el modelo propone en qué formato sale la respuesta (texto, botones, lista, carrusel o solo
// la nota de voz, el pin de la tienda o un PDF) según lo que se sabe de WhatsApp en ese momento; el código decide si se puede y arma el mensaje.
// Funciones puras, sin dependencias: las usan Deno y Node.
//
// El modelo NUNCA escribe el payload. Si lo que pide no cabe (un carrusel con una sola foto, botones con el ajuste
// apagado), no se inventa nada: se devuelve `null` y la respuesta sale como hasta ahora.

export const FORMATOS = ["texto", "botones", "lista", "carrusel", "audio_solo", "ubicacion", "documento"];

export const MAX_CRITERIO_FORMATO = 600;

/**
 * Qué mandó el cliente, en palabras que el modelo entiende. Es un dato que Meta da en cada mensaje.
 * @param {{media?: {clase?: string}, botonId?: string, texto?: string}} [datos]
 * @returns {string}
 */
export function tipoDeEntrada({ media, botonId, texto } = {}) {
  if (botonId) return "toco_una_opcion";
  if (media?.clase) {
    return { audio: "nota_de_voz", imagen: "imagen", sticker: "sticker", documento: "documento", video: "video" }[media.clase] || "archivo";
  }
  return String(texto ?? "").trim() ? "texto" : "otro";
}

const DESCRIPCION_ENTRADA = {
  texto: "escribió un mensaje de texto",
  nota_de_voz: "mandó una nota de voz (si escucha audios, puede que prefiera que le contestes también en audio)",
  imagen: "mandó una imagen",
  sticker: "mandó un sticker",
  documento: "mandó un documento",
  video: "mandó un video",
  archivo: "mandó un archivo",
  toco_una_opcion: "tocó un botón o una opción de lista (le gusta elegir tocando)",
  otro: "mandó algo que no es texto",
};

/**
 * Limpia el criterio que escribió el dueño: una sola línea de texto, de largo acotado.
 * @param {unknown} valor
 * @returns {string}
 */
export function criterioLimpio(valor) {
  return String(valor ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_CRITERIO_FORMATO);
}

/**
 * El bloque que ve el modelo con los datos de WhatsApp disponibles para este turno.
 * @param {{tipoEntrada?:string, desdeAnuncio?:boolean, usadosAntes?:string[], usarBotones?:boolean, audioYaEnviado?:boolean, criterio?:string, ubicacion?:boolean, documentos?:{nombre:string, cuando?:string}[]}} [d]
 * @returns {string}
 */
export function bloqueDeFormato(d = {}) {
  const lineas = [
    "# Formato de la respuesta",
    "Además de escribir la respuesta, decide en qué FORMATO sale por WhatsApp. Antes de dar tu texto final, llama UNA vez a elegir_formato.",
    `- El cliente ${DESCRIPCION_ENTRADA[d.tipoEntrada] || DESCRIPCION_ENTRADA.otro}.`,
  ];
  if (d.desdeAnuncio) lineas.push("- Llegó desde un anuncio de WhatsApp: probablemente está comparando; lo visual (carrusel) ayuda.");
  if (Array.isArray(d.usadosAntes) && d.usadosAntes.length) {
    lineas.push(`- Formatos que ya usaste en esta conversación (del más antiguo al último): ${d.usadosAntes.join(", ")}. No repitas el mismo si no aporta.`);
  }
  if (d.audioYaEnviado) lineas.push("- En este turno ya salió una nota de voz grabada por el negocio sobre lo que preguntó.");
  lineas.push("Formatos:");
  lineas.push("- texto: lo normal. Úsalo para explicar, aclarar o cuando no hay nada que elegir.");
  if (d.usarBotones !== false) {
    lineas.push("- botones: 2 o 3 modelos que nombras en tu respuesta y que el cliente puede tocar para ver su foto.");
    lineas.push("- lista: de 4 a 10 modelos que nombras en tu respuesta.");
    lineas.push("- carrusel: 2 o más modelos que nombras, con foto y precio, uno por tarjeta. Es el más visual.");
  }
  if (d.audioYaEnviado) lineas.push("- audio_solo: solo la nota de voz que ya salió, sin texto. Úsalo solo si esa nota ya responde todo.");
  if (d.ubicacion) lineas.push("- ubicacion: tu texto y, a continuación, el pin de la tienda en el mapa. Úsalo cuando preguntan dónde están o cómo llegar.");
  const docs = (Array.isArray(d.documentos) ? d.documentos : []).filter((x) => x && x.nombre);
  if (docs.length) {
    lineas.push("- documento: tu texto y, a continuación, un PDF del negocio. Pásalo en el campo «documento», con el nombre EXACTO. Disponibles:");
    for (const x of docs) lineas.push(`    · «${x.nombre}»${x.cuando ? ` — ${x.cuando}` : ""}`);
  }
  lineas.push(
    "Solo cuentan los modelos que nombras en tu texto y que encontraste en el catálogo. Si dudas, texto. " +
      "No menciones el formato al cliente.",
  );
  const criterio = criterioLimpio(d.criterio);
  if (criterio) lineas.push(`Criterio del dueño del negocio: ${criterio}`);
  return lineas.join("\n");
}

/**
 * ¿Se puede el formato pedido con lo que hay? Devuelve el formato a aplicar, o `null` para que todo salga como
 * hasta ahora (la regla automática de siempre).
 * @param {unknown} pedido
 * @param {{usarBotones?:boolean, modelos?:number, audioYaEnviado?:boolean, linkDePago?:boolean, ubicacion?:boolean, documentos?:string[], documento?:string}} hay
 * @returns {{formato:string|null, cambio:boolean, motivo:string, documento?:string}}
 */
export function resolverFormato(pedido, hay = {}) {
  const n = Math.max(0, Math.trunc(Number(hay.modelos) || 0));
  if (!FORMATOS.includes(pedido)) return { formato: null, cambio: false, motivo: "sin_pedido" };
  // El botón «Pagar ahora» va siempre: sin él el cliente no puede pagar.
  if (hay.linkDePago) return { formato: null, cambio: pedido !== "texto", motivo: "hay_link_de_pago" };
  if (pedido === "texto") return { formato: "texto", cambio: false, motivo: "ok" };
  if (pedido === "audio_solo") {
    return hay.audioYaEnviado ? { formato: "audio_solo", cambio: false, motivo: "ok" } : { formato: null, cambio: true, motivo: "no_salio_audio" };
  }
  // La ubicación y el documento van después del texto: no dependen de los botones ni de cuántos modelos se nombraron.
  if (pedido === "ubicacion") {
    return hay.ubicacion ? { formato: "ubicacion", cambio: false, motivo: "ok" } : { formato: "texto", cambio: true, motivo: "sin_ubicacion" };
  }
  if (pedido === "documento") {
    const buscado = String(hay.documento ?? "").trim().toLowerCase();
    const nombre = (hay.documentos ?? []).find((n) => String(n).trim().toLowerCase() === buscado);
    return nombre ? { formato: "documento", cambio: false, motivo: "ok", documento: nombre } : { formato: "texto", cambio: true, motivo: "documento_no_existe" };
  }
  if (hay.usarBotones === false) return { formato: "texto", cambio: true, motivo: "botones_apagados" };
  if (n < 2) return { formato: "texto", cambio: true, motivo: "faltan_modelos" };
  if (pedido === "carrusel") return { formato: "carrusel", cambio: false, motivo: "ok" };
  if (pedido === "botones") {
    return n <= 3 ? { formato: "botones", cambio: false, motivo: "ok" } : { formato: "lista", cambio: true, motivo: "son_mas_de_3" };
  }
  // lista
  return { formato: "lista", cambio: false, motivo: "ok" };
}

/**
 * Los formatos que ya salieron, para decírselos al modelo: se guardan los últimos 5.
 * @param {unknown} usados
 * @param {string | null} formato
 * @returns {string[]}
 */
export function sumarFormato(usados, formato) {
  const lista = Array.isArray(usados) ? usados.filter((f) => typeof f === "string") : [];
  if (formato) lista.push(formato);
  return lista.slice(-5);
}
