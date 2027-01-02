// Reglas puras del cobro con Mercado Pago: cómo se arma el link de un pedido y cómo se decide si un pago
// lo cubre. Sin dependencias: las usan Deno (el agente y el webhook) y Node (las pruebas).
//
// Dos ideas mandan aquí:
//   · El importe del link sale de las líneas del pedido que leyó la BASE, nunca de lo que diga el modelo.
//   · Un pago solo confirma un pedido si Mercado Pago lo da por aprobado, en soles, por el importe
//     esperado y con la referencia de ESE pedido. Cualquier otra cosa queda para una persona.

export const VIGENCIA_HORAS = 24;

const centimos = (n) => Math.round(Number(n) * 100);

/** Los productos del pedido en el formato de Mercado Pago. Precio en soles con dos decimales. */
export function itemsDeMP(lineas) {
  return lineas.map((l) => ({
    id: String(l.producto_id),
    title: String(l.nombre).slice(0, 120),
    quantity: Math.max(1, Math.trunc(Number(l.cantidad) || 1)),
    unit_price: Number(Number(l.precio_unitario_pen).toFixed(2)),
    currency_id: "PEN",
  }));
}

export function totalDeLineas(lineas) {
  return lineas.reduce((s, l) => s + centimos(l.precio_unitario_pen) * Math.max(1, Math.trunc(Number(l.cantidad) || 1)), 0) / 100;
}

/**
 * El cuerpo de la preferencia de Checkout Pro. `urlAviso` es nuestra función de pedidos, con el negocio
 * en el query; `urlVuelta`, a dónde vuelve el cliente tras pagar (una página nuestra, sin datos suyos).
 */
export function construirPreferencia({pedidoId, tenantId, lineas, urlAviso, urlVuelta, ahora = new Date(), horas = VIGENCIA_HORAS}) {
  if (!pedidoId || !lineas?.length) throw new Error("Falta el pedido o sus productos");
  const vence = new Date(ahora.getTime() + horas * 3600 * 1000);
  return {
    items: itemsDeMP(lineas),
    external_reference: String(pedidoId),
    metadata: {pedido_id: String(pedidoId), tenant_id: String(tenantId)},
    notification_url: urlAviso,
    back_urls: {success: urlVuelta, pending: urlVuelta, failure: urlVuelta},
    auto_return: "approved",
    statement_descriptor: "LIMA RETAIL",
    expires: true,
    expiration_date_from: ahora.toISOString(),
    expiration_date_to: vence.toISOString(),
  };
}

/** El link que se le da al cliente: el real, o el de prueba si la cuenta es de prueba. */
export function linkDePreferencia(pref, prueba = false) {
  const url = prueba ? pref?.sandbox_init_point : pref?.init_point;
  return typeof url === "string" && /^https:\/\/[^\s]+$/i.test(url) ? url : null;
}

/**
 * ¿Este pago cubre este pedido? Devuelve {ok} o {ok:false, motivo, definitivo}. `definitivo` falso quiere
 * decir «todavía no, puede llegar después» (pendiente): no se anota como problema. Verdadero es algo
 * que ningún reintento arregla y que una persona tiene que mirar.
 */
export function pagoCubrePedido(pago, pedido) {
  if (!pago || typeof pago !== "object") return {ok: false, motivo: "sin_pago", definitivo: true};
  const estado = String(pago.status ?? "");
  if (["pending", "in_process", "authorized"].includes(estado)) return {ok: false, motivo: "aun_no", definitivo: false};
  if (estado !== "approved") return {ok: false, motivo: `estado_${estado || "desconocido"}`, definitivo: true};
  if (String(pago.currency_id ?? "PEN") !== "PEN") return {ok: false, motivo: "moneda", definitivo: true};
  if (String(pago.external_reference ?? "") !== String(pedido.id)) return {ok: false, motivo: "referencia", definitivo: true};
  const pagado = Number(pago.transaction_amount);
  if (!Number.isFinite(pagado) || centimos(pagado) !== centimos(pedido.total)) {
    return {ok: false, motivo: "importe", definitivo: true};
  }
  return {ok: true};
}

/** La página a la que vuelve el cliente: sin ningún dato personal en la dirección. */
export function urlDeAviso(base, tenantId) {
  return `${String(base).replace(/\/+$/, "")}/functions/v1/webhook-mercadopago-pedidos?t=${encodeURIComponent(tenantId)}`;
}

/** Texto que el sistema le manda al cliente cuando el pago se confirma. */
export function mensajeDePagoRecibido(total) {
  const n = Number(total).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `¡Listo! Recibimos tu pago de S/ ${n} ✅ Ya separamos tu pedido. En un momento te confirmamos el envío o el recojo.`;
}

/** Lo que el revisor debe saber del link creado en este mensaje: sin esto lo tomaba por inventado y se perdía. */
export function linkParaRevisor(link) {
  if (!link) return "";
  return `- En este mensaje el sistema creó este link de pago: ${link} . Es válido tal cual, aunque su dominio sea de pruebas, y vence en ${VIGENCIA_HORAS} horas: decir ese plazo es correcto. ` +
    "El pago por ese link lo confirma el sistema solo: decirlo es correcto y no es dar el pago por hecho, y no hace falta pedir captura. " +
    "Cualquier otro link distinto de ese se rechaza.";
}
