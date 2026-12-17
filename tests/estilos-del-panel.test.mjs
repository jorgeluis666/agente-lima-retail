// Las medidas del panel viven en un solo sitio. Esta prueba existe porque lo contrario ya pasó: el
// panel acabó con tres anchos de contenido, cuatro tamaños de párrafo y botones de 37, 40 y 48 px,
// cada módulo con los suyos, y un cliente que pasaba de «Resultados de Venta» a «Anuncios» veía dos
// productos distintos. Lo que se comprueba es el texto del archivo real, como en el resto.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../estilos.css", import.meta.url), "utf8");
const raiz = css.slice(css.indexOf(":root {"), css.indexOf("* { box-sizing"));

test("las medidas están en :root y no sueltas por el archivo", () => {
  for (const token of [
    "--titulo", "--subtitulo", "--texto", "--texto-pequeno", "--texto-alto",
    "--boton-alto", "--boton-texto", "--ancho-contenido", "--pad-contenido", "--campo-texto",
  ]) assert.ok(raiz.includes(token + ":"), "falta " + token + " en :root");
});

test("ningún campo donde se escribe baja de 16 px", () => {
  // No es estética: por debajo de 16, iOS hace zoom solo al tocar el campo. Vale para todos los
  // campos del panel; los dos de Resultados de Venta están en 18 por la misma razón.
  assert.match(raiz, /--campo-texto: 16px;/);
  const campos = [...css.matchAll(/([^{}]*(?:input|textarea|select)[^{}]*)\{([^}]*)\}/g)]
    .filter(([, sel]) => !sel.includes("gate-"))
    .map(([, sel, cuerpo]) => [sel.replace(/\s+/g, " ").trim(), (cuerpo.match(/font-size:\s*(\d+(?:\.\d+)?)px/) || [])[1]])
    .filter(([, px]) => px !== undefined && Number(px) < 16);
  assert.deepEqual(campos, [], "campos por debajo de 16 px, van a hacer zoom en iPhone:\n" +
    campos.map(([s, px]) => "  " + s + " → " + px + "px").join("\n"));

  // Y los que no dicen nada: con `font: inherit` y sin tamaño, el campo se queda con el del padre.
  // Así se me escaparon los dos chats y el buscador, que heredaban 15 px y zumbaban igual.
  const callados = [...css.matchAll(/([^{}]*(?:input|textarea|select)[^{}]*)\{([^}]*)\}/g)]
    .filter(([, sel]) => !sel.includes("gate-"))
    .filter(([, , cuerpo]) => /font(-family)?:/.test(cuerpo) && !/font-size:/.test(cuerpo))
    .map(([, sel]) => sel.replace(/\s+/g, " ").trim());
  assert.deepEqual(callados, [], "estos campos heredan el tamaño del padre; dilo con var(--campo-texto):\n  " +
    callados.join("\n  "));
});

