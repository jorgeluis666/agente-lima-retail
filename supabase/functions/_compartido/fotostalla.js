// «Mandar las fotos apenas se sabe la talla»: cuándo aplica y qué productos entran. Funciones puras (Deno y Node).
import {hayParaVender, listarPorClasificacion, normalizar} from "./comercio.js";
import {tallaDe} from "./estadoconv.js";

// Lo que puede acompañar a una talla sin pedir nada más. Una marca, un color o un modelo ya es otra pregunta,
// y esa la contesta el modelo de lenguaje.
const SOLO_RELLENO = new Set(("hola buenas buenos dias tardes noches que cual cuales tienes tienen hay de en para la el las los " +
  "mi soy uso calzo talla tll eu size numero por favor porfa gracias zapatilla zapatillas zapato zapatos modelo modelos " +
  "quiero busco ver me muestrame ensename manda mandame si ok dale claro es seria y disponible disponibles").split(" "));

/** La talla, solo si el mensaje la dice y no pide nada más: «talla 38», «¿qué tienes en 38?». */
export function tallaSola(texto) {
  const talla = tallaDe([texto]);
  if (!talla) return null;
  const sobran = normalizar(texto).split(" ").filter((p) => p && !SOLO_RELLENO.has(p) && !/^\d+$/.test(p));
  return sobran.length ? null : talla;
}

function tieneTalla(producto, talla) {
  const [entero, medio] = String(talla).split(".");
  const buscada = new RegExp(`(^|[^\\d.,])${entero}${medio ? `[.,]${medio}` : "(?![.,]\\d)"}(?!\\d)`);
  return Object.entries(producto?.atributos ?? {})
    .some(([clave, valor]) => normalizar(clave).includes("talla") && buscada.test(String(valor)));
}

const usaTalla = (p) => Object.keys(p?.atributos ?? {}).some((c) => normalizar(c).includes("talla"));
const marcaDelProducto = (p) => normalizar(p?.atributos?.marca || String(p?.nombre ?? "").trim().split(/\s+/)[0]);

/**
 * Cuando nada de lo que se encontró está en la talla del cliente, qué ofrecerle: lo del catálogo que sí
 * está en su talla, primero de la misma marca (pudo quedar fuera del límite de la búsqueda) y, si no hay,
 * de otra. Devuelve null si no toca decir nada (sin talla, hay en su talla o no se vende por talla).
 */
export function alternativasEnTalla(catalogo, hallados, talla, max = 10) {
  if (!talla || !(hallados ?? []).some(usaTalla)) return null;
  if (hallados.some((p) => tieneTalla(p, talla) && hayParaVender(p))) return null;
  const sirven = listarPorClasificacion((catalogo ?? []).filter((p) => tieneTalla(p, talla)), {}, 300);
  const marcas = new Set(hallados.map(marcaDelProducto));
  const misma = sirven.filter((p) => marcas.has(marcaDelProducto(p)));
  return { mismaMarca: misma.length > 0, productos: (misma.length ? misma : sirven).slice(0, max) };
}

/**
 * De los modelos que irían en tarjetas, solo los que hay en la talla del cliente. `vistos` son los productos
 * como los ve el modelo de lenguaje. Lo que no se vende por talla, o si no se sabe la talla, pasa igual.
 */
export function soloDeSuTalla(modelos, vistos, talla) {
  if (!talla) return modelos;
  const datos = new Map((vistos ?? []).map((p) => [p.producto_id, {atributos: p.datos_registrados}]));
  return (modelos ?? []).filter((m) => {
    const p = datos.get(m.id);
    return !p || !usaTalla(p) || tieneTalla(p, talla);
  });
}

/** Los que hay para vender en esa talla y tienen foto (hasta 10). */
export function productosEnTalla(productos, talla) {
  const conFoto = (productos ?? []).filter((p) => Array.isArray(p.fotos) && p.fotos.length && tieneTalla(p, talla));
  return listarPorClasificacion(conFoto, {}, 10);
}
