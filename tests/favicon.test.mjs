// El sitio lleva su favicon: los enlaces del <head> apuntan a archivos que existen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

test('favicon: enlaces en el head y archivos presentes', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const head = html.slice(0, html.indexOf('</head>'));
  const enlaces = [...head.matchAll(/<link rel="(?:icon|apple-touch-icon)"[^>]*href="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(enlaces.sort(), ['apple-touch-icon.png', 'favicon-192.png', 'favicon-32.png', 'favicon.ico']);
  for (const f of enlaces) assert.ok(existsSync(new URL('../' + f, import.meta.url)), f);
  const png = readFileSync(new URL('../favicon-32.png', import.meta.url));
  assert.equal(png.subarray(1, 4).toString(), 'PNG');
});

test('el botón «Ayuda por WhatsApp» es verde de WhatsApp y algo más ancho que las tarjetas del menú', () => {
  const css = readFileSync(new URL('../estilos.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const bloque = css.slice(css.indexOf('.soporte-menu {\n  display'), css.indexOf('.soporte-menu:hover'));
  assert.match(bloque, /background: var\(--verde-wa\)/);
  assert.match(bloque, /width: calc\(100% \+ 16px\); margin: 0 -8px 12px/);
  assert.match(css, /--verde-wa: #1da851; --verde-wa-oscuro: #178a42/);
  assert.doesNotMatch(bloque, /var\(--azul/);
});
