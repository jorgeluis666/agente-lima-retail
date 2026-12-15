// Los planes y lo que significa cada estado. Lo usan las tres funciones del cobro —crear la
// suscripción, el webhook y la verificación del panel— y por eso vive aquí: tres copias acabarían
// diciendo cosas distintas sobre quién tiene qué, y la que se equivoque regala servicio o lo quita
// sin motivo.
//
// Está en .js para que `node --test` pueda importarlo tal cual. Lo que prueban las pruebas es este
// archivo, no una copia suya.
//
// ── El precio está aquí porque lo decide el servidor ──────────────────────────
//
// `crear-suscripcion` recibe del navegador la clave del plan y nada más: ni el importe, ni el
// correo, ni la cuenta. El importe que se le pide cobrar a Mercado Pago sale de aquí. Si viniera
// del navegador, cualquiera podría contratar «escala» por un sol cambiando un número en las
// herramientas de desarrollo, y el cobro saldría perfecto.
//
// Estos números tienen que coincidir con los de lr-config.js, que es el escaparate que ve el
// cliente. Hay una prueba que lo comprueba, porque dos sitios con el precio es un sitio de más.
// `limite_tokens` se mide en Tokens LR (entrada + caché escrita + 4 × salida, ver
// supabase/sql/130-tokens-lr.sql), no en tokens crudos. Al ponderar la salida el mismo uso gasta
// cerca de un 60 % más del cupo —con una quinta parte de salida—, y estos topes son los de antes
// subidos en esa proporción: el cliente recibe lo que ya se le había prometido. Con Haiku, un Token
// LR cuesta del orden de 1 US$ por millón, así que ni el tope de Escala se acerca a su precio.
export const PLANES = {
  emprendedor: {clave: "emprendedor", precio: 139, moneda: "PEN", limite_leads: 150, limite_tokens: 5000000},
  negocio: {clave: "negocio", precio: 249, moneda: "PEN", limite_leads: 500, limite_tokens: 16000000},
  escala: {clave: "escala", precio: 499, moneda: "PEN", limite_leads: 1500, limite_tokens: 48000000},
};

// ── Los ciclos de pago ────────────────────────────────────────────────────────
//
// Pagar por varios meses de una vez, con descuento. `pagas` es cuántos meses de precio se cobran:
// el trimestre cobra 2,55 (un 15 % menos que 3) y el año cobra 10 (dos meses gratis). El importe
// total lo calcula SIEMPRE este archivo, en el servidor: del navegador solo llega la clave del
// ciclo, igual que la del plan. Los mismos factores están en lr-config.js, que es el escaparate, y
// una prueba comprueba que los dos dan los mismos soles.
//
// `meses` es lo que se contrata, y de ahí salen dos cosas: cada cuántos meses cobra Mercado Pago y
// cuánto dura la vigencia. El cupo de tokens y de leads NO se multiplica: sigue siendo mensual, y
// se renueva cada 30 días (supabase/sql/140-ventas.sql, `lr_agente_ciclo_inicio`).
export const CICLOS = {
  mensual: {clave: "mensual", meses: 1, pagas: 1},
  trimestral: {clave: "trimestral", meses: 3, pagas: 2.55},
  anual: {clave: "anual", meses: 12, pagas: 10},
};

/** El ciclo que pidió el navegador. Sin ciclo es mensual; uno que no existe es null. */
export function cicloPorClave(clave) {
  return CICLOS[String(clave ?? "mensual")] || null;
}

/** Lo que se cobra de una vez por ese plan y ese ciclo, en soles enteros. */
export function importeDelCiclo(plan, ciclo) {
  return Math.round(plan.precio * ciclo.pagas);
}

/** El plan que pidió el navegador, o null si pidió algo que no existe. */
export function planPorClave(clave) {
  return PLANES[String(clave ?? "")] || null;
}

// ── Los planes viejos de Mercado Pago ────────────────────────────────────────
//
// Antes se pagaba por tres enlaces `mpago.la` hechos a mano, cada uno colgado de un plan creado en
// el panel de Mercado Pago. Esas suscripciones sí traen `preapproval_plan_id`, y este mapa es lo
// único que las sabe traducir.
//
// Siguen aquí porque los enlaces siguen vivos: no se puede descartar que alguien tenga uno
// guardado, o que lo haya recibido por WhatsApp hace un mes. El día que se borren los planes en
// Mercado Pago, esto se borra con ellos y no antes.
//
// Va por identificador y NO por importe. Mapear por importe funciona hasta el día que subes
// precios, haces un descuento o Mercado Pago informa el neto en vez del bruto: entonces deja de
// reconocer el plan y el cliente paga sin que se le active nada, sin un solo error.
export const PLANES_VIEJOS_DE_MERCADOPAGO = {
  "8aa493e559154fc4a3d1fb8f7d81a801": "emprendedor",
  "ebe244dcf7c3473782ddd8fe4d59d28c": "negocio",
  "cb545f547cec4fba805875d87cbc2a01": "escala",
};

/** El plan de una suscripción vieja, por el identificador del plan de Mercado Pago. */
export function planDe(preapprovalPlanId) {
  return planPorClave(PLANES_VIEJOS_DE_MERCADOPAGO[String(preapprovalPlanId ?? "")]);
}

// `pending` es una suscripción creada y todavía no pagada. Si activara, bastaría con empezar a
// suscribirse y abandonar a medias para tener el producto gratis. Y ahora todas nacen `pending`,
// porque es así como se crean por la API: esto es lo que separa «pidió» de «pagó».
export function activaSegunEstado(estado) {
  return estado === "authorized";
}

// Treinta días desde el cobro. Es lo acordado y es lo que la app mira para decidir si el plan está
// al día; si Mercado Pago cobra un día tarde, el siguiente aviso lo vuelve a mover hacia adelante.
export const DIAS_DE_VIGENCIA = 30;

// Con `meses` > 1 (pago trimestral o anual) la vigencia dura esos meses de 30 días: 90 y 360. El año
// son 360 días y no 365 a propósito, igual que doce pagos mensuales dan doce vigencias de 30: así
// el ciclo mensual de tokens cuadra exacto y nadie recibe un mes más ni menos que el otro.
export function vigenteHasta(desdeMs = Date.now(), meses = 1) {
  const dias = DIAS_DE_VIGENCIA * Math.max(1, Math.floor(Number(meses) || 1));
  return new Date(desdeMs + dias * 24 * 60 * 60 * 1000).toISOString();
}
