// Lo que comparten el asistente del catálogo (Deno) y sus pruebas (Node): qué es un producto
// válido, cómo se escribe un precio y qué es una foto aceptable. Sin dependencias.
//
// Aquí se decide lo que la IA NO decide. El modelo propone un producto; esto lo acepta o lo
// rechaza, y lo que sale de aquí es lo único que llega a la base.

/** Fotos por mensaje al asistente. Más de seis revueltas se confunden entre productos y cuestan más. */
export const MAX_FOTOS_POR_TURNO = 6;
/** Fotos que puede tener guardado un mismo producto. */
export const MAX_FOTOS_POR_PRODUCTO = 8;
/** Igual que el límite del bucket `productos-catalogo`. */
export const MAX_BYTES_FOTO = 4 * 1024 * 1024;
/** Tokens LR que se aparta antes de llamar al modelo (visión incluida). */
export const RESERVA_CATALOGO = 4000;

/** `1250` → `S/ 1,250.00`. Siempre dos decimales, coma de miles. */
export function formatoSoles(valor) {
  const n = Number(valor);
  if (!Number.isFinite(n)) return "S/ —";
  const [ent, dec] = Math.abs(n).toFixed(2).split(".");
  return (n < 0 ? "-" : "") + "S/ " + ent.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + "." + dec;
}

/** Precio con el que se vende hoy: la oferta si existe y es menor; si no, el regular. */
export function precioVigente(producto) {
  const oferta = producto.precio_oferta_pen;
  return oferta != null && Number(oferta) > 0 && Number(oferta) < Number(producto.precio_pen)
    ? Number(oferta)
    : Number(producto.precio_pen);
}

/** Importe en soles de lo que escribió el modelo: acepta 45, "45", "45.5"; rechaza lo demás. */
export function aImporte(valor) {
  if (valor === null || valor === undefined || valor === "") return null;
  const n = typeof valor === "number" ? valor : Number(String(valor).replace(",", ".").trim());
  if (!Number.isFinite(n) || n <= 0 || n > 99999999) return NaN;
  return Math.round(n * 100) / 100;
}

const texto = (v, max) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);

