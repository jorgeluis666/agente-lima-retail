// Lo que se puede probar sin red ni base: la firma y el mapa de planes.
//
// Está en un archivo aparte y en .js a propósito. Deno lo importa igual que el resto de la función,
// y `node --test` también, así que lo que valida los pagos de verdad es exactamente lo que corren
// las pruebas. La alternativa —reescribir la lógica dentro del test— prueba la copia, no el código.

// ── La firma de Mercado Pago ────────────────────────────────────────────────
//
// La documentación pública de Mercado Pago NO publica la plantilla que se firma: dice «HMAC» y
// enseña un ejemplo de la cabecera, nada más. Lo de abajo está sacado del SDK oficial en Go
// (github.com/mercadopago/sdk-go, pkg/webhook), que es quien lo implementa de verdad:
//
//   partes = []
//   si dataID  no está vacío → "id:" + dataID
//   si requestID no está vacío → "request-id:" + requestID
//   siempre                   → "ts:" + ts
//   manifest = partes.join(";") + ";"
//
// Los dos detalles que importan y que uno inventaría mal: el trozo cuyo valor viene vacío **se
// omite entero** (no queda `request-id:;`), y la cadena termina en punto y coma.
//
// El SDK NO pasa el id a minúsculas, aunque un comentario de su propia documentación diga que sí.
// Ante la contradicción se sigue el código, que es lo que corre.

/** Arma el manifest tal como lo arma el SDK oficial. */
export function armarManifest({dataId, requestId, ts}) {
  const partes = [];
  if (dataId) partes.push("id:" + dataId);
  if (requestId) partes.push("request-id:" + requestId);
  partes.push("ts:" + ts);
  return partes.join(";") + ";";
}

/**
 * Lee la cabecera `x-signature`, que viene como `ts=1704908010,v1=618c85…`.
 * Devuelve {ts, v1} o null si no se entiende. Tolera espacios y claves en mayúsculas, como el SDK.
 */
export function leerCabeceraFirma(cabecera) {
  if (!cabecera) return null;
  let ts = null, v1 = null;
  for (const trozo of String(cabecera).split(",")) {
    const corte = trozo.indexOf("=");
    if (corte < 0) continue;
    const clave = trozo.slice(0, corte).trim().toLowerCase();
    const valor = trozo.slice(corte + 1).trim();
    if (!clave || !valor) continue;
    if (clave === "ts") ts = valor;
    else if (clave === "v1") v1 = valor;
  }
  if (!ts || !v1) return null;
  if (!/^\d+$/.test(ts)) return null;
  return {ts, v1};
}

/** Compara dos textos sin que el tiempo que tarda diga cuántos caracteres coinciden. */
export function igualesEnTiempoConstante(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a.length !== b.length) return false;
  let distintos = 0;
  for (let i = 0; i < a.length; i++) distintos |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return distintos === 0;
}

const aHex = (buffer) =>
  [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, "0")).join("");

/** HMAC-SHA256 en hexadecimal, con WebCrypto, que está tanto en Deno como en Node. */
export async function hmacHex(secreto, mensaje) {
  const clave = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secreto),
    {name: "HMAC", hash: "SHA-256"},
    false,
    ["sign"],
  );
  return aHex(await crypto.subtle.sign("HMAC", clave, new TextEncoder().encode(mensaje)));
}

/**
 * Dice si la notificación viene firmada por Mercado Pago.
 *
 * `toleranciaSegundos` es contra reenvíos: una notificación auténtica capturada hace un mes sigue
 * teniendo una firma válida para siempre, y sin esto se podría reenviar. El SDK oficial no lo
 * comprueba salvo que se lo pidas; aquí se pide.
 *
 * Devuelve {ok: true} o {ok: false, porque: '...'}. El motivo se registra, nunca se contesta al
 * que llama: decirle a quien prueba firmas si falló el formato, el hash o la fecha es ayudarle.
 */
export async function firmaValida({cabeceraFirma, requestId, dataId, secreto, ahoraMs = Date.now(), toleranciaSegundos = 600}) {
  if (!secreto) return {ok: false, porque: "no hay MP_WEBHOOK_SECRET configurado"};
  const partes = leerCabeceraFirma(cabeceraFirma);
  if (!partes) return {ok: false, porque: "cabecera x-signature ausente o ilegible"};

  const calculada = await hmacHex(secreto, armarManifest({dataId, requestId, ts: partes.ts}));
  if (!igualesEnTiempoConstante(calculada, partes.v1.toLowerCase())) {
    return {ok: false, porque: "el hash no coincide"};
  }

  // Mercado Pago manda el ts en segundos; se admiten milisegundos por si acaso, como hace el SDK.
  let ms = Number(partes.ts);
  if (partes.ts.length <= 10) ms *= 1000;
  if (Math.abs(ahoraMs - ms) > toleranciaSegundos * 1000) {
    return {ok: false, porque: "la firma es de hace demasiado tiempo"};
  }
  return {ok: true};
}

// ── Los planes ──────────────────────────────────────────────────────────────
//
// El mapa va por `preapproval_plan_id`, NO por el importe. Mapear por importe funciona hasta el día
// que subes precios, haces un descuento o Mercado Pago informa el neto en vez del bruto: entonces
// deja de reconocer el plan y el cliente paga sin que se le active nada, sin un solo error.
//
// Los topes están aquí y tienen que coincidir con los de lr-config.js, que es lo que ve el cliente.
// Si no coinciden, compra un tope y la base le aplica otro.
export const PLANES = {
  "8aa493e559154fc4a3d1fb8f7d81a801": {clave: "emprendedor", limite_leads: 150, limite_tokens: 3000000},
  "ebe244dcf7c3473782ddd8fe4d59d28c": {clave: "negocio", limite_leads: 500, limite_tokens: 10000000},
  "cb545f547cec4fba805875d87cbc2a01": {clave: "escala", limite_leads: 1500, limite_tokens: 30000000},
};

export function planDe(preapprovalPlanId) {
  return PLANES[preapprovalPlanId] || null;
}

// Qué significa cada estado de una suscripción para nosotros. `pending` es una suscripción creada
// pero todavía no pagada: no activa nada, y es importante que no lo haga.
export function activaSegunEstado(estado) {
  return estado === "authorized";
}
