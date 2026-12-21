// Notas de voz a texto.
//
// Claude no oye: la Messages API acepta texto, imágenes y documentos, nada más. Para que el
// asistente pueda contestar una nota de voz hay que convertirla en texto antes, y eso lo hace
// Gemini. Es el único sitio del proyecto que llama a alguien que no sea Anthropic, y hace una sola
// cosa: bytes de audio dentro, palabras fuera. No sabe nada del negocio ni habla con nadie.
//
// Sin GEMINI_API_KEY cargada esto devuelve null y el webhook sigue derivando las notas de voz al
// equipo, exactamente como antes. O sea: desplegar esto no cambia nada hasta que exista la clave.
import { anotar } from "./base.ts";
import { aBase64 } from "./whatsapp.ts";
import { registrarUso } from "./uso.ts";

const PUNTA = "https://generativelanguage.googleapis.com/v1beta/interactions";

// La revisión de la API va fijada: así un cambio de formato al otro lado no nos cambia la forma de
// la respuesta sin avisar.
const REVISION = "2026-05-20";

// gemini-3.5-transcribe está hecho para esto, no es el modelo de conversar. Va por variable de
// entorno porque Google renombra sus modelos a menudo: cambiarlo es tocar un secreto, no desplegar.
const MODELO = () => Deno.env.get("GEMINI_TRANSCRIBE_MODEL") || "gemini-3.5-transcribe";
const CLAVE = () => Deno.env.get("GEMINI_API_KEY") || "";

/** Si está apagado, quien llame sabe que tiene que seguir por el camino de siempre. */
export const hayTranscripcion = () => !!CLAVE();

// El webhook de Meta tiene que contestar deprisa: si la transcripción se atasca, se abandona y la
// nota de voz se deriva al equipo, que es el comportamiento de toda la vida.
const TOPE_MS = 20000;
// El audio va dentro del JSON en base64, y ahí el límite es el tamaño de la petición. Una nota de
// voz de WhatsApp pesa kilobytes; esto es un seguro, no un caso real.
const TOPE_BYTES = 14 * 1024 * 1024;

// Los nombres que un transcriptor genérico destroza y que aquí salen a diario. Hasta mil, pero
// rinde mejor con pocos: solo las marcas y los términos que de verdad se dicen por teléfono.
const VOCABULARIO = [
  "Lima Retail",
  "Royal Baby",
  "Tierra Films",
  "Google Ads",
  "Meta Ads",
  "Instagram",
  "Facebook",
  "WhatsApp",
  "Google Meet",
  "landing",
  "pauta",
  "remarketing",
  "soles",
  "Diego Machuca",
];

// Los modelos de transcripción se inventan frases cuando el audio es silencio o ruido, y suelen ser
// siempre las mismas: los subtítulos con los que se entrenaron. Si sale una de estas, lo que hay es
// ruido y no un mensaje, y contestarla sería contestar a nadie.
const INVENTADAS = [
  "subtitulos realizados por la comunidad de amara org",
  "subtitulado por la comunidad de amara org",
  "mas videos en",
  "gracias por ver el video",
  "suscribete al canal",
  "suscribete",
  "thanks for watching",
  "subtitles by the amara org community",
];

// Sin acentos, sin signos y con un solo espacio entre palabras: así «Subtítulos realizados por la
// comunidad de Amara.org» y «subtitulos realizados por la comunidad de amara org.» son lo mismo.
// Las dos partes de la comparación pasan por aquí, que es el detalle que importa.
const aplanar = (t: string) =>
  t.normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/[^a-z0-9ñ]+/g, " ").trim();

