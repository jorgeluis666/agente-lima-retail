// Reglas puras de «Mi negocio»: periodos, planes de oferta, textos de las propuestas y lectura de
// «Confirmar 42». Sin dependencias del servidor: las usan Deno y Node (y los tests).
//
// Una regla que organiza todo el archivo: el MODELO NO ESCRIBE NÚMEROS. Los importes, las listas de
// productos afectados y los textos de confirmación salen de aquí, calculados con datos de la base, y
// se pegan tal cual en la respuesta. El modelo decide qué quiere el dueño; el código dice cuánto es.
import { normalizar, palabrasDe, precioVigente, soles } from "./comercio.js";
import { aCentimos, ETIQUETA_METODO, METODOS_PAGO, MAX_CANTIDAD, MAX_LINEAS } from "./pedidos.js";

export { soles };

// ── Tiempo ─────────────────────────────────────────────────────────────────
// Lima no tiene horario de verano: es UTC−5 todo el año. Se calcula con un desplazamiento fijo para
// no depender de datos de zona horaria dentro de la función. Si algún día un negocio configura otra
// zona, es aquí donde se cambia.
const LIMA_MS = -5 * 3600 * 1000;
const DIA_MS = 86400000;

/** Medianoche (hora de Lima) del día que contiene a `ts`, como milisegundos UTC. */
export function medianocheLima(ts) {
  const local = ts + LIMA_MS;
  return Math.floor(local / DIA_MS) * DIA_MS - LIMA_MS;
}

/** Lunes 00:00 de Lima de la semana de `ts`. */
export function lunesLima(ts) {
  const m = medianocheLima(ts);
  const diaSemana = new Date(m + LIMA_MS).getUTCDay(); // 0 domingo … 6 sábado, en hora local
  const atras = (diaSemana + 6) % 7; // lunes = 0
  return m - atras * DIA_MS;
}

export const PERIODOS = ["hoy", "esta_semana", "semana_anterior", "ultimos_7_dias", "este_mes"];

/**
 * El rango de un periodo, con fechas explícitas para poder decirlas en voz alta.
 * `comparacion` (solo en esta_semana): la semana anterior COMPLETA y su mismo tramo, porque comparar
 * una semana a medias contra una completa engaña, y hay que decir cuál de las dos se está viendo.
 */
export function rangoPeriodo(periodo, ahora = Date.now()) {
  const hoy0 = medianocheLima(ahora);
  if (periodo === "hoy") return { desde: hoy0, hasta: ahora, etiqueta: "hoy" };
  if (periodo === "ultimos_7_dias") {
    return { desde: hoy0 - 6 * DIA_MS, hasta: ahora, etiqueta: "los últimos 7 días" };
  }
  if (periodo === "este_mes") {
    const l = new Date(ahora + LIMA_MS);
    const desde = Date.UTC(l.getUTCFullYear(), l.getUTCMonth(), 1) - LIMA_MS;
    return { desde, hasta: ahora, etiqueta: "este mes" };
  }
  const lunes = lunesLima(ahora);
  if (periodo === "semana_anterior") {
    return { desde: lunes - 7 * DIA_MS, hasta: lunes, etiqueta: "la semana pasada (lunes a domingo)" };
  }
  if (periodo === "esta_semana") {
    return {
      desde: lunes,
      hasta: ahora,
      etiqueta: "esta semana (desde el lunes hasta ahora)",
      comparacion: {
        completa: { desde: lunes - 7 * DIA_MS, hasta: lunes },
        mismoTramo: { desde: lunes - 7 * DIA_MS, hasta: ahora - 7 * DIA_MS },
      },
    };
  }
  return null;
}

/** «lun 14 dic» en hora de Lima, para decir de qué días se habla. */
export function fechaCorta(ts) {
  const d = new Date(ts + LIMA_MS);
  const dias = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
  const meses = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
  return `${dias[d.getUTCDay()]} ${d.getUTCDate()} ${meses[d.getUTCMonth()]}`;
}

