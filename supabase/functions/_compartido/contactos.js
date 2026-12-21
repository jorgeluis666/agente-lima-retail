// Eliminar contactos de la bandeja. Funciones puras: las usan Deno (la función) y Node (las pruebas).

export const MAX_CONTACTOS = 100;
export const UMBRAL_CONFIRMAR_ESCRIBIENDO = 10;
export const PALABRA_CONFIRMAR = 'ELIMINAR';

// El teléfono (wa_id) que guarda WhatsApp: dígitos, o un identificador de usuario de Meta. Nada con espacios,
// barras ni comillas.
const TELEFONO = /^[A-Za-z0-9._:-]{3,40}$/;

/** La lista limpia y sin repetidos, o null si está vacía, es demasiado larga o trae algo que no es un teléfono. */
export function telefonosValidos(valor) {
  if (!Array.isArray(valor) || !valor.length || valor.length > MAX_CONTACTOS) return null;
  const salida = [];
  for (const x of valor) {
    if (typeof x !== 'string' || !TELEFONO.test(x)) return null;
    if (!salida.includes(x)) salida.push(x);
  }
  return salida;
}

/** Con muchos contactos no basta un clic: hay que escribir la palabra. */
export function pideEscribir(cantidad) {
  return Number(cantidad) >= UMBRAL_CONFIRMAR_ESCRIBIENDO;
}

/** Texto del aviso, igual para uno que para varios. */
export function textoDeConfirmacion(cantidad, nombre = '') {
  const quien = cantidad === 1 ? (nombre ? `a ${nombre}` : 'este contacto') : `${cantidad} contactos`;
  return `Vas a eliminar ${quien}. Se borran sus mensajes, fotos y audios. No se puede deshacer. ` +
    'Se conservan tus pedidos, las estadísticas de venta y el conteo de clientes del mes.';
}
