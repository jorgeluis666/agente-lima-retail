// Lo que cobran Anthropic y Google.
//
// Vive aparte de uso.ts porque hay funciones que no pueden importar uso.ts: acrm-priorizar tiene su
// propio deno.json sin mapa de importaciones, así que un `@supabase/supabase-js` suelto no le
// resuelve. Este archivo no importa nada, así que lo puede usar cualquiera. Y así la tabla de
// precios sigue siendo una sola: dos copias acabarían diciendo cosas distintas el día que suba
// alguno.
//
// Dólares por millón de tokens. Los de Anthropic, de platform.claude.com/docs/en/about-claude/pricing
// (consultados el 2026-11-11); la escritura de caché es la de 5 minutos, que es la que usa el SDK por
// omisión.
//
// Los de Google, consultados el 2026-12-09 en la página de precios de la API de Gemini —que vive en
// aistudio.google.com/docs/pricing: ai.google.dev/gemini-api/docs/pricing redirige ahí—. Los mismos
// US$2 y US$12 aparecen en OpenRouter, Vercel y llm-stats, y un agregador da US$2,50 de entrada, que
// es el único que discrepa.
//
// **Lo que hay aquí son tarifas publicadas, no la factura.** Sirven para comparar agentes entre sí y
// para ver tendencias; no para cuadrar lo que llega a cobro, que puede traer impuestos, descuentos,
// niveles gratuitos consumidos o precios negociados. El tablero lo dice con esas mismas palabras, y
// conviene que lo siga diciendo: una cifra calculada que se presenta como la factura es peor que no
// tenerla.
export type Precio = { entrada: number; salida: number; cacheLee: number; cacheEscribe: number };

export const PRECIOS: Record<string, Precio> = {
  "claude-sonnet-5-5": { entrada: 2, salida: 10, cacheLee: 0.1, cacheEscribe: 2.5 },
  "claude-sonnet-5": { entrada: 2, salida: 10, cacheLee: 0.2, cacheEscribe: 2.5 },
  "claude-opus-5-6": { entrada: 4, salida: 20, cacheLee: 0.2, cacheEscribe: 5 },
  "claude-opus-4-8": { entrada: 5, salida: 25, cacheLee: 0.5, cacheEscribe: 6.25 },
  "claude-opus-5-5": { entrada: 4, salida: 20, cacheLee: 0.2, cacheEscribe: 5 },
  "claude-opus-5": { entrada: 5, salida: 25, cacheLee: 0.5, cacheEscribe: 6.25 },
  "claude-haiku-5-5": { entrada: 0.1, salida: 0.5, cacheLee: 0.01, cacheEscribe: 0.125 },

  // Gemini, para las notas de voz (`_shared/voz.ts`). Aquí la «entrada» son tokens de audio, no de
  // texto: Google cobra el audio por tokens derivados de la duración, y su propia estimación son 25
  // tokens por segundo. Sirve para leer la cifra: 1.500 tokens por minuto a US$2 el millón son los
  // US$0,003 por minuto que publica la misma página.
  //
  // Los de caché van igual que la entrada a propósito. La página no publica precio de caché para
  // estos modelos y Gemini no devuelve los campos de caché de Anthropic, así que en la práctica
  // llegan en cero y no suman; ponerlos a cero en la tabla sería dejar escrito que un token en
  // caché es gratis, y el día que la API empiece a devolver ese campo el gasto se escondería solo.
  "gemini-3.5-transcribe": { entrada: 2, salida: 12, cacheLee: 2, cacheEscribe: 2 },
  // El de transcripción en vivo, por WebSocket. No lo usamos, y está aquí porque es el respaldo de
  // la familia: ver POR_DEFECTO_GEMINI.
  "gemini-3.5-transcribe-live": { entrada: 3.5, salida: 21, cacheLee: 3.5, cacheEscribe: 3.5 },
};

// Un modelo que no esté en la lista no puede costar cero: eso escondería el gasto justo cuando
// alguien acaba de cambiar el modelo por secreto. Se cobra como Sonnet y el tablero lo marca
// porque el nombre del modelo sale tal cual en la fila.
export const POR_DEFECTO: Precio = PRECIOS["claude-sonnet-5-5"];

// Y un modelo de Gemini que no esté en la lista tampoco puede cobrarse como Claude, que es lo que
// pasaba antes de que esta función supiera de familias: el modelo de transcripción se elige por
// variable de entorno (`GEMINI_TRANSCRIBE_MODEL`), así que cambiarlo no toca este archivo y nadie
// se enteraría de que el costo anotado es de otro proveedor.
//
// El respaldo es **el más caro de los que conocemos**, no el que usamos. Es la misma idea que el
// POR_DEFECTO de arriba llevada a su conclusión: de los dos errores posibles, cobrar de menos es el
// que esconde el gasto, y el que esconde el gasto es el que no se descubre hasta la factura.
export const POR_DEFECTO_GEMINI: Precio = PRECIOS["gemini-3.5-transcribe-live"];

// $10 por cada 1.000 búsquedas. Una búsqueda que falla no se cobra, pero la API tampoco la cuenta.
export const PRECIO_BUSQUEDA = 0.01;

// Lo que devuelve la API en `usage`. Va suelto porque los campos nuevos pueden no estar en los
// tipos de la versión del SDK que resuelva Deno, y un desajuste no debe tumbar el despliegue.
export type Usage = {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  server_tool_use?: { web_search_requests?: number; code_execution_requests?: number };
};

export const entero = (valor: unknown): number => {
  const numero = Math.round(Number(valor));
  return Number.isFinite(numero) && numero > 0 ? numero : 0;
};

export function costoDe(modelo: string, usage: Usage): number {
  const precio = PRECIOS[modelo] ??
    (String(modelo ?? "").startsWith("gemini") ? POR_DEFECTO_GEMINI : POR_DEFECTO);
  const porMillon = (tokens: number, tarifa: number) => (tokens / 1_000_000) * tarifa;
  return (
    porMillon(entero(usage?.input_tokens), precio.entrada) +
    porMillon(entero(usage?.output_tokens), precio.salida) +
    porMillon(entero(usage?.cache_read_input_tokens), precio.cacheLee) +
    porMillon(entero(usage?.cache_creation_input_tokens), precio.cacheEscribe) +
    entero(usage?.server_tool_use?.web_search_requests) * PRECIO_BUSQUEDA
  );
}