/** Lo que no da para contestar: demasiado corto, o una de las frases inventadas de arriba. */
export function sirveParaContestar(texto: string, corto = false): boolean {
  const limpio = texto.trim();
  // `corto`: el dueño dando una orden («confirmar cuarenta y dos») dice dos palabras y es un mensaje
  // completo. Para un comprador, dos palabras siguen sin dar para contestar.
  if (corto ? limpio.length < 3 : limpio.length < 12) return false;
  if (!corto && limpio.split(/\s+/).filter(Boolean).length < 3) return false;
  const plano = aplanar(limpio);
  return !INVENTADAS.some((f) => {
    const frase = aplanar(f);
    return plano === frase || plano.startsWith(frase);
  });
}

/** El texto está en output_text; en REST crudo puede venir dentro de steps. Se miran los dos. */
function textoDe(datos: unknown): string {
  const d = datos as {
    output_text?: unknown;
    steps?: Array<{ content?: Array<{ text?: unknown }> }>;
  } | null;
  const directo = String(d?.output_text ?? "").trim();
  if (directo) return directo;
  const partes: string[] = [];
  for (const paso of d?.steps ?? []) {
    for (const trozo of paso?.content ?? []) {
      const t = String(trozo?.text ?? "").trim();
      if (t) partes.push(t);
    }
  }
  return partes.join(" ").trim();
}

// ── Lo que cuesta transcribir ──────────────────────────────────────────────
// Esta llamada se paga y hasta ahora no dejaba rastro en ninguna parte. Queda una fila en
// lr_suite_agente_uso, con la conversación y los bytes del audio, por dos razones: para saber lo
// que cuesta UNA conversación —el promedio del mes esconde que una con tres audios cuesta diez
// veces más que una de dos mensajes— y porque lo que no se registre hoy no se recupera mañana.
//
// El costo va en cero A PROPÓSITO, y se pasa explícito: no sabemos lo que Google cobra por este
// modelo, y la tabla de precios es de Anthropic, así que dejar que lo calculara ella pondría el
// precio de Claude a una llamada de Gemini. Con la tarifa real delante, el costo de lo ya
// registrado se saca de los bytes. Mentir hacia arriba en el tablero es peor que contar y avisar.
const TOKENS_CERO = { input_tokens: 0, output_tokens: 0 };

// El consumo que devuelve Google, si lo devuelve. El nombre del campo no está comprobado contra una
// respuesta de verdad, así que se miran las formas habituales y, si no hay ninguna, van ceros: la
// fila vale igual, porque lo que hace calculable el costo son los bytes.
function tokensDe(datos: unknown): { input_tokens: number; output_tokens: number } {
  const d = datos as Record<string, unknown> | null;
  const uso = (d?.usage ?? d?.usage_metadata ?? d?.usageMetadata) as
    | Record<string, unknown>
    | undefined;
  if (!uso) return TOKENS_CERO;
  const num = (...nombres: string[]) => {
    for (const n of nombres) {
      const v = Number(uso[n]);
      if (Number.isFinite(v) && v > 0) return Math.round(v);
    }
    return 0;
  };
  return {
    input_tokens: num("input_tokens", "prompt_token_count", "promptTokenCount"),
    output_tokens: num("output_tokens", "candidates_token_count", "candidatesTokenCount"),
  };
}

async function anotarTranscripcion(datos: unknown, bytes: number, waId: string, tenantId: string, operacion?: string) {
  const tokens = tokensDe(datos);
  await registrarUso("voz", tenantId, {
    modelo: MODELO(),
    llamada: "transcripcion",
    usuario: null,
    waId: waId || null,
    audioBytes: bytes,
    usage: tokens,
    // Con clave, un reintento del mismo dictado no vuelve a descontar Tokens LR (el panel la manda; WhatsApp no).
    ...(operacion ? { operacion } : {}),
    // Sin `costoUsd`: lo calcula costoDe() con la tarifa de Gemini, que desde el 9/12/2026 está en
    // precios.ts. Antes iba un 0 forzado, porque la tabla solo conocía a Anthropic y dejar que
    // cayera en el precio por defecto habría anotado una llamada de Gemini al precio de Sonnet: un
    // cero se ve y una cifra inventada se cree. Ya no hace falta, y además la tabla distingue
    // familias, así que un modelo de Gemini desconocido tampoco se cobra como Claude.
  });
  // Y esta anotación importa más ahora que el costo se calcula: si el consumo llegara en ceros, la
  // fila diría que la llamada fue gratis, que es justo el error que la tabla de precios se cuida de
  // no cometer. Se quita en cuanto se confirme en producción que los tokens llegan.
  if (!tokens.input_tokens && !tokens.output_tokens) {
    const claves = Object.keys((datos as Record<string, unknown>) ?? {}).join(", ");
    await anotar("info", "voz", "el transcriptor no devolvió un consumo que sepamos leer", {
      claves: claves.slice(0, 200),
    }, waId, tenantId);
  }
}

