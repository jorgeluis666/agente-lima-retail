// «Mandar las fotos apenas se sabe la talla»: cuándo aplica y qué productos entran. Funciones puras (Deno y Node).
import {listarPorClasificacion, normalizar} from "./comercio.js";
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

/** Los que hay para vender en esa talla y tienen foto (hasta 10). */
export function productosEnTalla(productos, talla) {
  const conFoto = (productos ?? []).filter((p) => Array.isArray(p.fotos) && p.fotos.length && tieneTalla(p, talla));
  return listarPorClasificacion(conFoto, {}, 10);
}
