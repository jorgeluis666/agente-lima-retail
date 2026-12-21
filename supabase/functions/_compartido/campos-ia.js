// Los campos de texto donde el panel ofrece «✨ Sugerir con IA». La lista es CERRADA: la función solo
// atiende estas claves, con su guía y su largo máximo. Lo que mande el navegador fuera de esta lista se rechaza.
// Sin dependencias: lo usan Deno y Node.

export const CAMPOS_IA = {
  saludo: { etiqueta: 'Saludo', max: 160, guia: 'La primera frase con la que el agente recibe a un cliente nuevo por WhatsApp. Una o dos frases cortas, cálidas, sin emojis en exceso. Puede nombrar al negocio. No prometas nada.' },
  tono: { etiqueta: 'Tono', max: 300, guia: 'Cómo debe sonar el agente: describe en pocas palabras la forma de hablar (por ejemplo cercano, respetuoso, directo). Es una descripción de estilo, no un mensaje al cliente.' },
  servicios: { etiqueta: 'Qué vende o qué ofrece el negocio', max: 500, guia: 'Una descripción breve y concreta de lo que vende o los servicios que presta, para que el agente sepa de qué habla. Solo lo que el dueño ya dijo o lo que consta en los datos; sin precios.' },
  siempre: { etiqueta: 'Lo que el agente siempre debe hacer', max: 500, guia: 'Una lista de reglas cortas, una por línea y sin viñetas, que el agente debe cumplir siempre. Cada línea empieza con un verbo.' },
  nunca: { etiqueta: 'Lo que el agente nunca debe hacer', max: 500, guia: 'Una lista de prohibiciones cortas, una por línea y sin viñetas. Cada línea dice claramente qué no hacer.' },
  respuesta_segura: { etiqueta: 'Qué contesta cuando no sabe', max: 220, guia: 'La frase que dice el agente cuando no tiene la respuesta: reconoce que no lo sabe, no inventa y ofrece pasar con una persona del equipo. Una o dos frases.' },
  derivar: { etiqueta: 'Cuándo pasa la conversación a una persona', max: 400, guia: 'Los casos en que el agente debe dejar de contestar y pasar con una persona (por ejemplo reclamos o pagos). Una lista corta, una situación por línea y sin viñetas.' },
  regla_siempre: { etiqueta: 'Una regla de «Siempre» de un tema', max: 300, guia: 'UNA sola regla, en una sola frase, que el agente debe cumplir siempre cuando el cliente toque este tema. Empieza con un verbo y es concreta. Usa solo lo que el dueño ya dijo; no inventes plazos, montos ni condiciones.' },
  regla_derivar: { etiqueta: 'Una situación en la que la conversación pasa a una persona', max: 300, guia: 'UNA sola situación, en una sola frase, en la que el agente debe dejar de contestar y pasar la conversación a una persona del equipo (por ejemplo un reclamo o un pedido al por mayor). Concreta y reconocible por lo que escribe el cliente. Usa solo lo que el dueño ya dijo.' },
  regla_nunca: { etiqueta: 'Una regla de «Nunca» de un tema', max: 300, guia: 'UNA sola prohibición, en una sola frase, sobre lo que el agente nunca debe hacer cuando el cliente toque este tema. Clara y concreta. No agregues condiciones que el dueño no puso.' },
  tema_palabras: { etiqueta: 'Palabras que activan un tema', max: 200, guia: 'Las palabras con las que un cliente menciona este tema, en UNA sola línea y separadas por comas (de 3 a 8). Usa la raíz corta de cada palabra (por ejemplo «cambi» sirve para cambio y cambiar), en minúsculas y sin tildes obligatorias. Evita palabras que salgan en casi todas las conversaciones, como precio, hola o gracias. No agregues explicaciones ni viñetas: solo las palabras.' },
  criterio: { etiqueta: 'Respuesta del agente a una pregunta frecuente', max: 400, guia: 'La respuesta lista para enviar por WhatsApp a la pregunta que se indica en el contexto. Directa, cálida y breve, sin saludo largo. Usa solo los datos del negocio y lo que el dueño ya escribió; si falta un dato (precio, plazo, dirección), no lo inventes: escribe la respuesta sin ese dato.' },
  cobro_abono: { etiqueta: 'Abono para separar el pedido', max: 200, guia: 'Una frase corta que dice cuánto se adelanta para separar el pedido y cómo. Usa SOLO el monto y el medio que el dueño ya escribió. Si el campo está vacío, redacta la frase sin ningún monto ni medio inventado (por ejemplo: separa tu pedido con un abono y envíanos la captura).' },
  cobro_otros: { etiqueta: 'Otras indicaciones de pago', max: 300, guia: 'Indicaciones breves para el cliente al pagar (por ejemplo, enviar la captura del pago a este chat). No inventes cuentas, números, montos, plazos ni medios de pago: usa solo lo que el dueño ya escribió.' },
  // Los de un producto (Mis Productos): llevan `ficha: true`, así que el servidor lee la ficha del borrador del
  // propio usuario y la pone de contexto. El navegador solo dice de cuál ficha se trata.
  nombre_producto: { ficha: true, etiqueta: 'Nombre comercial del producto', max: 120, guia: 'El nombre con que el agente presenta el producto por WhatsApp: marca, modelo y un rasgo clave si lo hay, en pocas palabras y sin mayúsculas sostenidas. Sin precio. Usa solo lo que consta en la ficha; no inventes modelos, años ni características.' },
  descripcion_producto: { ficha: true, etiqueta: 'Descripción comercial corta del producto', max: 300, guia: 'Una o dos frases para vender el producto por WhatsApp, basadas ÚNICAMENTE en los datos de la ficha (nombre, marca y atributos confirmados). Está prohibido inventar materiales, tecnologías, usos, medidas o beneficios que no aparezcan en la ficha. Con pocos datos, sé breve. Sin precio ni promesas.' },
  entrega_producto: { ficha: true, etiqueta: 'Envío y condiciones del producto', max: 300, guia: 'Cómo se entrega este producto y con qué condiciones. Usa solo lo que el dueño ya escribió o consta en la ficha. No inventes plazos, costos, zonas de reparto ni garantías; si no hay datos, escribe una frase general sin cifras.' },
  motivo_cita: { etiqueta: 'Por qué conviene agendar la cita', max: 220, guia: 'Una frase breve que explica al cliente el beneficio de agendar la cita. Sin exagerar ni prometer resultados.' },
};

