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
    const clave = texto(k, 30);
    const valor = Array.isArray(v) ? v.map((x) => texto(x, 30)).filter(Boolean).join(", ") : texto(v, 80);
    if (clave && valor) atributos[clave] = valor;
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
    },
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
