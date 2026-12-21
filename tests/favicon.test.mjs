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
