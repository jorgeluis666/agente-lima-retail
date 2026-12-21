// Lo que cuesta cada llamada al modelo, anotado en el momento de hacerla.
//
// Las funciones que hablan con Anthropic pasan por aquí después de recibir la respuesta. Una fila
// por llamada en lr_suite_agente_uso, y de ahí sale el módulo «Agentes IA» de la Suite.
// (acrm-priorizar es la excepción: tiene su propio deno.json sin mapa de importaciones, así que no
// puede importar este archivo y escribe su fila a mano con la misma tabla de precios.)
//
// Por qué el costo se calcula aquí y no al leer el tablero: los precios cambian. Si se calculara al
// mirar, el gasto de marzo se recalcularía con los precios de agosto y las cifras de un mes cerrado
// cambiarían solas. Aquí queda congelado.
//
// Como la bitácora: si esto falla, la conversación sigue. Un agente que deja de contestar porque no
// pudo anotar su costo es peor que un registro con un agujero.
import { db } from "./base.ts";
// La tabla de precios vive en precios.ts, sin importaciones de nadie, para que también la pueda
// usar acrm-priorizar, que no puede importar este archivo.
import { costoDe, entero, type Usage } from "./precios.ts";

export { costoDe };

// En la Suite aquí había `agenteApagado()`, que miraba el interruptor de la fila del agente en el
// módulo «Agentes IA». En el producto no se porta, y no es un olvido: ese interruptor es de la
// agencia —apaga un agente para todo el mundo a la vez—, y aquí el apagado es por cliente y ya
// existe, en `config.bot_activo`. Dos interruptores que hacen lo mismo con distinto alcance son
// una forma estupenda de apagarle el bot a quien no tocaba.
//
// Los dos sitios desde los que el producto llama a un modelo. En la Suite esta lista tiene diez
// porque allí hay diez agentes; aquí hay uno, y su transcriptor.
export type Agente =
  | "whatsapp"
  // Pasar las notas de voz a texto. Es el único que no habla con Anthropic: llama a Gemini, cuya
  // tarifa está también en la tabla de precios.
  | "voz"
  // El asistente que ayuda al dueño a cargar su catálogo desde Mis Productos. Habla con Anthropic.
  | "catalogo"
  // El botón «Sugerir con IA» de los campos de texto del panel. Habla con Anthropic.
  | "campo"
  // El chat «Asistente de Configuración» de Mejora tu Agente. Habla con Anthropic.
  | "config"
  // El asistente privado del dueño, «Mi negocio». Habla con Anthropic.
  | "negocio";

export async function registrarUso(
  agente: Agente,
  // De quién es el gasto. Es obligatorio y va primero a propósito: una fila de consumo sin cliente
  // no se puede cobrar, no se puede frenar y no se puede auditar, así que no puede existir.
  tenantId: string,
  datos: {
    modelo: string;
    usage: Usage | null | undefined;
    usuario?: string | null;
    esfuerzo?: string | null;
    // «chat» para la conversación normal. El asistente de WhatsApp usa además «revision» para el
    // segundo pase, el que comprueba los estándares antes de enviar.
    llamada?: string;
    // La conversación de WhatsApp que provocó la llamada. Sin esto solo se puede saber lo que costó
    // el mes; con esto se sabe lo que costó una conversación, que es el número que hace falta para
    // ponerle un tope. Nulo en los agentes que no conversan con nadie de fuera.
    waId?: string | null;
    // Los bytes del audio, solo en la transcripción.
    audioBytes?: number;
    // El costo ya calculado, para quien no esté en la tabla de precios de Anthropic. Si no se pasa,
    // sale de costoDe(). OJO: costoDe() cae en el precio por defecto —Claude— cuando no conoce el
    // modelo, así que un modelo de otro proveedor SIN este campo se anotaría con un costo falso.
    costoUsd?: number;
    // La clave de la operación, cuando se quiere que un reintento NO cobre dos veces. Con ella el
    // cobro pasa por `lr_agente_descontar_tokens_op`; sin ella, por la de siempre.
    operacion?: string;
  },
) {
  const usage = datos.usage ?? {};
  const costo = Number((datos.costoUsd ?? costoDe(datos.modelo, usage)).toFixed(6));

  // Lo que cuenta contra el plan del cliente son los Tokens LR: entrada + escritura de caché +
  // 4 × salida. La LECTURA de caché queda fuera, y la decisión es de producto, no de ingeniería.
  //
  // El prompt del sistema va cacheado y se relee en cada llamada. Con veinte mil tokens de prompt,
  // cien mensajes son dos millones de `cache_lee` que a nosotros nos cuestan céntimos —se facturan
  // al 10 %— y se comerían dos tercios del plan Emprendedor. El cliente vería su cupo evaporarse
  // sin haber hablado con nadie, y tendría toda la razón en quejarse.
  //
  // El 4 y la suma NO están aquí: se mandan los tokens en crudo y la base hace la cuenta
  // (`lr_agente_descontar_tokens`, supabase/sql/130-tokens-lr.sql). Una fórmula en dos sitios acaba
  // diciendo dos cosas. Lo que devuelve es lo que descontó, y se guarda en el historial.
  //
  // El costo en dólares sí sube entero, caché incluida: ese es nuestro número, el que dice si el
  // margen se está cumpliendo. Uno es la promesa que vendimos; el otro, la verdad.
  //
  // El contador primero, y el historial después. Si solo una de las dos cosas se puede escribir,
  // que sea la que frena el gasto: un archivo con un hueco se arregla mirando; un contador con un
  // hueco es servicio regalado que nadie vuelve a ver.
  let tokensLr: number | null = null;
  try {
    const { data, error } = await db().rpc(datos.operacion ? "lr_agente_descontar_tokens_op" : "lr_agente_descontar_tokens", {
      p_tenant: tenantId,
      ...(datos.operacion ? { p_operacion: datos.operacion } : {}),
      p_entrada: entero(usage.input_tokens),
      p_salida: entero(usage.output_tokens),
      p_cache_escribe: entero(usage.cache_creation_input_tokens),
      p_costo_usd: costo,
    });
    if (error) console.error(`No se pudo sumar el consumo de ${agente}:`, error.message);
    else tokensLr = Number(data);
  } catch (fallo) {
    console.error(`No se pudo sumar el consumo de ${agente}:`, fallo);
  }

  try {
    const { error } = await db().from("lr_suite_agente_uso").insert({
      tenant_id: tenantId,
      agente,
      llamada: (datos.llamada || "chat").slice(0, 40),
      wa_id: datos.waId ? String(datos.waId).slice(0, 40) : null,
      audio_bytes: entero(datos.audioBytes),
      usuario: datos.usuario ? String(datos.usuario).slice(0, 200) : null,
      modelo: String(datos.modelo || "desconocido").slice(0, 80),
      esfuerzo: datos.esfuerzo ? String(datos.esfuerzo).slice(0, 20) : null,
      entrada: entero(usage.input_tokens),
      salida: entero(usage.output_tokens),
      cache_lee: entero(usage.cache_read_input_tokens),
      cache_escribe: entero(usage.cache_creation_input_tokens),
      busquedas: entero(usage.server_tool_use?.web_search_requests),
      codigo: entero(usage.server_tool_use?.code_execution_requests),
      tokens_lr: tokensLr,
      costo_usd: costo,
    });
    if (error) console.error(`No se pudo anotar el uso de ${agente}:`, error.message);
    return !error;
  } catch (fallo) {
    console.error(`No se pudo anotar el uso de ${agente}:`, fallo);
    return false;
  }
}