// ── Ventas ─────────────────────────────────────────────────────────────────
/** Suma de pedidos confirmados vigentes dentro de [desde, hasta). Anulados no entran. */
export function sumarVentas(pedidos, desde, hasta) {
  let total = 0;
  let n = 0;
  for (const p of pedidos) {
    if (p.estado !== "confirmado") continue;
    const t = Date.parse(p.confirmado_at);
    if (!Number.isFinite(t) || t < desde || t >= hasta) continue;
    total += Number(p.total_final_pen) || 0;
    n += 1;
  }
  return { total: aCentimos(total), pedidos: n };
}

// ── Ofertas masivas ────────────────────────────────────────────────────────
/** ¿El producto coincide con TODAS las palabras del filtro (nombre, descripción o atributos)? */
export function coincide(producto, palabras) {
  if (!palabras.length) return true;
  const pajar = normalizar(
    [producto.nombre, producto.descripcion_comercial, JSON.stringify(producto.atributos ?? {})].join(" "),
  );
  return palabras.every((p) => pajar.includes(p));
}

/**
 * Qué pasaría al poner `precio` de oferta a los productos que cumplen el filtro.
 * Se excluye, con motivo dicho en claro, lo que no se debe tocar:
 *   · agotados o eliminados;
 *   · los que ya cuestan igual o menos que el precio pedido en su precio normal;
 *   · los que ya tienen una oferta vigente igual o menor (no se sube un precio «en oferta»).
 */
export function planearOferta(productos, { filtro = "", precio }) {
  const nuevo = aCentimos(precio);
  const palabras = palabrasDe(filtro);
  const afectados = [];
  const excluidos = [];
  for (const p of productos) {
    if (p.archivado_at || !coincide(p, palabras)) continue;
    if (p.activo === false) { excluidos.push({ nombre: p.nombre, motivo: "está agotado" }); continue; }
    if (!(nuevo < Number(p.precio_pen))) {
      excluidos.push({ nombre: p.nombre, motivo: `su precio normal (${soles(p.precio_pen)}) no es mayor que ${soles(nuevo)}` });
      continue;
    }
    const vigente = precioVigente(p);
    if (vigente <= nuevo) {
      excluidos.push({ nombre: p.nombre, motivo: `ya tiene una oferta de ${soles(vigente)}` });
      continue;
    }
    afectados.push({ producto_id: p.id, nombre: p.nombre, antes: vigente, oferta: nuevo });
  }
  return { afectados, excluidos, precio: nuevo };
}

export function textoOferta(numero, plan) {
  const l = [];
  l.push(`Esto es lo que cambiaría (propuesta ${numero}):`);
  for (const a of plan.afectados) l.push(`• ${a.nombre}: ${soles(a.antes)} → ${soles(a.oferta)}`);
  if (plan.excluidos.length) {
    l.push("No se tocan:");
    for (const e of plan.excluidos) l.push(`• ${e.nombre}: ${e.motivo}`);
  }
  l.push(`Si está bien, responde: Confirmar ${numero}`);
  return l.join("\n");
}

export function resultadoOferta(r) {
  const n = Number(r?.aplicados ?? 0);
  const pedidos = Number(r?.solicitados ?? n);
  if (n === 0) return "No se cambió ningún precio: los productos ya no cumplían las condiciones. Pídeme la lista de nuevo.";
  const resto = pedidos > n ? ` (${pedidos - n} ya no cumplían y se dejaron igual)` : "";
  return `Listo: puse ${n} ${n === 1 ? "producto" : "productos"} en oferta${resto}. Ya lo ve tu agente de WhatsApp.`;
}

// ── Ventas por chat ────────────────────────────────────────────────────────
/**
 * Valida las líneas de una venta dicha por el dueño. `resolver(entrada)` devuelve el producto del
 * catálogo o null. Devuelve {error} con una frase para el dueño, o {ok, lineas, descuento, total}.
 */
