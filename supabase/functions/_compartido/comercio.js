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
export function productosNombrados(catalogo, texto) {
  // La marca y las dos primeras palabras del nombre (marca y modelo) de lo que hay en el catálogo.
  const conocidas = new Set((catalogo ?? []).flatMap((p) => [
    ...normalizar(p?.atributos?.marca).split(" "),
    ...normalizar(p?.nombre).split(" ").slice(0, 2),
  ]).filter((w) => w.length >= 3 && !/^(zapat|calzado|modelo|the$|para|con$)/.test(w)));
  return palabrasDe(texto).filter((w) => conocidas.has(w)).join(" ");
}

/** ¿El texto nombra un modelo concreto (no solo la marca)? El modelo es la primera palabra del nombre que no es la marca. */
export function nombraModelo(catalogo, texto) {
  const dichas = new Set(palabrasDe(texto));
  return (catalogo ?? []).some((p) => {
    const marca = new Set(normalizar(p?.atributos?.marca || String(p?.nombre ?? "").trim().split(/\s+/)[0]).split(" "));
    const modelo = normalizar(p?.nombre).split(" ")
      .find((w) => w.length >= 3 && !marca.has(w) && !/^(zapat|calzado|modelo|the$|para|con$)/.test(w));
    return !!modelo && dichas.has(modelo);
  });
}

/** ¿Pide algo de tenis, el deporte? Para la búsqueda no es lo mismo que «zapatillas». */
export function pideTenis(consulta) {
  return /(^| )(tenis|tennis)( |$)/.test(normalizar(consulta));
}

/** Los productos pensados para tenis, por lo que dicen su nombre, descripción o datos («Clay», «cancha»). */
export function deTenis(catalogo) {
  return (catalogo ?? []).filter((p) => /(^| )(tenis|tennis|clay|court|cancha)( |$)/.test(
    normalizar(`${p?.nombre} ${p?.descripcion_comercial ?? ""} ${Object.values(p?.atributos ?? {}).join(" ")}`),
  ));
}

export function palabrasDe(consulta) {
  return [...new Set(normalizar(consulta).split(" ").filter((p) => p.length >= 2 && !VACIAS.has(p)))];
}

/**
 * Cómo se suelen escribir mal las marcas de calzado y ropa, y como las dice la gente por teléfono. Lo que tiene más de dos
 * letras de diferencia no lo alcanza la distancia de edición («naik» está a 2 de «nike»); esto lo cubre. Cada clave es una
 * palabra suelta ya normalizada.
 */
export const ALIAS_MARCAS = {
  naik: "nike", naiki: "nike", naique: "nike", nayk: "nike", naikis: "nike",
  adida: "adidas", adidaz: "adidas", adiddas: "adidas", adias: "adidas", adidass: "adidas",
  hoja: "hoka", hooka: "hoka", joka: "hoka", jocka: "hoka", hoca: "hoka",
  pumma: "puma", conberse: "converse", converce: "converse", converss: "converse",
  asix: "asics", asic: "asics", rebok: "reebok", ribok: "reebok", skecher: "skechers", esquechers: "skechers",
  bans: "vans", balans: "balance", niu: "new", sauconi: "saucony", sokoni: "saucony", brooks: "brooks", bruks: "brooks",
};

/** Distancia de edición con intercambio de letras vecinas: «naik» y «nike» están a 1, «hoja» y «hoka» a 1. */
export function distancia(a, b) {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  if (!m || !n) return Math.max(m, n);
  const d = Array.from({length: m + 1}, (_, i) => [i, ...new Array(n).fill(0)]);
  for (let j = 1; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const costo = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + costo);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[m][n];
}

/** Cuántas letras de diferencia se perdonan: nada en palabras cortas (evita «on» ≈ «un»), una hasta siete letras, dos desde ocho. */
export function tolerancia(palabra) {
  const n = palabra.length;
  return n <= 3 ? 0 : n <= 7 ? 1 : 2;
}

/** ¿Alguna palabra del texto se parece a esta, con errores de tipeo? Solo palabras de 4 letras o más. */
function seParece(palabra, texto) {
  if (palabra.length < 4) return false;
  const tol = tolerancia(palabra);
  return texto.split(" ").some((w) => w.length >= 4 && Math.abs(w.length - palabra.length) <= tol && distancia(palabra, w) <= tol);
}

/**
 * Qué tanto encaja un producto: puntos y si algún acierto fue exacto. El nombre pesa el triple; un acierto con
 * errores de tipeo («hooka» por «hoka») vale menos que uno exacto y se marca para que el agente lo confirme.
 */
export function puntuarDetalle(producto, palabras) {
  const nombre = normalizar(producto.nombre);
  const resto = normalizar(
    `${producto.descripcion_comercial ?? ""} ${Object.values(producto.atributos ?? {}).join(" ")}`,
  );
  let puntos = 0, exactos = 0;
  for (const p of palabras) {
    const alias = ALIAS_MARCAS[p];
    if (nombre.includes(p)) { puntos += 3; exactos++; }
    else if (resto.includes(p)) { puntos += 1; exactos++; }
    else if (alias && nombre.includes(alias)) puntos += 2;
    else if (alias && resto.includes(alias)) puntos += 1;
    else if (seParece(p, nombre)) puntos += 2;
    else if (seParece(p, resto)) puntos += 1;
  }
  return {puntos, exactos};
}

/** Cuántas palabras de la consulta aparecen en el producto (el nombre pesa el triple). */
export function puntuar(producto, palabras) {
  return puntuarDetalle(producto, palabras).puntos;
}

