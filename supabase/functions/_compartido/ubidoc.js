// Ubicación de la tienda y documentos (PDF) que la IA puede mandar con el «Formato inteligente».
// Funciones puras, sin dependencias: las usan Deno y Node. Los datos los escribe el dueño en el panel.

export const MAX_DOCUMENTOS = 5;
export const MAX_NOMBRE_DOC = 80;
export const MAX_CUANDO_DOC = 160;
export const TOPE_DOC_BYTES = 5 * 1024 * 1024;

const una = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * La ubicación de la tienda tal como está en la configuración, o `null` si no está completa
 * (hacen falta las coordenadas; el nombre y la dirección son opcionales).
 * @param {Record<string, any> | null | undefined} fila
 * @returns {{nombre: string, direccion: string, lat: number, lng: number} | null}
 */
export function ubicacionDe(fila) {
  if (!fila) return null;
  const lat = Number(fila.ubicacion_lat);
  const lng = Number(fila.ubicacion_lng);
  if (fila.ubicacion_lat == null || fila.ubicacion_lng == null || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return { nombre: una(fila.ubicacion_nombre, 120), direccion: una(fila.ubicacion_direccion, 300), lat, lng };
}

/**
 * ¿La ruta del PDF es de ESTE negocio? Debe empezar por su id y la carpeta de documentos, sin saltos de carpeta.
 * @param {unknown} ruta
 * @param {unknown} tenantId
 * @returns {boolean}
 */
export function rutaDeDocumentoValida(ruta, tenantId) {
  const r = String(ruta ?? '');
  return !!tenantId && r.startsWith(String(tenantId) + '/docs/') && !r.includes('..') && r.length <= 200 && /\.pdf$/i.test(r);
}

/**
 * Los documentos de la configuración, limpios: nombre y ruta obligatorios, la ruta del negocio, sin nombres repetidos.
 * @param {unknown} crudo
 * @param {unknown} tenantId
 * @returns {{nombre: string, cuando: string, ruta: string, archivo: string}[]}
 */
export function documentosDe(crudo, tenantId) {
  const salida = [];
  const vistos = new Set();
  for (const d of Array.isArray(crudo) ? crudo : []) {
    const nombre = una(d?.nombre, MAX_NOMBRE_DOC);
    const ruta = String(d?.ruta ?? '');
    if (!nombre || !rutaDeDocumentoValida(ruta, tenantId)) continue;
    const huella = nombre.toLowerCase();
    if (vistos.has(huella)) continue;
    vistos.add(huella);
    salida.push({ nombre, cuando: una(d?.cuando, MAX_CUANDO_DOC), ruta, archivo: una(d?.archivo, 120) });
    if (salida.length >= MAX_DOCUMENTOS) break;
  }
  return salida;
}

/** ¿Los bytes son un PDF? Empieza por «%PDF-». */
export function esPdf(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(0);
  return b.length > 8 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 && b[4] === 0x2d;
}

/** El nombre con el que el cliente recibe el archivo: el del documento, sin caracteres raros y con .pdf. */
export function nombreDeArchivo(nombre) {
  const base = String(nombre ?? 'documento').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'documento';
  return base + '.pdf';
}
