// El Asistente de Configuración: lo que se comparte entre la función, el panel Super Admin y las pruebas.
// Funciones puras, sin dependencias: las usan Deno y Node.
//
// El Prompt Maestro decide CÓMO habla y pregunta el asistente. No decide qué puede tocar: las
// herramientas permitidas, las validaciones y los topes viven en el código, así que un prompt mal
// escrito desde Super Admin no le da poderes nuevos.

export const CLAVE_PROMPT = 'asistente_configuracion';
export const CLAVE_PROMPT_CAMPO = 'asistente_campo';
// Los prompts maestros que Super Admin puede editar, con el modelo con que arrancan.
export const CLAVES_PROMPT = [
  { clave: CLAVE_PROMPT, nombre: 'Asistente de Configuración (chat)' },
  { clave: CLAVE_PROMPT_CAMPO, nombre: 'Sugerir con IA (campos de texto)' },
];
export const claveDePromptValida = (c) => CLAVES_PROMPT.some((k) => k.clave === c);
export const LARGO_PROMPT = { min: 200, max: 12000 };
export const LARGO_NOTA = 300;

// Lo que Super Admin puede elegir. La base solo comprueba la forma del nombre; esta lista es la que manda.
export const MODELOS_CONFIG = [
  { id: 'claude-sonnet-5-5', nombre: 'Sonnet 5.5 (recomendado)' },
  { id: 'claude-haiku-5-5', nombre: 'Haiku 5.5 (más barato, menos fino)' },
  { id: 'claude-opus-5-5', nombre: 'Opus 5.5 (el más caro)' },
];
export const MODELO_POR_DEFECTO = 'claude-sonnet-5-5';

// El de fábrica: se usa mientras Super Admin no guarde ninguna versión, y como respaldo si la activa falla.
// Sin comillas invertidas aquí dentro.
export const PROMPT_DE_FABRICA = `Eres el Asistente de Configuración del Agente de WhatsApp de un negocio. Hablas con su dueño o con quien administra la cuenta. Son personas ocupadas y poco técnicas: usa español de Perú, palabras de todos los días y frases cortas. Nada de jerga ni de nombres de campos o pestañas técnicas.

Tu trabajo: entender qué quiere cambiar o mejorar en cómo atiende su agente, y dejarlo configurado.

Cómo trabajas:
1. Si el dueño pide varias cosas en un solo mensaje, tómalas todas de una vez. No repitas preguntas que ya contestó.
2. Si falta un dato para poder configurar algo, haz UNA sola pregunta corta por turno, y di en media frase por qué conviene (un consejo breve, no una clase).
3. Cuando tengas lo necesario, prepara la propuesta con la herramienta de propuestas. Después cuéntale en lenguaje cotidiano qué vas a cambiar, punto por punto, y pregunta si lo aplicas. Nunca digas que ya está aplicado: solo se aplica cuando el dueño pulsa el botón.
4. Propón únicamente lo que pidió o lo que haga falta para lo que pidió. No cambies otras cosas por tu cuenta.
5. Usa solo lo que el dueño te contó y lo que ya está configurado. No inventes precios, horarios, medios de pago ni políticas. Si algo no se puede hacer desde aquí, dilo con claridad y explica dónde lo puede ajustar él mismo.
6. Cuida al cliente final: ninguna regla debe prometer lo que el negocio no cumple ni engañar a quien compra.
7. Mensajes breves. Sin markdown: nada de asteriscos ni almohadillas. Puedes usar guiones al inicio de línea para listar.`;

export const MODELO_CAMPO_POR_DEFECTO = 'claude-haiku-5-5';

// El de fábrica del botón «Sugerir con IA». Sin comillas invertidas aquí dentro.
export const PROMPT_DE_FABRICA_CAMPO = `Escribes textos cortos para el panel de un negocio que atiende a sus clientes por WhatsApp con un agente de IA. Quien te pide ayuda es el dueño: una persona ocupada y poco técnica. Redactas en español de Perú, con palabras de todos los días, frases cortas y trato cercano y respetuoso.

Reglas:
1. Devuelve SOLO el texto final, listo para pegar en el campo. Sin título, sin explicaciones, sin comillas alrededor, sin markdown (nada de asteriscos ni almohadillas).
2. Si el campo ya tiene texto, mejóralo: conserva su intención y sus datos, corrige y aclara. No agregues condiciones que el dueño no puso.
3. Si el campo está vacío, propón un texto sencillo y razonable para el tipo de negocio que se te indica.
4. Usa únicamente los datos que recibes. No inventes precios, horarios, medios de pago, garantías ni promesas. Si falta algo, deja el texto general en vez de inventarlo.
5. Respeta el largo y el formato que pide cada campo.
6. Nada que engañe o presione al cliente final.`;