export function planearVenta(entradas, metodo, resolver) {
  if (!METODOS_PAGO.includes(metodo)) {
    return { error: "Falta saber cómo pagó el cliente: Yape, Plin, transferencia, efectivo u otro." };
  }
  if (!Array.isArray(entradas) || entradas.length === 0) return { error: "Dime qué producto vendiste." };
  if (entradas.length > MAX_LINEAS) return { error: `Como máximo ${MAX_LINEAS} productos por venta.` };
  const lineas = [];
  const vistos = new Set();
  let catalogo = 0;
  let acordado = 0;
  for (const e of entradas) {
    const cantidad = Number(e?.cantidad ?? 1);
    if (!Number.isInteger(cantidad) || cantidad < 1 || cantidad > MAX_CANTIDAD) {
      return { error: `La cantidad va de 1 a ${MAX_CANTIDAD}.` };
    }
    const p = resolver(e);
    if (!p) return { error: `No encontré «${e?.nombre ?? "ese producto"}» en tu catálogo, o hay más de uno parecido. Dime cuál es.` };
    if (vistos.has(p.id)) return { error: `«${p.nombre}» aparece dos veces: dime la cantidad total en una sola línea.` };
    vistos.add(p.id);
    const vigente = precioVigente(p);
    const precio = e?.precio_unitario == null || e.precio_unitario === "" ? vigente : aCentimos(e.precio_unitario);
    if (!(precio > 0)) return { error: `El precio de «${p.nombre}» no es válido.` };
    if (precio > vigente) {
      return { error: `Dijiste ${soles(precio)} por «${p.nombre}», pero en tu catálogo vale ${soles(vigente)}. Registra esa venta desde Resultados de Venta o corrige el precio del producto.` };
    }
    catalogo += cantidad * vigente;
    acordado += cantidad * precio;
    lineas.push({ producto_id: p.id, nombre: p.nombre, cantidad, precio, catalogo: vigente });
  }
  return {
    ok: true,
    lineas,
    metodo,
    descuento: aCentimos(catalogo - acordado),
    total: aCentimos(acordado),
  };
}

export function textoVenta(numero, plan) {
  const l = [`Voy a registrar esta venta (propuesta ${numero}):`];
  for (const x of plan.lineas) l.push(`• ${x.cantidad} × ${x.nombre} a ${soles(x.precio)}`);
  l.push(`Total: ${soles(plan.total)} · Pago: ${ETIQUETA_METODO[plan.metodo]}`);
  l.push(`Si está bien, responde: Confirmar ${numero}`);
  l.push(`Si te equivocaste, dime el cambio y la reemplazo.`);
  return l.join("\n");
}

export function resultadoVenta(r, metodo) {
  const total = soles(r?.total);
  const u = Number(r?.unidades ?? 0);
  return `Listo: venta registrada. ${u} ${u === 1 ? "unidad" : "unidades"} por ${total}${metodo ? " (" + (ETIQUETA_METODO[metodo] ?? metodo) + ")" : ""}. Ya cuenta en Resultados de Venta.`;
}

// ── Leer la orden del dueño ───────────────────────────────────────────────
/**
 * «Confirmar 42», «confirmo 42», «sí, confirmar 42», «Cancelar 42». Solo cuenta si hay un NÚMERO:
 * un «sí» suelto o un «dale» no confirma nada, porque no dice qué. El número lo pone el servidor y
 * el dueño lo repite: es la prueba de que vio lo que va a pasar.
 */
export function leerOrden(texto) {
  const t = normalizar(texto);
  const m = t.match(/^(?:si\s+|ok\s+|dale\s+)?(confirmar|confirmo|confirma|cancelar|cancela|cancelo|descartar|descarta)\s*(?:la\s+|el\s+)?(?:propuesta\s+|numero\s+|n\s+)?(\d{1,6})$/);
  if (!m) return null;
  return { tipo: /^conf/.test(m[1]) ? "confirmar" : "cancelar", numero: Number(m[2]) };
}

/** Frases de la base escritas para personas → lo que se le dice al dueño. */
export function textoMotivo(motivo) {
  switch (motivo) {
    case "no_existe": return "No encuentro esa propuesta. Revisa el número o pídemelo de nuevo.";
    case "vencida": return "Esa propuesta venció (pasaron más de 30 minutos). Pídemelo de nuevo y la rehago.";
    case "invalidada": return "Esa propuesta ya fue reemplazada por otra más nueva. Confirma la última.";
    case "cancelada": return "Esa propuesta ya estaba cancelada.";
    case "sin_permiso": return "Solo quien administra el negocio puede confirmar cambios.";
    default: return "No se pudo aplicar. No se cambió nada.";
  }
}
