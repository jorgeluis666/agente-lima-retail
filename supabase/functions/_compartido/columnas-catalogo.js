// Columnas de la tabla del catálogo: lo comparten el asistente de carga (Deno) y sus pruebas (Node).
// El dato de cada producto vive en `atributos.<clave>`; aquí solo se decide qué columnas hay y en qué orden.
// Sin dependencias.

export const MAX_COLUMNAS_CATALOGO = 12; // personalizadas; el tope de la base es mayor para dejar lugar a las base
export const TIPOS_COLUMNA = ["texto", "numero", "lista"];

/** Columnas que vienen con el panel: se pueden mover y ocultar, no borrar. */
export const COLUMNAS_BASE = [
  { key: "marca", label: "Marca" },
  { key: "precio", label: "Precio / Oferta" },
  { key: "atributos", label: "Atributos" },
  { key: "entrega", label: "Envío y condiciones" },
];
/** Claves que una columna personalizada no puede usar. */
const RESERVADAS = new Set(["foto", "producto", "nombre", "estado", "acciones", ...COLUMNAS_BASE.map((c) => c.key)]);

/** «Tipo de pisada» → «tipo de pisada». Es la clave con la que se guarda el dato en `atributos`. */
export function claveDeColumna(label) {
  return String(label ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().slice(0, 40);
}

export const limpiarNombre = (v) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, 30);

/** La lista guardada, completa y en orden: las base que falten se agregan y las raras se descartan. */
export function completarColumnas(guardadas) {
  const vistas = new Set();
  const salida = [];
  for (const c of Array.isArray(guardadas) ? guardadas : []) {
    if (!c || typeof c !== "object") continue;
    const key = String(c.key ?? "");
    const base = COLUMNAS_BASE.find((b) => b.key === key);
    if (vistas.has(key) || (!base && (!key || RESERVADAS.has(key) || key !== claveDeColumna(key)))) continue;
    const label = base ? base.label : limpiarNombre(c.label);
    if (!label) continue;
    vistas.add(key);
    salida.push({
      key, label, base: !!base,
      tipo: base ? "texto" : (TIPOS_COLUMNA.includes(c.tipo) ? c.tipo : "texto"),
      visible: c.visible !== false,
      orden: Number.isFinite(Number(c.orden)) ? Number(c.orden) : 999,
    });
  }
  salida.sort((a, b) => a.orden - b.orden);
  for (const b of COLUMNAS_BASE) {
    if (!vistas.has(b.key)) salida.push({ key: b.key, label: b.label, base: true, tipo: "texto", visible: true, orden: 999 });
  }
  return salida.slice(0, 16).map((c, i) => ({ ...c, orden: i + 1 }));
}

/**
 * Agrega una columna. `despues_de` puede ser el nombre o la clave de otra columna; sin él va al final.
 * Devuelve { ok, columnas, columna } o { ok:false, error } con un motivo que se le puede decir al dueño.
 */
export function agregarColumna(guardadas, { label, tipo, despues_de } = {}) {
  const nombre = limpiarNombre(label);
  const key = claveDeColumna(nombre);
  if (!nombre || !key) return { ok: false, error: "Falta el nombre de la columna." };
  if (RESERVADAS.has(key)) return { ok: false, error: "«" + nombre + "» ya es una columna de la tabla." };
  const actuales = completarColumnas(guardadas);
  const hechas = actuales.filter((c) => !c.base);
  const repetida = actuales.find((c) => c.key === key);
  if (repetida) return { ok: true, ya_existia: true, columnas: actuales.map((c) => (c.key === key ? { ...c, visible: true } : c)), columna: repetida };
  if (hechas.length >= MAX_COLUMNAS_CATALOGO) return { ok: false, error: "Ya hay " + MAX_COLUMNAS_CATALOGO + " columnas propias, que es el máximo. Elimina una antes de crear otra." };
  const nueva = { key, label: nombre, base: false, tipo: TIPOS_COLUMNA.includes(tipo) ? tipo : "texto", visible: true, orden: 0 };
  const ref = despues_de ? claveDeColumna(despues_de) : "";
  const i = ref ? actuales.findIndex((c) => c.key === ref || claveDeColumna(c.label) === ref) : -1;
  const lista = [...actuales];
  lista.splice(i >= 0 ? i + 1 : lista.length, 0, nueva);
  const columnas = lista.map((c, k) => ({ ...c, orden: k + 1 }));
  return { ok: true, columnas, columna: columnas.find((c) => c.key === key) };
}

/** Cuántos productos ya traen ese dato en `atributos` (sin distinguir mayúsculas ni tildes en la clave). */
export function contarConDato(productos, key) {
  return (productos ?? []).filter((p) =>
    Object.entries(p?.atributos && typeof p.atributos === "object" ? p.atributos : {})
      .some(([k, v]) => claveDeColumna(k) === key && String(v ?? "").trim())).length;
}