test("título, subtítulo, botón y ancho se reparten desde esas medidas", () => {
  assert.match(css, /\.superior h1 \{ font-size: var\(--titulo\); \}/);
  assert.match(css, /#app h2 \{ font-size: var\(--subtitulo\)/);
  assert.match(css, /#app \{ font-size: var\(--texto\); line-height: var\(--texto-alto\); \}/);
  assert.match(css, /\.boton \{ min-height: var\(--boton-alto\); padding: 0 16px; font-size: var\(--boton-texto\); \}/);
  assert.match(css, /max-width: var\(--ancho-contenido\);\s*\r?\n\s*padding: var\(--pad-contenido\);/);
});

test("los cinco contenedores de módulo son el mismo contenedor", () => {
  // Resultados, Anuncios, Agenda y Usuarios usan .config; Super Admin .admin; Mis Productos
  // .prod-layout; Mejora tu Agente .agente-config; y «Mi negocio» es la vista entera.
  const bloque = css.slice(css.indexOf(".vista > .config,"), css.indexOf("max-width: var(--ancho-contenido)"));
  for (const sel of [".vista > .config", ".vista > .admin", ".vista > .agente-config", ".vista > .prod-layout", ".vista.negocio"]) {
    assert.ok(bloque.includes(sel), "falta " + sel + " en el contenedor común");
  }
});

test("ningún módulo se fija su propio ancho ni su propio tamaño de letra", () => {
  // Lo que importa no es el valor, es que no haya dos. Si alguien vuelve a escribir uno de estos,
  // la pantalla se descuadra con respecto a las otras seis y nadie se entera hasta verlo.
  for (const regla of [
    /\.config \{[^}]*max-width:\s*\d/,
    /\.admin \{[^}]*padding:\s*\d/,
    /\.prod-layout \{[^}]*padding:\s*\d/,
    /\.res \{ font-size/,
    /\.anu \{ font-size/,
    /\.prod \{ font-size/,
  ]) assert.doesNotMatch(css, regla, "un módulo volvió a ponerse lo suyo: " + regla);
});

test("no quedan botones con alto propio", () => {
  // `.boton.pequeno` es la única excepción y está escrita: es para las filas de tabla.
  const sueltos = [...css.matchAll(/^[^@\r\n]*\.boton[^{\r\n]*\{[^}]*(min-height|height):[^}]*\}/gm)]
    .map((m) => m[0])
    .filter((r) => !r.startsWith(".boton {") && !r.startsWith(".boton.pequeno {"));
  assert.deepEqual(sueltos, [], "botones con medida propia:\n" + sueltos.join("\n"));
});

test("en el celular el panel es una columna", () => {
  // El bloque «Al formato de LR Suite» volvía a fijar las dos columnas de 288 px sin condición de
  // ancho y, al ir después, ganaba también en el celular: la barra se quedaba con 288 px y el
  // contenido con 87. Se arregla al final del archivo y aquí se vigila que siga arreglado.
  const movil = css.slice(css.lastIndexOf("@media (max-width: 860px)"));
  assert.match(movil, /\.disposicion \{ grid-template-columns: 1fr; \}/);
});

// ── La lista de los que todavía se ponen su propio tamaño ────────────────────────────────────────
// La unificación dejó el titular, el subtítulo, el párrafo, el botón y el ancho saliendo de `:root`,
// pero el archivo todavía tiene estos tamaños escritos a mano. No es una lista de aprobados: es el
// inventario de lo que queda, y está aquí para que nadie añada uno más sin darse cuenta. Ya pasó una
// vez: «Reiniciar chat» llegó con un párrafo de 14 px que no era ni `--texto` ni `--texto-pequeno`.
//
// Si una regla tuya hace fallar esta prueba, tienes dos salidas honradas: usar la variable que le
// toca, o añadir el selector aquí porque de verdad necesita su tamaño. Lo que no vale es cambiar la
// lista sin mirar.
const CON_TAMANO_PROPIO = [
  // Fuera del panel: la pantalla de carga, la puerta de entrada y las tarjetas de plan.
  ".gate-aviso",
  ".gate-aviso.bueno:not(:empty)",
  ".gate-ayuda",
  ".gate-form button",
  ".gate-form input",
  ".gate-legal",
  ".gate-marca",
  ".gate-pie",
  ".gate-titulo",
  ".marca.grande",
  ".pasos li::before",
  ".pasos span",
  ".plan-ahorro",
  ".plan-precio",
  ".plan-precio small",
  "h1",

  // La barra lateral y el medidor: tienen su escala a propósito, y el contenido se ajustó a ella.
  ".lateral-nombre",
  ".lateral-sitio",
  ".medida-cifra",
  ".medida-nombre",
  ".medidor-cifras",
  ".modulo-contador",
  ".modulo-flecha",
  ".modulo-nombre",
  ".modulo-pie",

  // Dentro del panel: etiquetas, chips, iconos y fichas con escala propia. Deuda pendiente de revisar.
  "#vistaMejora .campos label, #vistaMejora label.campo-ancho",
  "#vistaMejora .config label small",
  ".act-numero",
  ".act-pasos-txt b",
  ".act-pasos-txt small",
  ".admin-conectar label",
  ".admin-cupon-form label",
  ".admin-insignia",
  ".admin-kpi-nombre",
  ".admin-kpi-pie",
  ".admin-sub",
  ".anu-veredicto",
  ".asist-etiqueta",
  ".asist-pantalla label",
  ".asist-resumen",
  ".aviso",
  ".chip",
  ".ciclos .chip",
  ".config label",
  ".config label small",
  ".conversacion-nombre",
  ".conversacion-resumen",
  ".criterio label",
  ".cupon label",
  ".enlace",
  ".estado-wa",
  ".etiqueta",
  ".franja-aviso",
  ".horario-sep",
  ".interruptor",
  ".mensaje",
  ".mensaje-quien",
  ".modo-confirma",
  ".negocio-codigo-cifra",
  ".negocio-vinculo",
  ".paso",
  ".paso-cab p",
  ".paso-nav-titulo",
  ".prod-campo",
  ".prod-campo-etiqueta",
  ".prod-chat .chat-ayuda",
  ".prod-chat .prod-chip",
  ".prod-chat .prod-progreso-texto",
  ".prod-chip",
  ".prod-continuar",
  ".prod-estado",
  ".prod-etiqueta",
  ".prod-foto-vacia",
  ".prod-lapiz",
  ".prod-lapiz-chico",
  ".prod-nombre",
  ".prod-pastilla .prod-foto-marco .prod-foto-vacia",
  ".prod-precio",
  ".prod-progreso-texto",
  ".prod-tabla",
  ".prod-tabla .pequeno",
  ".prod-tabla td",
  ".prod-tabla td::before",
  ".prod-tabla th",
  ".prod-tag",
  '.res-agregar select, .res select, .res input[type="text"], .res input[type="number"]',
  ".res-cant",
  ".res-sin-foto",
  ".soporte-menu small",
  ".usuario",
];

test("nadie añade un tamaño de letra nuevo a mano", () => {
  const sin = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const puestos = new Set();
  for (const [, sel, cuerpo] of sin.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (/font-size:\s*[\d.]/.test(cuerpo)) puestos.add(sel.replace(/\s+/g, " ").trim());
  }
  const nuevos = [...puestos].filter((s) => !CON_TAMANO_PROPIO.includes(s));
  assert.deepEqual(nuevos, [], "tamaño de letra escrito a mano en:\n  " + nuevos.join("\n  ") +
    "\nUsa una variable de :root (--titulo, --subtitulo, --subtitulo-chico, --texto, --texto-pequeno)" +
    "\no añade el selector a CON_TAMANO_PROPIO si de verdad le hace falta el suyo.");

  const idos = CON_TAMANO_PROPIO.filter((s) => !puestos.has(s));
  assert.deepEqual(idos, [], "ya no existen, bórralos de la lista:\n  " + idos.join("\n  "));
});
