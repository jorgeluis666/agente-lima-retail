// Reglas puras del agente de ventas por WhatsApp: cómo se busca un producto, qué precio se dice y
// qué claves evitan que una reentrega duplique algo. Sin dependencias: lo usan Deno y Node.

const VACIAS = new Set([
  "el", "la", "los", "las", "un", "una", "unos", "unas", "de", "del", "en", "con", "para", "por",
  "que", "y", "o", "a", "me", "mi", "tu", "tienes", "tiene", "hay", "quiero", "quisiera", "busco",
  "precio", "cuanto", "cuesta", "vale", "foto", "fotos", "talla", "tallas", "color", "colores",
  "hola", "buenas", "buenos", "dias", "tardes", "noches", "favor", "porfa", "este", "esta", "ese", "esa",
]);

/** Sin tildes, en minúsculas y sin signos: «¿Polo AZUL?» → «polo azul». */
export function normalizar(texto) {
  return String(texto ?? "")
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/[^a-z0-9ñ\s]/g, " ").replace(/\s+/g, " ").trim();
}

/** Las palabras que sirven para buscar: sin vacías y de al menos dos letras. «el polo azul» → [polo, azul]. */
export function palabrasDe(consulta) {
  return [...new Set(normalizar(consulta).split(" ").filter((p) => p.length >= 2 && !VACIAS.has(p)))];
}

/** Cuántas palabras de la consulta aparecen en el producto (el nombre pesa el triple). */
export function puntuar(producto, palabras) {
  const nombre = normalizar(producto.nombre);
  const resto = normalizar(
    `${producto.descripcion_comercial ?? ""} ${Object.values(producto.atributos ?? {}).join(" ")}`,
  );
  let puntos = 0;
  for (const p of palabras) {
    if (nombre.includes(p)) puntos += 3;
    else if (resto.includes(p)) puntos += 1;
  }
  return puntos;
}

/**
 * Los productos que coinciden, mejores primero y hasta `limite`. Los agotados pueden aparecer, pero
 * siempre marcados y detrás de los disponibles de igual puntaje. Los archivados no llegan aquí.
 * Una consulta sin palabras útiles no devuelve nada: mejor preguntar que soltar el catálogo entero.
 */
export function buscar(productos, consulta, limite = 5) {
  const palabras = palabrasDe(consulta);
  if (!palabras.length) return [];
  return productos
    .map((p) => ({p, puntos: puntuar(p, palabras)}))
    .filter((x) => x.puntos > 0)
    .sort((a, b) => b.puntos - a.puntos || Number(b.p.activo) - Number(a.p.activo) || a.p.nombre.localeCompare(b.p.nombre))
    .slice(0, Math.min(Math.max(limite, 1), 10))
    .map((x) => x.p);
}

/** Precio con el que se vende hoy: la oferta si existe y es menor. */
export function precioVigente(p) {
  const o = p.precio_oferta_pen;
  return o != null && Number(o) > 0 && Number(o) < Number(p.precio_pen) ? Number(o) : Number(p.precio_pen);
}

/** «S/ 1,250.00». Igual que `formatoSoles` del catálogo. */
export function soles(valor) {
  const n = Number(valor);
  if (!Number.isFinite(n)) return "S/ —";
  const [ent, dec] = Math.abs(n).toFixed(2).split(".");
  return "S/ " + ent.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + "." + dec;
}

/** Lo que el modelo ve de un producto. Nunca ids de otro negocio ni rutas del bucket. */
export function paraElModelo(p) {
  const oferta = p.precio_oferta_pen != null && Number(p.precio_oferta_pen) < Number(p.precio_pen);
  return {
    producto_id: p.id,
    nombre: p.nombre,
    precio_vigente: soles(precioVigente(p)),
    ...(oferta ? {en_oferta: true, precio_antes: soles(p.precio_pen)} : {}),
    ...(p.descripcion_comercial ? {descripcion: p.descripcion_comercial} : {}),
    ...(p.atributos && Object.keys(p.atributos).length ? {datos_registrados: p.atributos} : {}),
    // Solo lo que el dueño escribió. Si no hay nada aquí, el agente no sabe cómo se entrega.
    ...(p.condiciones_entrega ? {condiciones_entrega: p.condiciones_entrega} : {}),
    tiene_foto: Array.isArray(p.fotos) && p.fotos.length > 0,
    disponible: p.activo === true,
  };
}

/** La parte entera de un precio, como la compara el filtro: «S/ 1,250.00» → «1250». */
export function enteroDe(monto) {
  const m = String(monto ?? "").match(/\d[\d.,]*/)?.[0] ?? "";
  return m.replace(/[.,](?=\d{3}(\D|$))/g, "").split(/[.,]/)[0];
}

/** Los enteros de todos los precios (regular y de oferta) de una lista de productos. */
export function preciosDe(productos) {
  const set = new Set();
  for (const p of productos) {
    for (const v of [p.precio_pen, p.precio_oferta_pen]) {
      if (v != null && Number(v) > 0) set.add(enteroDe(Number(v).toFixed(2)));
    }
  }
  return set;
}

/** Clave que hace único un evento: el mismo mensaje, producto y tipo no se cuentan dos veces. */
export function claveEvento(waMessageId, productoId, tipo) {
  return `${waMessageId}:${productoId}:${tipo}`;
}

/** El pie de la foto: nombre y precio vigente. */
export function pieDeFoto(p) {
  return `${p.nombre} · ${soles(precioVigente(p))}`.slice(0, 300);
}

/** ¿El texto dice que ya mandó una foto? Para no afirmarlo si no salió. */
export const DICE_QUE_ENVIO_FOTO = /(te\s+(envi[eé]|mand[eé]|adjunt[eé]|paso)|aqu[ií]\s+(te\s+dejo|tienes|est[aá]|va)|ah[ií]\s+va|ya\s+te\s+(envi[eé]|mand[eé])).{0,30}\b(foto|fotos|imagen)\b|\b(foto|imagen)\b.{0,25}(adjunta|enviada)/i;
