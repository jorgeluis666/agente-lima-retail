// Qué módulos del prompt lleva cada mensaje de un negocio que vende. Funciones puras, sin
// dependencias: las usan Deno y Node.
//
// Hoy el comercio tiene dos módulos: «catalogo» (siempre) y «cobro». Las reglas de seguridad y de
// pasar a una persona viven en el núcleo, que va siempre. El módulo de pedido llegará con una
// herramienta para consultar pedidos; hasta entonces no hay nada que cargar.
//
// La decisión se toma por mensaje y sin guardar nada: mira lo que el cliente escribió en sus últimos
// mensajes y lo que dice el estado de la conversación. Así «cobro» se queda unos mensajes sin que
// haga falta un contador, y entrar y salir de él no cambia el prompt a cada turno.

import { esAfirmacionCorta } from "./estadoconv.js";

const sinTildes = (t) => String(t ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Cuántos de los últimos mensajes del cliente se miran. */
export const MENSAJES_QUE_SE_MIRAN = 3;

// Palabras de quien está cerrando o preguntando por el pago. Se buscan sin tildes y como palabra
// completa, para que «plin» no salte dentro de «plinto».
const PALABRAS_DE_COBRO = [
  "pagar", "pago", "pagos", "pague", "pagare", "pagado", "pagamos", "cobro", "cobran", "cobras",
  "yape", "yapeo", "yapear", "plin", "link", "enlace", "transferencia", "transferir", "deposito",
  "depositar", "abono", "abonar", "cuenta", "cci", "tarjeta", "efectivo", "contraentrega",
  "captura", "comprobante", "voucher", "factura", "boleta",
  "envio", "envian", "envias", "delivery", "recojo", "recoger", "recogerlo", "retiro",
  "llevo", "llevarlo", "llevarla", "comprar", "comprarlo", "comprarla", "separar", "separalo", "reservar",
  "total", "adelanto",
];
const RE_COBRO = new RegExp(`(^|[^a-z0-9ñ])(${PALABRAS_DE_COBRO.join("|")})([^a-z0-9ñ]|$)`);

/** ¿El texto habla de pagar, de envío o de cerrar la compra? */
export function pideCobro(texto) {
  const t = sinTildes(texto);
  return RE_COBRO.test(t) || /cuanto (seria|sale|queda|es en total)/.test(t) || /ya (page|pague|deposite|transferi|yape)/.test(t);
}

// Lo que dice el estado: ya hay una talla y UN modelo sobre la mesa, que es como se ve alguien a punto
// de comprar. Con una lista de varios modelos todavía está eligiendo.
function estadoDeCierre(estado) {
  if (!estado || typeof estado !== "object") return false;
  return !!estado.talla && Array.isArray(estado.modelos) && estado.modelos.length === 1;
}

/**
 * Los módulos de este mensaje. «catalogo» va siempre; «cobro» se añade si el cliente habló de pagar
 * en alguno de sus últimos mensajes, si el estado dice que está cerrando, o si responde con un «sí»
 * corto cuando ya hay talla (ahí no se sabe a qué dijo que sí, y es mejor tener el cobro a mano).
 * El negocio puede apagar el cobro (`activos` sin «cobro»): entonces nunca se añade. El catálogo no se apaga.
 * @param {{textos?: string[], estado?: object | null, activos?: string[] | null}} entrada textos del cliente, del más viejo al más nuevo
 * @returns {string[]}
 */
export function elegirModulos({ textos = [], estado = null, activos = null } = {}) {
  const modulos = ["catalogo"];
  if (Array.isArray(activos) && !activos.includes("cobro")) return modulos;
  const ultimos = (Array.isArray(textos) ? textos : []).slice(-MENSAJES_QUE_SE_MIRAN);
  const ultimo = ultimos[ultimos.length - 1] ?? "";
  const hayTalla = !!(estado && typeof estado === "object" && estado.talla);
  if (ultimos.some(pideCobro) || estadoDeCierre(estado) || (hayTalla && esAfirmacionCorta(ultimo))) {
    modulos.push("cobro");
  }
  return modulos;
}

const RE_DICE_PAGO = /(^|[^a-z0-9ñ])(yape|plin|link de pago|transferencia|deposito|numero de cuenta|cci)([^a-z0-9ñ]|$)/;

/** ¿El borrador del agente habla de cómo pagar? Es la red de seguridad: si el módulo de cobro no iba, se repite. */
export function mencionaPago(borrador) {
  return RE_DICE_PAGO.test(sinTildes(borrador));
}

// ── Temas propios ───────────────────────────────────────────────────────────
// Un tema lo crea el dueño: un nombre, las palabras del cliente que lo activan y sus reglas. Se activa
// si alguna de esas palabras aparece en los últimos mensajes del cliente. Una palabra de 4 letras o más
// vale si alguna palabra del cliente EMPIEZA por ella («garantia» salta con «garantías»); las más cortas
// tienen que coincidir enteras, para que «no» o «es» no activen nada por accidente.

/** Mínimo de letras para que una palabra valga como comienzo de otra. */
export const LARGO_MIN_PREFIJO = 4;

const palabrasDeTexto = (t) => sinTildes(t).replace(/[^a-z0-9ñ]+/g, " ").trim().split(" ").filter(Boolean);

/**
 * Los temas del negocio que activa lo que escribió el cliente.
 * @template {{nombre: string, palabras: string[]}} T
 * @param {string[]} textos textos del cliente, del más viejo al más nuevo
 * @param {T[] | null | undefined} temas
 * @returns {T[]} los temas activados, en el orden en que vienen
 */
export function temasActivados(textos, temas) {
  if (!Array.isArray(temas) || !temas.length) return [];
  const ultimos = (Array.isArray(textos) ? textos : []).slice(-MENSAJES_QUE_SE_MIRAN);
  const ps = ultimos.flatMap(palabrasDeTexto);
  if (!ps.length) return [];
  const junto = " " + ps.join(" ") + " ";
  const coincide = (palabra) => {
    const q = palabrasDeTexto(palabra).join(" ");
    if (!q) return false;
    if (q.includes(" ")) return junto.includes(" " + q);
    return q.length >= LARGO_MIN_PREFIJO ? ps.some((w) => w.startsWith(q)) : ps.includes(q);
  };
  return temas.filter((t) => Array.isArray(t.palabras) && t.palabras.some(coincide));
}
