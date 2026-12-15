// Reglas puras de los pedidos: totales, validaciones y textos. Sin dependencias: las usan Deno y Node.
// El TOTAL de verdad lo calcula la base (lr_agente_confirmar_pedido_calc); esto es para validar la
// entrada antes de molestarla y para que la pantalla muestre lo mismo que se va a guardar.

export const METODOS_PAGO = ['yape', 'plin', 'transferencia', 'efectivo', 'otro'];
export const ETIQUETA_METODO = {yape: 'Yape', plin: 'Plin', transferencia: 'Transferencia', efectivo: 'Efectivo', otro: 'Otro'};
export const MAX_LINEAS = 20;
export const MAX_CANTIDAD = 99;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Redondea a céntimos sin los arrastres de coma flotante (0.1 + 0.2). */
export const aCentimos = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

export function subtotalDe(lineas) {
  return aCentimos(lineas.reduce((s, l) => s + Number(l.cantidad) * Number(l.precio_unitario_pen), 0));
}

export const unidadesDe = (lineas) => lineas.reduce((s, l) => s + Number(l.cantidad), 0);

/** Total = subtotal − descuento. Devuelve {ok, total} o {error}. */
export function totalConDescuento(lineas, descuento) {
  const sub = subtotalDe(lineas);
  const d = descuento === '' || descuento == null ? 0 : Number(descuento);
  if (!Number.isFinite(d) || d < 0) return {error: 'El descuento no es válido.'};
  if (lineas.length === 0 || unidadesDe(lineas) === 0) return {error: 'El pedido no tiene productos.'};
  if (aCentimos(d) > sub) return {error: 'El descuento no puede ser mayor que la venta.'};
  return {ok: true, subtotal: sub, descuento: aCentimos(d), total: aCentimos(sub - d)};
}

/** Los productos que llegan del navegador: ids válidos, cantidades enteras, sin repetir. */
export function validarItems(entrada, {permitirCero = false} = {}) {
  if (!Array.isArray(entrada) || entrada.length === 0) return {error: 'Elige al menos un producto.'};
  if (entrada.length > MAX_LINEAS) return {error: `Como máximo ${MAX_LINEAS} productos por pedido.`};
  const vistos = new Set();
  const items = [];
  for (const i of entrada) {
    const id = String(i?.producto_id ?? '');
    if (!UUID.test(id)) return {error: 'Hay un producto que no es válido.'};
    if (vistos.has(id)) return {error: 'Un producto está repetido: suma sus cantidades en una sola línea.'};
    vistos.add(id);
    const c = Number(i?.cantidad);
    if (!Number.isInteger(c) || c < (permitirCero ? 0 : 1) || c > MAX_CANTIDAD) {
      return {error: `La cantidad va de ${permitirCero ? 0 : 1} a ${MAX_CANTIDAD}.`};
    }
    items.push({producto_id: id, cantidad: c});
  }
  return {ok: true, items};
}

export const esMetodoValido = (m) => METODOS_PAGO.includes(m);
export const esClaveValida = (c) => typeof c === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(c);

/** «hace 3 días», para saber cuánto lleva esperando un pedido pendiente. */
export function haceCuanto(iso, ahora = Date.now()) {
  const ms = ahora - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return '';
  const min = Math.floor(ms / 60000);
  if (min < 1) return 'hace un momento';
  if (min < 60) return `hace ${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `hace ${h} h`;
  const d = Math.floor(h / 24);
  return d === 1 ? 'hace 1 día' : `hace ${d} días`;
}
