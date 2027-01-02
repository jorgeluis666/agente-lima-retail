// Estado ligero de la conversación por WhatsApp: qué se ofreció en el último turno y qué modelos se
// mostraron. Con eso un «sí» corto se resuelve sin volver a preguntar al modelo (y sin repetir la
// lista). Funciones puras, sin dependencias: las usan Deno y Node.

const sinTildes = (t) => String(t ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const palabras = (t) => sinTildes(t).replace(/[^a-z0-9ñ\s]/g, " ").split(/\s+/).filter(Boolean);

/** Cuánto dura vivo el estado: pasado ese tiempo un «sí» ya no se refiere a lo que se ofreció. */
export const VIGENCIA_MS = 3 * 60 * 60 * 1000;

const AFIRMA = new Set(["si", "sii", "siii", "sip", "ok", "okey", "okay", "oka", "dale", "claro", "ya", "bueno", "listo", "quiero", "ver", "verlas", "verlos", "verla", "verlo", "manda", "mandame", "mandalas", "mandalos", "envia", "enviame", "enviamelas", "enviamelos", "muestrame", "ensename", "a"]);
const RELLENO = new Set(["por", "favor", "porfa", "gracias", "las", "los", "la", "el", "fotos", "foto", "imagenes", "imagen", "pues", "nomas", "nomás", "me", "las", "de", "mande"]);

/** «Sí», «ok dale», «mándame», «por favor»… sin nombrar ningún modelo. */
export function esAfirmacionCorta(texto) {
  const p = palabras(texto);
  if (!p.length || p.length > 6) return false;
  return p.some((w) => AFIRMA.has(w)) && p.every((w) => AFIRMA.has(w) || RELLENO.has(w));
}

const TODOS = /\b(todos|todas|ambos|ambas|los dos|las dos|los tres|las tres|los 2|los 3)\b/;

/** El rasgo que distingue un modelo de otro en su nombre: «Hoka Clifton 10» → «clifton». */
export function rasgoDe(nombre) {
  const p = palabras(nombre);
  const resto = p.length > 1 ? p.slice(1) : p;
  const letras = resto.filter((w) => /[a-z]/.test(w));
  const lista = letras.length ? letras : resto;
  let mejor = lista[0] || "";
  for (const w of lista) if (w.length > mejor.length) mejor = w;
  return mejor;
}

const aparece = (texto, palabra) => !!palabra && new RegExp(`(^|\\s)${palabra}(\\s|$)`).test(palabras(texto).join(" "));

/** ¿El mensaje ofrece mandar fotos? Pregunta y habla de foto o imagen. */
export function ofreceFotos(texto) {
  const t = sinTildes(texto);
  return /\?/.test(t) && /\b(fotos?|imagenes|imagen)\b/.test(t);
}

/** Los modelos de `vistos` que el texto nombra, en el orden en que aparecen. Solo disponibles y con foto. */
export function modelosOfrecidos(texto, vistos, max = 3) {
  const plano = palabras(texto).join(" ");
  const hallados = [];
  const ya = new Set();
  for (const p of vistos || []) {
    if (!p || !p.producto_id || ya.has(p.producto_id)) continue;
    if (p.disponible === false || p.tiene_foto === false) continue;
    const completo = palabras(p.nombre).join(" ");
    const rasgo = rasgoDe(p.nombre);
    let pos = completo ? plano.indexOf(completo) : -1;
    if (pos < 0 && rasgo) {
      const m = plano.match(new RegExp(`(^|\\s)${rasgo}(\\s|$)`));
      pos = m ? m.index : -1;
    }
    if (pos < 0) continue;
    ya.add(p.producto_id);
    hallados.push({ id: p.producto_id, nombre: p.nombre, pos });
  }
  return hallados.sort((a, b) => a.pos - b.pos).slice(0, max).map(({ id, nombre }) => ({ id, nombre }));
}

/**
 * A qué modelos de `modelos` se refiere el cliente. Devuelve [] si no queda claro (y entonces
 * contesta el modelo de lenguaje, que ve el estado). Solo atiende mensajes cortos y sin pregunta.
 */
export function elegirModelos(texto, modelos) {
  if (!Array.isArray(modelos) || !modelos.length) return [];
  const n = palabras(texto);
  if (!n.length || n.length > 8 || /[?¿]/.test(String(texto))) return [];
  const plano = n.join(" ");
  if (TODOS.test(plano)) return modelos;
  const nombrados = modelos.filter((m) => aparece(plano, rasgoDe(m.nombre)));
  if (nombrados.length) return nombrados;
  if (esAfirmacionCorta(texto)) return modelos;
  return [];
}

/** Los últimos `max` productos distintos, del más antiguo al más reciente: el que se volvió a ver pasa al final. */
export function recientes(lista, max = 12) {
  const porId = new Map();
  for (const p of lista || []) {
    porId.delete(p.producto_id);
    porId.set(p.producto_id, p);
  }
  return [...porId.values()].slice(-max);
}

/** El estado sirve si es de hace poco. */
export function vigente(estado, ahora = Date.now()) {
  const at = Date.parse(estado?.at || "");
  return Number.isFinite(at) && ahora - at <= VIGENCIA_MS;
}

/** Título de un botón de WhatsApp (máximo 20 caracteres): «Hoka Clifton 10» → «Ver Clifton 10». */
export function tituloBoton(nombre) {
  const p = String(nombre || "").trim().split(/\s+/);
  const sin = p.length > 1 ? p.slice(1).join(" ") : p[0];
  let t = `Ver ${sin}`;
  if (t.length <= 20) return t;
  t = t.slice(0, 20);
  const corte = t.lastIndexOf(" ");
  return (corte > 6 ? t.slice(0, corte) : t).trim();
}

/** Las opciones de la oferta para el adaptador de WhatsApp: una por modelo, con el precio como descripción. */
export function opcionesDeModelos(modelos, vistos = []) {
  const precio = new Map((vistos || []).map((p) => [p.producto_id, p.precio_vigente]));
  return (modelos || []).map((m) => ({
    id: `foto_${m.id}`,
    titulo: tituloBoton(m.nombre),
    descripcion: precio.get(m.id) ? String(precio.get(m.id)) : "",
  }));
}

/** La talla que dijo el cliente, la más reciente: «talla 38», «EU 38», o un «38» suelto en un mensaje corto. */
export function tallaDe(textosCliente) {
  for (const t of [...(textosCliente || [])].reverse()) {
    const s = sinTildes(t);
    const m = s.match(/\b(?:talla|tll|eu|size|numero)\s*:?\s*(\d{2}(?:[.,]5)?)\b/) ||
      (s.split(/\s+/).length <= 6 ? s.match(/\b(3[4-9]|4[0-9])\b/) : null);
    if (m) return m[1].replace(",", ".");
  }
  return null;
}

// Distritos de Lima y Callao. «Lima» queda fuera: «en Lima» no dice a dónde va el envío.
// Los nombres largos van antes que los cortos que contienen («San Juan de Miraflores» antes que «Miraflores»).
const DISTRITOS = [
  "San Juan de Lurigancho", "San Juan de Miraflores", "Villa María del Triunfo", "Villa El Salvador", "San Martín de Porres",
  "Santiago de Surco", "Magdalena del Mar", "Carmen de La Legua", "Santa María del Mar", "Punta Hermosa", "Punta Negra",
  "Puente Piedra", "Pueblo Libre", "Jesús María", "La Victoria", "La Molina", "La Perla", "La Punta", "Santa Anita",
  "Santa Rosa", "San Bartolo", "San Borja", "San Isidro", "San Luis", "San Miguel", "Los Olivos", "El Agustino",
  "Miraflores", "Chorrillos", "Carabayllo", "Chaclacayo", "Cieneguilla", "Lurigancho", "Pachacámac", "Pucusana",
  "Surquillo", "Barranco", "Bellavista", "Ventanilla", "Magdalena", "Independencia", "Callao", "Breña", "Comas", "Lince",
  "Lurín", "Rímac", "Surco", "Ancón", "Ate",
].map((nombre) => [nombre, new RegExp(`(^| )${palabras(nombre).join(" ")}( |$)`)]);

/** El distrito que dijo el cliente, el más reciente, o null. */
export function distritoDe(textosCliente) {
  for (const t of [...(textosCliente || [])].reverse()) {
    const plano = palabras(t).join(" ");
    const hallado = DISTRITOS.find(([, patron]) => patron.test(plano));
    if (hallado) return hallado[0];
  }
  return null;
}

/** La marca común a los modelos («Hoka»), o null si hay varias. */
export function marcaDe(productos) {
  // La marca escrita en el producto manda; si falta, la primera palabra del nombre.
  const marcas = new Set((productos || []).map((p) =>
    String(p.datos_registrados?.marca || String(p.nombre || "").trim().split(/\s+/)[0]).trim()
  ).filter(Boolean));
  return marcas.size === 1 ? [...marcas][0] : null;
}

/** Dos textos que dicen lo mismo (repetición): mismas palabras en más del 80 %. */
export function parecidos(a, b) {
  const A = new Set(palabras(a)), B = new Set(palabras(b));
  if (A.size < 4 || B.size < 4) return false;
  let comunes = 0;
  for (const w of A) if (B.has(w)) comunes += 1;
  return comunes / Math.max(A.size, B.size) >= 0.8;
}

/** Las respuestas que mencionan precio, stock, envío o pago se revisan; el resto (conversación) sale directo. */
export function revisionNecesaria(texto) {
  return /\d|disponib|agotad|stock|quedan|ultimo par|ultimos|envio|entrega|garanti|descuent|ofert|gratis|pago|pagar|yape|plin|tarjeta|confirm|reserv|separ|apartar|original|nuevo|nueva/.test(sinTildes(texto));
}

/** Los últimos `n` mensajes, empezando siempre por uno del cliente (la API no admite arrancar por el asistente). */
export function recortarHistorial(previos, n) {
  const ventana = Math.min(12, Math.max(4, Math.trunc(Number(n) || 6)));
  const cola = (previos || []).slice(-ventana);
  while (cola.length > 1 && cola[0].rol !== "cliente") cola.shift();
  return cola;
}

/** El estado como lo ve el modelo en cada turno: corto y en JSON. */
export function resumenDeEstado(estado) {
  if (!estado || typeof estado !== "object") return "";
  const sal = {};
  if (estado.fase) sal.fase = estado.fase;
  if (estado.talla) sal.talla = estado.talla;
  if (estado.marca) sal.marca = estado.marca;
  if (estado.distrito) sal.distrito_que_menciono = estado.distrito;
  if (Array.isArray(estado.modelos) && estado.modelos.length) sal.modelos_mostrados = estado.modelos.map((m) => m.nombre);
  return Object.keys(sal).length ? JSON.stringify(sal) : "";
}

// El revisor solo ve el último mensaje del cliente: sin esto rechazaba por «falta la talla» cuando ya la había dado.
export function tallaParaRevisor(talla) {
  return talla
    ? `# Datos que el cliente ya dio\n- Talla ${talla}. No exijas volver a pedirla, y el mensaje puede hablar de «tu talla».\n\n`
    : '';
}