/**
 * Devuelve lo que dice la nota de voz, o null si no se puede o no sirve. Nunca lanza: quien la
 * llama tiene que poder seguir adelante pase lo que pase.
 */
export async function transcribir(
  bytes: Uint8Array,
  mime: string,
  tenantId: string,
  waId = "",
  corto = false,
  operacion?: string,
): Promise<string | null> {
  const clave = CLAVE();
  if (!clave || !bytes.byteLength || bytes.byteLength > TOPE_BYTES) return null;
  // En la Suite aquí se miraba el interruptor del catálogo de «Agentes IA». En el producto ese
  // catálogo no existe —es de la agencia, y apaga para todos a la vez—, así que la nota de voz se
  // transcribe siempre que haya clave. Quien quiera el bot callado tiene `config.bot_activo`, que
  // es por cliente y se mira antes de llegar hasta aquí.

  try {
    const r = await fetch(PUNTA, {
      method: "POST",
      headers: {
        "x-goog-api-key": clave,
        "Content-Type": "application/json",
        "Api-Revision": REVISION,
      },
      // El audio va en línea, en base64, dentro de la misma petición: una sola llamada. Subirlo
      // antes por la Files API serían dos o tres idas y venidas más, y esto cuelga de un webhook
      // que tiene que contestar deprisa.
      body: JSON.stringify({
        model: MODELO(),
        input: [{
          type: "audio",
          data: aBase64(bytes),
          mime_type: mime || "audio/ogg",
        }],
        generation_config: {
          transcription_config: {
            // Español de Perú. Decirle el idioma le ahorra adivinarlo y mejora con audios cortos.
            language_codes: ["es-PE"],
            custom_vocabulary: VOCABULARIO,
            // «smart» quita las muletillas, resuelve las correcciones habladas («el martes, no,
            // mejor el miércoles») y puntúa. Lo que llega al asistente se parece a un mensaje
            // escrito, que es lo que sabe leer.
            mode: "smart",
          },
        },
      }),
      signal: AbortSignal.timeout(TOPE_MS),
    });
    if (!r.ok) {
      await anotar("error", "voz", "el transcriptor respondió mal", {
        codigo: r.status,
        detalle: (await r.text()).slice(0, 300),
      }, waId, tenantId);
      return null;
    }

    const respuesta = await r.json().catch(() => null);
    // Se anota antes de mirar si el texto sirve: el dinero se gastó igual. Una nota de voz que sale
    // ruido cuesta lo mismo que una que se contesta, y el tope tiene que contarla.
    await anotarTranscripcion(respuesta, bytes.byteLength, waId, tenantId, operacion);

    const texto = textoDe(respuesta);
    if (!sirveParaContestar(texto, corto)) {
      await anotar("info", "voz", "la nota de voz no da para contestar", {
        largo: texto.length,
      }, waId, tenantId);
      return null;
    }
    return texto;
  } catch (e) {
    await anotar("error", "voz", "no se pudo transcribir la nota de voz", {
      error: String(e),
    }, waId, tenantId);
    return null;
  }
}
