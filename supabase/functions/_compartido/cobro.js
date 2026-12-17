// «Cómo cobras»: los datos que el negocio le da a un comprador para pagar. Sin dependencias: lo usan el
// agente de WhatsApp y el asistente del catálogo (Deno) y sus pruebas (Node).
//
// Solo se guarda lo que escribió el dueño. El agente no inventa medios de pago: si un campo está vacío,
// no existe para el cliente.

export const CAMPOS_COBRO = {
  yape: {etiqueta: "Yape", max: 120},
  plin: {etiqueta: "Plin", max: 120},
  banco: {etiqueta: "Cuenta bancaria", max: 240},
  abono: {etiqueta: "Abono para separar el pedido", max: 200},
  link: {etiqueta: "Link de pago", max: 300, url: true},
  otros: {etiqueta: "Otras indicaciones", max: 300},
};

const limpio = (v, max) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);

/** Un link de pago solo vale si es una dirección https sin espacios: lo demás no es un link y el agente no lo da. */
const esLink = (v) => /^https:\/\/[^\s]+$/i.test(v);
const valor = (v, def) => {
  const t = limpio(v, def.max);
  return def.url && t && !esLink(t) ? "" : t;
};

/** Deja solo los campos conocidos, como texto corto. Lo vacío no se guarda. */
export function limpiarCobro(entrada) {
  const crudo = entrada && typeof entrada === "object" && !Array.isArray(entrada) ? entrada : {};
  const salida = {};
  for (const [clave, def] of Object.entries(CAMPOS_COBRO)) {
    const v = valor(crudo[clave], def);
    if (v) salida[clave] = v;
  }
  return salida;
}

/** Lo nuevo pisa campo por campo; un campo en blanco lo borra; lo que no se menciona se queda. */
export function mezclarCobro(actual, nuevo) {
  const base = limpiarCobro(actual);
  const n = nuevo && typeof nuevo === "object" ? nuevo : {};
  for (const [clave, def] of Object.entries(CAMPOS_COBRO)) {
    if (!(clave in n)) continue;
    const v = valor(n[clave], def);
    if (v) base[clave] = v; else delete base[clave];
  }
  return base;
}

/** El texto que lee el agente. Vacío si el negocio no cargó nada. */
export function textoCobro(entrada) {
  const c = limpiarCobro(entrada);
  return Object.entries(CAMPOS_COBRO)
    .filter(([clave]) => c[clave])
    .map(([clave, def]) => `- ${def.etiqueta}: ${c[clave]}`)
    .join("\n");
}