/**
 * Los productos que coinciden, mejores primero y hasta `limite`. Los agotados pueden aparecer, pero
 * siempre marcados y detrás de los disponibles de igual puntaje. Los archivados no llegan aquí.
 * Una consulta sin palabras útiles no devuelve nada: mejor preguntar que soltar el catálogo entero.
 */
export function buscar(productos, consulta, limite = 5) {
  return buscarDetallado(productos, consulta, limite).productos;
}

/** Igual que `buscar`, y dice si TODO lo hallado fue por parecido («hooka» → Hoka) y no por una palabra exacta. */
export function buscarDetallado(productos, consulta, limite = 5) {
  const palabras = palabrasDe(consulta);
  if (!palabras.length) return {productos: [], aproximada: false};
  const puntuados = productos
    .map((p) => ({p, ...puntuarDetalle(p, palabras)}))
    .filter((x) => x.puntos > 0)
    .sort((a, b) => b.puntos - a.puntos || Number(hayParaVender(b.p)) - Number(hayParaVender(a.p)) || a.p.nombre.localeCompare(b.p.nombre))
    .slice(0, Math.min(Math.max(limite, 1), 10));
  return {productos: puntuados.map((x) => x.p), aproximada: puntuados.length > 0 && puntuados.every((x) => x.exactos === 0)};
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

/** En venta y con pares: stock vacío = el dueño no lo controla (como siempre); 0 = agotado aunque siga «En venta». */
export function hayParaVender(p) {
  return p.activo === true && p.stock_cantidad !== 0;
}

/** El valor de un atributo del producto sin importar mayúsculas en la clave («Uso», «uso»); "" si no hay. */
export function atributoDe(p, clave) {
  const a = p?.atributos && typeof p.atributos === "object" ? p.atributos : {};
  const k = Object.keys(a).find((x) => x.toLowerCase() === clave);
  return k ? String(a[k]).trim().toLowerCase() : "";
}

// Lo que el modelo NO debe ver como dato: la cantidad. Solo sabe si es el último par.
const CLAVE_DE_CANTIDAD = /^(stock|pares|unidades|cantidad|existencias)$/i;

/**
 * Deja los productos que encajan con los filtros de uso, pisada y tonalidad. Un producto sin ese dato
 * se queda (no se sabe que NO encaje); «mixta» encaja con deportiva y con vestir.
 */
export function filtrarClasificacion(productos, filtros = {}) {
  const pide = ["uso", "pisada", "tonalidad"].filter((c) => String(filtros?.[c] ?? "").trim());
  if (!pide.length) return productos;
  return productos.filter((p) => pide.every((c) => {
    const quiere = String(filtros[c]).trim().toLowerCase();
    const tiene = atributoDe(p, c);
    if (!tiene) return true;
    return tiene === quiere || (c === "uso" && tiene === "mixta");
  }));
}

/** Sin palabras de producto pero con filtros: los que hay para vender y encajan, para ofrecer «deportivas» o «oscuras». */
export function listarPorClasificacion(productos, filtros = {}, limite = 5) {
  return filtrarClasificacion(productos.filter(hayParaVender), filtros)
    .sort((a, b) => a.nombre.localeCompare(b.nombre))
    .slice(0, Math.min(Math.max(limite, 1), 10));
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
    ...(datosVisibles(p.atributos) ? {datos_registrados: datosVisibles(p.atributos)} : {}),
    ...(p.stock_cantidad === 1 ? {ultimo_par: true} : {}),
    // Solo lo que el dueño escribió. Si no hay nada aquí, el agente no sabe cómo se entrega.
    ...(p.condiciones_entrega ? {condiciones_entrega: p.condiciones_entrega} : {}),
    tiene_foto: Array.isArray(p.fotos) && p.fotos.length > 0,
    disponible: hayParaVender(p),
  };
}

function datosVisibles(atributos) {
  if (!atributos || typeof atributos !== "object") return null;
  const limpio = Object.fromEntries(Object.entries(atributos).filter(([k]) => !CLAVE_DE_CANTIDAD.test(String(k).trim())));
  return Object.keys(limpio).length ? limpio : null;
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
export function pieDeFoto(p, conPrecio = false) {
  return (conPrecio ? `${p.nombre} · ${soles(precioVigente(p))}` : String(p.nombre)).slice(0, 300);
}

/** ¿El texto dice que ya mandó una foto? Para no afirmarlo si no salió. */
export const DICE_QUE_ENVIO_FOTO = /(te\s+(envié|mandé|adjunté|paso)|(?<!\bque\s)te\s+(envie|mande|adjunte)|aqu[ií]\s+(te\s+dejo|tienes|est[aá]|va)|ah[ií]\s+va|ya\s+te\s+(envi[eé]|mand[eé])).{0,30}\b(foto|fotos|imagen)\b|\b(foto|imagen)\b.{0,25}(adjunta|enviada)/i;

/**
 * Lo que coincide tan bien como lo mostrado y quedó fuera por el tope. Sin esto el agente presenta cinco
 * modelos como si fueran todos. Con `consulta` vacía cuenta lo que hay para vender y encaja con los filtros.
 */
export function quedaronFuera(base, consulta, filtros, mostrados) {
  if (!mostrados.length) return [];
  const ya = new Set(mostrados.map((p) => p.id));
  const palabras = palabrasDe(consulta);
  const puntos = (p) => puntuarDetalle(p, palabras).puntos;
  const minimo = palabras.length ? Math.min(...mostrados.map(puntos)) : 0;
  return filtrarClasificacion(base.filter(hayParaVender), filtros)
    .filter((p) => !ya.has(p.id) && (!palabras.length || (puntos(p) > 0 && puntos(p) >= minimo)));
}
