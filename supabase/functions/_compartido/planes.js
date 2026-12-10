// Los planes y lo que significa cada estado. Lo usan las dos funciones —el webhook y la
// verificación del panel— y por eso vive aquí: dos copias acabarían diciendo cosas distintas
// sobre quién tiene qué, y la que se equivoque regala servicio o lo quita sin motivo.
//
// Está en .js para que `node --test` pueda importarlo tal cual. Lo que prueban las pruebas es este
// archivo, no una copia suya.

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

// `pending` es una suscripción creada y todavía no pagada. Si activara, bastaría con empezar a
// suscribirse y abandonar a medias para tener el producto gratis.
export function activaSegunEstado(estado) {
  return estado === "authorized";
}

// Treinta días desde el cobro. Es lo acordado y es lo que la app mira para decidir si el plan está
// al día; si Mercado Pago cobra un día tarde, el siguiente aviso lo vuelve a mover hacia adelante.
export const DIAS_DE_VIGENCIA = 30;

export function vigenteHasta(desdeMs = Date.now()) {
  return new Date(desdeMs + DIAS_DE_VIGENCIA * 24 * 60 * 60 * 1000).toISOString();
}