export const campoIAValido = (c) => typeof c === 'string' && Object.prototype.hasOwnProperty.call(CAMPOS_IA, c);
export const MAX_VALOR_ACTUAL = 1500;
export const MAX_CONTEXTO_EXTRA = 500;
// Es solo un margen que se aparta antes de llamar al modelo (se libera al terminar): con 3 alternativas la respuesta es más larga.
export const RESERVA_CAMPO = 4000;
export const ALTERNATIVAS = 3;
export const MAX_ETIQUETA = 40;

// Los ajustes rápidos («pastillas») del panel: lista CERRADA, la misma que PASTILLAS_IA de app.js. El navegador manda la
// clave y el servidor pone la instrucción: nada que escriba el navegador llega al modelo como instrucción.
export const AJUSTES_IA = {
  casual: 'Hazlo más casual y cercano, como se habla por chat.',
  formal: 'Hazlo más formal y respetuoso.',
  calido: 'Hazlo más cálido y amable.',
  directo: 'Hazlo más directo: ve al punto.',
  consultivo: 'Hazlo más consultivo: que asesore y pregunte antes de ofrecer.',
  corto: 'Acórtalo: menos palabras, la misma idea.',
  claro: 'Hazlo más claro y fácil de entender, sin cambiar lo que dice.',
  estandar: 'Propón reglas estándar que suelen servir a un negocio como este, usando solo lo que consta en los datos; no inventes montos, plazos ni condiciones.',
  mas: 'Añade más palabras o variantes parecidas, sin quitar las que ya hay.',
  menos: 'Quita las palabras demasiado generales y deja las que identifican bien el tema.',
};
export const ajusteValido = (a) => typeof a === 'string' && Object.prototype.hasOwnProperty.call(AJUSTES_IA, a);

/**
 * Lee las alternativas que devolvió el modelo (JSON {alternativas:[{etiqueta, texto}]}). Cada texto se limpia y se recorta
 * al tope del campo; se quitan las vacías y las repetidas. Si el modelo no devolvió JSON, no se inventa nada: lista vacía.
 * @param {unknown} salida
 * @param {number} max
 * @returns {{etiqueta: string, texto: string}[]}
 */
export function leerAlternativas(salida, max) {
  const crudo = String(salida ?? '');
  const i = crudo.indexOf('{');
  const f = crudo.lastIndexOf('}');
  if (i < 0 || f <= i) return [];
  let datos;
  try { datos = JSON.parse(crudo.slice(i, f + 1)); } catch { return []; }
  const lista = Array.isArray(datos?.alternativas) ? datos.alternativas : [];
  const vistos = new Set();
  const salidaFinal = [];
  for (const a of lista) {
    const texto = limpiarSugerencia(typeof a?.texto === 'string' ? a.texto : '', max);
    if (!texto || vistos.has(texto.toLowerCase())) continue;
    vistos.add(texto.toLowerCase());
    salidaFinal.push({ etiqueta: String(a?.etiqueta ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_ETIQUETA), texto });
    if (salidaFinal.length >= ALTERNATIVAS) break;
  }
  return salidaFinal;
}
export const SOLICITUD_VALIDA = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Deja el texto del modelo listo para el campo: sin markdown ni comillas envolventes, y con el tope del campo. */
export function limpiarSugerencia(texto, max) {
  let t = String(texto ?? '').replace(/\r/g, '').trim();
  t = t.replace(/^```[a-z]*\n?|```$/gi, '').replace(/\*\*|__|^#+\s*/gm, '').replace(/^[-•]\s+/gm, '');
  t = t.replace(/^["“«]\s*([\s\S]*?)\s*["”»]$/, '$1').trim();
  if (t.length > max) {
    const corte = t.slice(0, max);
    const punto = Math.max(corte.lastIndexOf('. '), corte.lastIndexOf('\n'));
    t = punto > max * 0.5 ? corte.slice(0, punto + 1).trim() : corte.trim();
  }
  return t;
}