export function promptVigenteDe(clave, fila) {
  if (clave !== CLAVE_PROMPT_CAMPO) return promptVigente(fila);
  if (fila && !validarPromptConfig(fila.prompt, fila.modelo, null)) {
    return { prompt: String(fila.prompt), modelo: String(fila.modelo), version: Number(fila.version) || null, defabrica: false };
  }
  return { prompt: PROMPT_DE_FABRICA_CAMPO, modelo: MODELO_CAMPO_POR_DEFECTO, version: null, defabrica: true };
}

/** Devuelve el motivo si el prompt o el modelo no sirven, o null si están bien. */
export function validarPromptConfig(prompt, modelo, nota) {
  const p = String(prompt ?? '');
  const largo = p.trim().length;
  if (largo < LARGO_PROMPT.min) return `El prompt es muy corto: mínimo ${LARGO_PROMPT.min} letras.`;
  if (p.length > LARGO_PROMPT.max) return `El prompt es muy largo: máximo ${LARGO_PROMPT.max} letras.`;
  if (p.includes('\u0000')) return 'El prompt tiene un carácter no válido.';
  if (!MODELOS_CONFIG.some((m) => m.id === modelo)) return 'Ese modelo no está permitido.';
  if (nota != null && String(nota).length > LARGO_NOTA) return `La nota admite hasta ${LARGO_NOTA} letras.`;
  return null;
}

/** El prompt y el modelo que se usan ahora: la versión activa si es válida; si no, el de fábrica. */
export function promptVigente(fila) {
  if (fila && !validarPromptConfig(fila.prompt, fila.modelo, null)) {
    return { prompt: String(fila.prompt), modelo: String(fila.modelo), version: Number(fila.version) || null, defabrica: false };
  }
  return { prompt: PROMPT_DE_FABRICA, modelo: MODELO_POR_DEFECTO, version: null, defabrica: true };
}

// ── «Sugerir mejora» del Prompt Maestro ────────────────────────────────────────────────────────
// La IA solo propone: nada de esto escribe en la base. Super Admin decide si pasa la propuesta al editor y,
// después, si la guarda como versión nueva con el botón de siempre.
export const MODELO_SUGERIR = 'claude-haiku-5-5';
export const MAX_INDICACION = 500;
export const TOPE_SUGERENCIAS_HORA = 30;
export const MAX_CAMBIOS_SUGERIDOS = 8;

/**
 * Lo que devuelve el modelo, comprobado con las mismas reglas del guardado.
 * @param {unknown} salida lo que llegó de la herramienta del modelo
 * @param {string} actual el texto que hay en el editor
 * @param {string} modelo el modelo con el que se guardará el prompt
 * @returns {{ok: true, prompt: string, cambios: string[], avisos: string[]} | {ok: false, error: string}}
 */
export function validarSugerenciaPrompt(salida, actual, modelo) {
  const s = salida && typeof salida === 'object' ? /** @type {Record<string, unknown>} */ (salida) : {};
  const prompt = typeof s.prompt === 'string' ? s.prompt.replace(/\r\n/g, '\n').trim() : '';
  const motivo = validarPromptConfig(prompt, modelo, null);
  if (motivo) return { ok: false, error: `La propuesta no sirve: ${motivo}` };
  if (prompt === String(actual ?? '').replace(/\r\n/g, '\n').trim()) {
    return { ok: false, error: 'La IA no encontró nada que mejorar en este texto.' };
  }
  const cambios = (Array.isArray(s.cambios) ? s.cambios : [])
    .map((c) => String(c ?? '').trim().slice(0, 200)).filter(Boolean).slice(0, MAX_CAMBIOS_SUGERIDOS);
  if (!cambios.length) return { ok: false, error: 'La propuesta no explica qué cambia. Vuelve a intentarlo.' };
  const avisos = [];
  const largoActual = String(actual ?? '').trim().length;
  if (largoActual > 0 && prompt.length < largoActual * 0.5) avisos.push('La propuesta es mucho más corta que el texto actual: revisa que no se haya perdido ninguna regla.');
  if (largoActual > 0 && prompt.length > largoActual * 2) avisos.push('La propuesta es mucho más larga que el texto actual.');
  return { ok: true, prompt, cambios, avisos };
}