// ── Marca ────────────────────────────────────────────────────────────────
// La marca vive en los atributos del producto (clave «marca»): no necesita columna y viaja sola hasta
// el agente de WhatsApp, que la busca y la dice. Si el dueño no la escribe, se saca del nombre cuando
// empieza por una marca conocida («Hoka Mach 6» → Hoka).
const MARCAS = [
  "Hoka", "Brooks", "Saucony", "On", "Autry", "Nike", "Adidas", "Puma", "Asics", "New Balance", "Mizuno",
  "Reebok", "Under Armour", "Salomon", "Skechers", "Converse", "Vans", "Fila", "Jordan", "Merrell",
  "Topo Athletic", "Altra", "Diadora", "Umbro", "Lacoste", "Columbia", "The North Face",
];
const sinTildesCat = (t) => String(t ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** La marca que dice el nombre, si empieza por una conocida; si no, null. */
export function inferirMarca(nombre) {
  const n = sinTildesCat(nombre).replace(/\s+/g, " ").trim();
  for (const m of MARCAS) {
    const k = sinTildesCat(m);
    if (n === k || n.startsWith(k + " ")) return m;
  }
  return null;
}

/** La marca de un producto: la de sus atributos, y si falta, la que dice el nombre. */
export function marcaDeProducto(p) {
  const a = p?.atributos && typeof p.atributos === "object" ? p.atributos : {};
  const clave = Object.keys(a).find((k) => k.toLowerCase() === "marca");
  return (clave && texto(a[clave], 40)) || inferirMarca(p?.nombre) || "";
}

/** Los atributos sin la marca, que tiene su propia columna. */
export function atributosSinMarca(a) {
  return Object.fromEntries(Object.entries(a || {}).filter(([k]) => k.toLowerCase() !== "marca"));
}

// ── Color en español ───────────────────────────────────────────────────────
// La regla principal está en el asistente (mira la foto y lo escribe en español). Esto es el respaldo: si aun
// así llega un color en inglés («White/Grey»), las palabras de colores básicos se pasan a español.
const COLORES_EN = {
  white: "blanco", black: "negro", grey: "gris", gray: "gris", blue: "azul", navy: "azul marino", red: "rojo",
  green: "verde", pink: "rosa", yellow: "amarillo", orange: "naranja", purple: "morado", violet: "violeta",
  brown: "marrón", beige: "beige", cream: "crema", silver: "plateado", gold: "dorado", tan: "beige",
  light: "claro", dark: "oscuro", lime: "verde limón", teal: "turquesa", burgundy: "vino", maroon: "vino",
};
/** Pasa a español las palabras de color básicas; lo que no reconoce lo deja tal cual. */
export function colorEnEspanol(valor) {
  const t = String(valor ?? "");
  if (!/[a-z]/i.test(t)) return t;
  return t.replace(/[A-Za-z]+/g, (w) => COLORES_EN[w.toLowerCase()] ?? w)
    // «azul claro» en vez de «claro azul»: el adjetivo del inglés va antes.
    .replace(/\b(claro|oscuro) ([a-záéíóúñ]+)\b/gi, (_m, adj, color) => color + " " + adj)
    .replace(/\s*\/\s*/g, " / ");
}
const esClaveColor = (k) => /^(color|colour|colores)$/i.test(String(k).trim());

/** «Marca», «MARCA» y «marca» son la misma clave. */
const CLAVES_FIJAS = ["marca", "uso", "pisada", "tonalidad"];
const claveDeAtributo = (k) => {
  const bajas = String(k).trim().toLowerCase();
  return CLAVES_FIJAS.includes(bajas) ? bajas : k;
};

// ── Uso, pisada y tonalidad, y pares disponibles ──────────────────────────
// Viajan en los atributos con claves fijas y valores fijos (el agente de WhatsApp filtra por ellos) y el stock
// es un entero. Lo que no es un valor conocido no se guarda: así el catálogo no se llena de variantes sueltas.
export const USOS = ["deportiva", "vestir", "mixta"];
export const PISADAS = ["neutra", "pronador", "supinador"];
export const TONALIDADES = ["oscura", "clara"];
const SINONIMOS = {
  uso: {deportiva: "deportiva", deportivo: "deportiva", deporte: "deportiva", running: "deportiva",
    vestir: "vestir", vestido: "vestir", urbana: "vestir", urbano: "vestir", casual: "vestir", mixta: "mixta", mixto: "mixta"},
  pisada: {neutra: "neutra", neutro: "neutra", normal: "neutra", "neutra/normal": "neutra",
    pronador: "pronador", pronadora: "pronador", pronacion: "pronador", supinador: "supinador", supinadora: "supinador"},
  tonalidad: {oscura: "oscura", oscuro: "oscura", oscuras: "oscura", oscuros: "oscura",
    clara: "clara", claro: "clara", claras: "clara", claros: "clara"},
};
/** El valor fijo que corresponde a lo que se escribió, o null si no es ninguno. */
export function valorFijo(clave, valor) {
  return SINONIMOS[clave]?.[sinTildesCat(valor).trim()] ?? null;
}
/** Pares disponibles: «» o null = no se controla; entero de 0 a 99999. → {ok, valor} | {ok:false, error}. */
export function leerStock(v) {
  if (v === null || v === undefined || String(v).trim() === "") return {ok: true, valor: null};
  const n = Number(String(v).trim());
  if (!Number.isInteger(n) || n < 0 || n > 99999) return {ok: false, error: "Los pares disponibles son un número entero, de 0 en adelante."};
  return {ok: true, valor: n};
}
/** Deja uso, pisada y tonalidad con su valor fijo; lo que no se reconoce se quita. */
function fijarClasificacion(atributos) {
  for (const clave of ["uso", "pisada", "tonalidad"]) {
    if (!(clave in atributos)) continue;
    const v = valorFijo(clave, atributos[clave]);
    if (v) atributos[clave] = v; else delete atributos[clave];
  }
  return atributos;
}

/**
 * Valida lo que propuso el modelo. Devuelve `{ok:true, producto}` o `{ok:false, falta, error}`.
 * `falta` es lo que hay que preguntar (nombre o precio); `error` es algo que no se puede aceptar.
 * `rutasPermitidas` son las fotos que de verdad existen en el borrador del negocio: el modelo no
 * puede referirse a una que no subió este usuario.
 */
export function validarProducto(entrada, rutasPermitidas = []) {
  const nombre = texto(entrada?.nombre, 120);
  if (nombre.length < 2) return {ok: false, falta: "nombre"};

  const precio = aImporte(entrada?.precio);
  if (precio === null) return {ok: false, falta: "precio"};
  if (Number.isNaN(precio)) return {ok: false, error: "El precio no es válido."};

  const oferta = aImporte(entrada?.oferta);
  if (Number.isNaN(oferta)) return {ok: false, error: "El precio de oferta no es válido."};
  if (oferta !== null && oferta >= precio) {
    return {ok: false, error: "La oferta tiene que ser menor que el precio normal."};
  }

  const fotos = Array.isArray(entrada?.fotos) ? [...new Set(entrada.fotos.map(String))] : [];
  if (fotos.length > MAX_FOTOS_POR_PRODUCTO) {
    return {ok: false, error: `Un producto admite hasta ${MAX_FOTOS_POR_PRODUCTO} fotos.`};
  }
  const permitidas = new Set(rutasPermitidas);
  if (fotos.some((f) => !permitidas.has(f))) return {ok: false, error: "Una foto no es de este negocio."};

  // Los atributos son texto corto (talla, color…): clave y valor, nada anidado ni largo.
  const atributos = {};
  const crudos = entrada?.atributos && typeof entrada.atributos === "object" && !Array.isArray(entrada.atributos)
    ? entrada.atributos : {};
  for (const [k, v] of Object.entries(crudos).slice(0, 12)) {
    const clave = claveDeAtributo(texto(k, 30));
    const valor = Array.isArray(v) ? v.map((x) => texto(x, 30)).filter(Boolean).join(", ") : texto(v, 80);
    if (clave && valor) atributos[clave] = esClaveColor(clave) ? colorEnEspanol(valor) : valor;
  }
  fijarClasificacion(atributos);
  const stock = entrada?.stock === undefined ? undefined : leerStock(entrada.stock);
  if (stock && !stock.ok) return {ok: false, error: stock.error};
  // Sin marca escrita, la que dice el nombre («Hoka Mach 6»).
  if (!atributos.marca) {
    const dicha = inferirMarca(nombre);
    if (dicha) atributos.marca = dicha;
  }

  return {
    ok: true,
    producto: {
      nombre,
      descripcion: texto(entrada?.descripcion, 600) || null,
      precio,
      oferta,
      atributos,
      fotos,
      // Cómo se entrega («envío gratis en Lima», «recojo en tienda»). Solo lo que dijo el dueño.
      entrega: texto(entrada?.entrega, 300) || null,
      // true = en venta; false = agotado. Si el dueño no lo dijo, queda «en venta» (null = no tocar).
      disponible: typeof entrada?.disponible === "boolean" ? entrada.disponible : null,
      // Pares disponibles: ausente = no tocar; null = no lo controla; número = los que hay.
      ...(stock ? {stock: stock.valor} : {}),
    },
  };
}

/** Los seis pasos de la ficha, en el orden en que se le preguntan al dueño. */
export const PASOS_FICHA = [
  "foto_nombre", "precio_oferta", "variantes", "entrega", "disponibilidad", "revision",
];

/**
 * Dónde va la ficha: lo decide el CÓDIGO mirando lo que ya hay, no el modelo. El paso es el primero que
 * falta; si el dueño dijo «no hay» o «no aplica» (`sin`), ese dato cuenta como respondido. Así, si da
 * varios datos juntos, se saltan solos y nunca se repite una pregunta ya contestada.
 *   → {paso 1..6, total 6, pct 0..100, siguiente: clave del paso, hechos: [bool × 5]}
 */
export function progresoFicha(propuesta) {
  const p = propuesta || {};
  const sin = new Set(Array.isArray(p.sin) ? p.sin : []);
  const nombreOk = texto(p.nombre, 120).length >= 2;
  const fotosOk = Array.isArray(p.fotos) && p.fotos.length > 0;
  const precioOk = typeof aImporte(p.precio) === "number" && !Number.isNaN(aImporte(p.precio));
  const ofertaOk = p.oferta !== undefined || sin.has("oferta");     // null = «no hay oferta», ya respondido
  const hechos = [
    nombreOk && fotosOk,
    precioOk && ofertaOk,
    (p.atributos && typeof p.atributos === "object" && Object.keys(p.atributos).length > 0) || sin.has("variantes"),
    texto(p.entrega, 300).length > 0 || sin.has("entrega"),
    typeof p.disponible === "boolean",
  ].map(Boolean);
  const primero = hechos.indexOf(false);
  const paso = primero === -1 ? 6 : primero + 1;
  const hecho = hechos.filter(Boolean).length;
  return {
    paso, total: 6, hechos,
    pct: primero === -1 ? 100 : Math.round((hecho / 5) * 100),
    siguiente: PASOS_FICHA[paso - 1],
  };
}

/** Lo que se le enseña al dueño para confirmar: «Polo azul · M y L · S/ 39.00 en oferta · Antes S/ 45.00». */
export function resumenProducto(p) {
  const partes = [p.nombre];
  const attrs = Object.values(p.atributos || {}).filter(Boolean);
  if (attrs.length) partes.push(attrs.join(" · "));
  partes.push(
    p.oferta != null
      ? `${formatoSoles(p.oferta)} en oferta · Antes ${formatoSoles(p.precio)}`
      : formatoSoles(p.precio),
  );
  if (p.entrega) partes.push(p.entrega);
  if (p.disponible === false || p.stock === 0) partes.push("Agotado");
  else if (p.stock === 1) partes.push("Último par");
  return partes.join(" · ");
}

/** Tipo real de una imagen por sus primeros bytes (no por lo que diga el nombre ni el navegador). */
export function tipoDeImagen(bytes) {
  const b = bytes;
  if (!b || b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
      b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return "image/webp";
  return null;
}

export const EXTENSION = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"};

/** ¿Es una ruta de foto de este negocio? `{tenant}/…` y nada de `..`. */
export function rutaDeNegocio(ruta, tenantId) {
  const r = String(ruta ?? "");
  return r.startsWith(tenantId + "/") && !r.includes("..") && r.length < 200 && /^[\w\-./]+$/.test(r);
}

/** «Talla: M, L; Color: negro» → {Talla: "M, L", Color: "negro"}. Un trozo sin «:» queda como «Dato». */
export function leerAtributos(entrada) {
  const salida = {};
  for (const trozo of String(entrada ?? "").split(/[;\n·]+/).slice(0, 12)) {
    const t = texto(trozo, 120);
    if (!t) continue;
    const i = t.indexOf(":");
    let clave = i > 0 ? claveDeAtributo(texto(t.slice(0, i), 30)) : "Dato";
    const valor = texto(i > 0 ? t.slice(i + 1) : t, 80);
    if (!clave || !valor) continue;
    for (let n = 2; clave in salida; n++) clave = `${clave} ${n}`;
    salida[clave] = esClaveColor(clave) ? colorEnEspanol(valor) : valor;
  }
  return salida;
}

/** Lo contrario, para mostrarlo en el campo de edición. */
export function textoDeAtributos(atributos) {
  return Object.entries(atributos || {}).map(([k, v]) => `${k}: ${v}`).join("; ");
}

/**
 * Cambia campos sueltos de una ficha (lo que el dueño corrige con el lápiz). Cada campo se valida por
 * separado, así una ficha todavía incompleta —sin precio, por ejemplo— también se puede corregir.
 * `rutasPermitidas`: las fotos que ESTE usuario subió; no se puede adjuntar otra.
 * → {ok:true, propuesta} con una copia nueva, o {ok:false, error}.
 */
export function aplicarCampos(propuesta, c, rutasPermitidas = []) {
  const p = {...(propuesta || {})};
  const cambio = c && typeof c === "object" ? c : {};
  if (cambio.nombre !== undefined) {
    const n = texto(cambio.nombre, 120);
    if (n.length < 2) return {ok: false, error: "El nombre es muy corto."};
    p.nombre = n;
  }
  if (cambio.precio !== undefined) {
    const v = aImporte(cambio.precio);
    if (typeof v !== "number" || Number.isNaN(v)) return {ok: false, error: "El precio no es válido."};
    p.precio = v;
  }
  if (cambio.oferta !== undefined) {
    if (cambio.oferta === null || cambio.oferta === "") p.oferta = null;
    else {
      const v = aImporte(cambio.oferta);
      if (typeof v !== "number" || Number.isNaN(v)) return {ok: false, error: "El precio de oferta no es válido."};
      p.oferta = v;
    }
  }
  if (p.oferta != null) {
    const precio = aImporte(p.precio);
    if (typeof precio !== "number" || Number.isNaN(precio)) return {ok: false, error: "Pon primero el precio normal."};
    if (p.oferta >= precio) return {ok: false, error: "La oferta tiene que ser menor que el precio normal."};
  }
  if (cambio.entrega !== undefined) p.entrega = texto(cambio.entrega, 300);
  if (cambio.descripcion !== undefined) p.descripcion = texto(cambio.descripcion, 300) || null;
  if (cambio.atributos !== undefined) {
    // Editar los atributos no borra la marca: tiene su propio campo.
    const marcaPrevia = p.atributos?.marca;
    p.atributos = leerAtributos(cambio.atributos);
    if (!p.atributos.marca && marcaPrevia && cambio.marca === undefined) p.atributos.marca = marcaPrevia;
  }
  if (cambio.marca !== undefined) {
    const m = texto(cambio.marca, 40);
    p.atributos = {...(p.atributos || {})};
    if (m) p.atributos.marca = m; else delete p.atributos.marca;
  }
  if (typeof cambio.disponible === "boolean") p.disponible = cambio.disponible;
  if (cambio.stock !== undefined) {
    const s = leerStock(cambio.stock);
    if (!s.ok) return {ok: false, error: s.error};
    p.stock = s.valor;
  }
  for (const clave of ["uso", "pisada", "tonalidad"]) {
    if (cambio[clave] === undefined) continue;
    p.atributos = {...(p.atributos || {})};
    if (cambio[clave] === null || cambio[clave] === "") { delete p.atributos[clave]; continue; }
    const v = valorFijo(clave, cambio[clave]);
    if (!v) return {ok: false, error: `«${texto(cambio[clave], 30)}» no es un valor válido para ${clave}.`};
    p.atributos[clave] = v;
  }
  let fotos = Array.isArray(p.fotos) ? [...p.fotos] : [];
  if (Array.isArray(cambio.fotos_quitar)) {
    const fuera = new Set(cambio.fotos_quitar.map(String));
    fotos = fotos.filter((f) => !fuera.has(f));
  }
  if (Array.isArray(cambio.fotos_agregar)) {
    const permitidas = new Set(rutasPermitidas);
    for (const f of cambio.fotos_agregar.map(String)) {
      if (!permitidas.has(f)) return {ok: false, error: "Una foto no es de este negocio."};
      if (!fotos.includes(f)) fotos.push(f);
    }
    if (fotos.length > MAX_FOTOS_POR_PRODUCTO) return {ok: false, error: `Un producto admite hasta ${MAX_FOTOS_POR_PRODUCTO} fotos.`};
  }
  // «Poner primera»: la primera foto es la que se ve en la tarjeta y en el catálogo.
  if (typeof cambio.fotos_primera === "string" && fotos.includes(cambio.fotos_primera)) {
    fotos = [cambio.fotos_primera, ...fotos.filter((f) => f !== cambio.fotos_primera)];
  }
  p.fotos = fotos;
  return {ok: true, propuesta: p};
}

// El orden que el dueño dio a la lista «Por aprobar» (arrastrando). Solo reordena: nunca agrega ni quita
// productos, y lo que no aparezca en `ids` conserva su lugar relativo al final.
export function ordenarCola(cola, ids) {
  const lista = Array.isArray(cola) ? cola : [];
  const pedidos = Array.isArray(ids) ? ids.map(String) : [];
  const por = new Map(lista.map((c) => [c.id, c]));
  const nueva = [];
  for (const id of pedidos) {
    if (por.has(id)) { nueva.push(por.get(id)); por.delete(id); }
  }
  for (const c of lista) if (por.has(c.id)) nueva.push(c);
  return nueva;
}

// ── «Empezar de nuevo» escrito en el chat ─────────────────────────────────────
// El dueño escribe «borra el chat» y el asistente tiene que HACERLO, no contestar que no puede. Se
// detecta antes de llamar al modelo: no gasta tokens y no depende de que el modelo entienda. Solo
// cuenta el mensaje entero (corto y sin fotos): «empecemos de nuevo con el polo azul» es una
// conversación, no una orden, y no debe tirar el borrador.
export function pideReiniciar(texto) {
  const t = String(texto ?? "")
    .toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9ñ ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!t || t.length > 70) return false;
  const pre = "(?:(?:por favor|porfa|quiero|quisiera|necesito|puedes|podrias|me gustaria|ahora|ya|hola) )*";
  const objeto = "(?:todo )?(?:el |este |la |mi |nuestro )?(?:chat|conversacion|hilo|historial)(?: actual)?";
  const desdeCero = "(?:de nuevo|otra vez|desde cero|de cero)";
  const cola = "(?: (?:y|para) (?:empezar|comenzar|arrancar) " + desdeCero + ")?";
  const reglas = [
    // «borra / elimina / limpia / vacía / reinicia el chat» (y los typos: «elimna»)
    new RegExp("^" + pre + "(?:borr\\w*|elim\\w*|limpi\\w*|vaci\\w*|reinici\\w*|reset\\w*) " + objeto + cola + "$"),
    // «reiniciar» a secas
    new RegExp("^" + pre + "(?:reinici\\w*|resete\\w*)(?: " + desdeCero + ")?$"),
    // «empezar de nuevo», «comencemos otra vez»
    new RegExp("^" + pre + "(?:emp[ie]\\w*|comen\\w*|arranc\\w*)(?: (?:el chat|la conversacion))? " + desdeCero + "$"),
    new RegExp("^" + pre + "(?:volver|volvamos) a (?:empezar|comenzar)(?: " + desdeCero + ")?$"),
    // «nuevo producto desde cero»
    new RegExp("^" + pre + "(?:nuevo|otro) producto " + desdeCero + "$"),
  ];
  return reglas.some((r) => r.test(t));
}

// ── Carga en lote ─────────────────────────────────────────────────────────────
// Cuando el dueño sube varias fotos y cada una es la ficha de un producto (nombre, precio y talla escritos
// en la imagen), el asistente las lee todas y las manda juntas. Aquí se decide cuáles se aceptan: la IA
// propone, el código valida cada una con las mismas reglas de siempre.

/**
 * `lista` es lo que mandó el modelo; `permitidas` las fotos de este negocio; `cupo` cuántas caben en la lista
 * «Por aprobar»; `existentes` las propuestas que ya están en la lista (para no duplicar por un reintento).
 * → {aceptados: [propuesta], rechazados: [{nombre, motivo}]}
 */
export function productosDeLote(lista, permitidas = [], cupo = 10, existentes = []) {
  const aceptados = [];
  const rechazados = [];
  const buenas = new Set(permitidas);
  const vistos = new Set((existentes || []).map((e) => texto(e?.nombre, 120).toLowerCase()).filter(Boolean));
  for (const crudo of (Array.isArray(lista) ? lista : []).slice(0, 20)) {
    const nombre = texto(crudo?.nombre, 120);
    if (aceptados.length >= cupo) { rechazados.push({nombre, motivo: "La lista «Por aprobar» ya está llena."}); continue; }
    const fotos = (Array.isArray(crudo?.fotos) ? crudo.fotos.map(String) : []).filter((f) => buenas.has(f));
    const propuesta = {
      nombre: crudo?.nombre, precio: crudo?.precio, oferta: crudo?.oferta ?? null,
      descripcion: crudo?.descripcion, atributos: crudo?.atributos, fotos,
      entrega: crudo?.entrega,
      disponible: typeof crudo?.disponible === "boolean" ? crudo.disponible : undefined,
      stock: crudo?.stock,
      sin: crudo?.oferta == null ? ["oferta"] : [],
    };
    const v = validarProducto(propuesta, permitidas);
    if (!v.ok) { rechazados.push({nombre, motivo: v.falta ? `Falta el ${v.falta}.` : (v.error ?? "No es válido.")}); continue; }
    const clave = v.producto.nombre.toLowerCase();
    if (vistos.has(clave)) { rechazados.push({nombre, motivo: "Ya está en la lista."}); continue; }
    vistos.add(clave);
    aceptados.push(propuesta);
  }
  return {aceptados, rechazados};
}

/**
 * Lo que es igual para todos (cómo se entrega, el costo del envío…) se aplica a cada propuesta SOLO donde
 * está vacío: nunca pisa lo que ya leyó de una ficha o lo que el dueño corrigió.
 * → cuántas propuestas cambiaron.
 */
export function aplicarComunes(propuestas, campos) {
  const entrega = texto(campos?.entrega, 300);
  const disponible = typeof campos?.disponible === "boolean" ? campos.disponible : undefined;
  const atributos = campos?.atributos && typeof campos.atributos === "object" && !Array.isArray(campos.atributos) ? campos.atributos : {};
  let cambiadas = 0;
  for (const p of propuestas || []) {
    let cambio = false;
    if (entrega && !texto(p.entrega, 300)) { p.entrega = entrega; cambio = true; }
    if (disponible !== undefined && typeof p.disponible !== "boolean") { p.disponible = disponible; cambio = true; }
    for (const [k, v] of Object.entries(atributos).slice(0, 12)) {
      p.atributos = p.atributos && typeof p.atributos === "object" ? p.atributos : {};
      const clave = claveDeAtributo(k);
      if (!(clave in p.atributos) && texto(v, 80)) { p.atributos[clave] = texto(v, 80); cambio = true; }
    }
    if (cambio) cambiadas++;
  }
  return cambiadas;
}

/** Un producto como lo ve el modelo en el catálogo. Con color y talla distingue dos versiones del mismo nombre. */
export function lineaDeCatalogo(p) {
  const rasgos = ["color", "talla"].map((k) => p.atributos?.[k]).filter(Boolean)
    .map((v) => String(v).replace(/\s+/g, " ").slice(0, 40));
  const oferta = p.precio_oferta_pen ? ` (oferta S/ ${p.precio_oferta_pen})` : "";
  return `- id=${p.id} · ${p.nombre}${rasgos.length ? ` · ${rasgos.join(" · ")}` : ""} · S/ ${p.precio_pen}${oferta}`;
}

/**
 * Antes de que el borrador pase a otro producto del catálogo, lo que tenía va a «Por aprobar» (`pasar`).
 * Sin esto, al editar varios en un mensaje cada uno pisaba al anterior y solo quedaba el último.
 * Devuelve false si no se pudo guardar: entonces no se debe cambiar de producto.
 * Si `id` ya esperaba en la lista, vuelve al borrador con sus cambios y devuelve esa ficha.
 */
export function soltarBorrador(b, id, pasar, maxCola) {
  if (b.propuesta?.nombre && !pasar(b, true) && (b.edita || (b.cola ?? []).length >= maxCola)) return { ok: false };
  const i = (b.cola ?? []).findIndex((c) => c.edita === id);
  if (i < 0) return { ok: true, pendiente: null };
  const [ficha] = b.cola.splice(i, 1);
  return { ok: true, pendiente: ficha.propuesta };
}
