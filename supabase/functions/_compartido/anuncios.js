// Anuncios · lo que no necesita red ni base: fechas, lectura de lo que devuelve Meta y el veredicto
// en palabras. Código puro para poder probarlo sin Meta (ver tests/anuncios.test.mjs).

const LIMA_MS = 5 * 3600 * 1000;

// «AAAA-MM-DD» en hora de Lima, a partir de un instante.
export function diaLima(ms) {
  return new Date(ms - LIMA_MS).toISOString().slice(0, 10);
}

// Rango de días terminado hoy (Lima), con `dias` días contando hoy.
export function rangoDias(dias, ahora = Date.now()) {
  const n = Math.min(Math.max(Math.trunc(Number(dias)) || 7, 1), 90);
  return { desde: diaLima(ahora - (n - 1) * 86400000), hasta: diaLima(ahora), dias: n };
}

// Lo que Meta llama «conversación de mensajes iniciada», que es lo que importa a un negocio de WhatsApp.
const TIPOS_MENSAJE = [
  "onsite_conversion.messaging_conversation_started_7d",
  "onsite_conversion.messaging_first_reply",
];
export function mensajesDe(actions) {
  if (!Array.isArray(actions)) return 0;
  const a = actions.find((x) => x?.action_type === TIPOS_MENSAJE[0]);
  return a ? Math.max(0, Math.trunc(Number(a.value)) || 0) : 0;
}

const entero = (v) => Math.max(0, Math.trunc(Number(v)) || 0);
const importe = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : 0;
};

// Una fila de /insights (nivel anuncio, un día) → lo que se guarda. Descarta lo que no sirve.
export function filaDeMeta(f) {
  const adId = String(f?.ad_id ?? "").trim();
  const dia = String(f?.date_start ?? "").slice(0, 10);
  if (!adId || !/^\d{4}-\d{2}-\d{2}$/.test(dia)) return null;
  return {
    ad_id: adId.slice(0, 40),
    nombre: String(f.ad_name || "Anuncio sin nombre").slice(0, 200),
    campana: f.campaign_name ? String(f.campaign_name).slice(0, 200) : null,
    dia,
    gasto: importe(f.spend),
    impresiones: entero(f.impressions),
    alcance: entero(f.reach),
    clics: entero(f.clicks),
    mensajes: mensajesDe(f.actions),
  };
}

// Solo URLs del Graph de Meta: una página siguiente que apunte a otro sitio no se sigue.
export function paginaSegura(url) {
  try {
    const u = new URL(String(url));
    return u.protocol === "https:" && u.hostname === "graph.facebook.com";
  } catch {
    return false;
  }
}

// La frase que lee el dueño. Solo hechos: no dice «rentable» ni promete nada.
export function veredicto(a) {
  const gasto = Number(a.gasto) || 0;
  const ventas = Number(a.ventas) || 0;
  const mensajes = Number(a.mensajes) || 0;
  const clientes = Number(a.clientes) || 0;
  if (ventas > 0) return { clave: "ventas", texto: ventas === 1 ? "Te trajo 1 venta" : `Te trajo ${ventas} ventas` };
  if (clientes > 0 || mensajes > 0) return { clave: "mensajes", texto: "Trae mensajes, todavía sin ventas confirmadas" };
  if (gasto > 0) return { clave: "nada", texto: "Gastó y no trajo mensajes" };
  return { clave: "sin_datos", texto: "Sin movimiento en estos días" };
}

// Gasto ÷ ventas, solo si hubo ventas.
export function costoPorVenta(gasto, ventas) {
  const v = Number(ventas) || 0;
  return v > 0 ? Math.round(((Number(gasto) || 0) / v) * 100) / 100 : null;
}

// Totales de la cabecera de la pantalla.
export function totales(filas) {
  const t = { gasto: 0, mensajes: 0, ventas: 0, ingresos: 0 };
  for (const f of filas || []) {
    t.gasto += Number(f.gasto) || 0;
    t.mensajes += Number(f.mensajes) || 0;
    t.ventas += Number(f.ventas) || 0;
    t.ingresos += Number(f.ingresos) || 0;
  }
  t.gasto = Math.round(t.gasto * 100) / 100;
  t.ingresos = Math.round(t.ingresos * 100) / 100;
  return { ...t, costoPorVenta: costoPorVenta(t.gasto, t.ventas) };
}
