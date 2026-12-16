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
    "--boton-alto", "--boton-texto", "--ancho-contenido", "--pad-contenido",
  ]) assert.ok(raiz.includes(token + ":"), "falta " + token + " en :root");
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
