// «Mejora tu Agente» lleva a «Mis Productos» (donde está el asistente de carga) solo en negocios que venden.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const leer = (r) => readFileSync(new URL(r, import.meta.url), 'utf8');

test('el acceso a Mis Productos: enlace oculto por defecto y visible solo en tiendas', () => {
  const html = leer('../index.html');
  assert.match(html, /<a class="paso" href="#productos" id="pasoProductosEnlace" hidden>Cargar productos →<\/a>/);
  const app = leer('../app.js');
  assert.match(app, /\$\("pasoProductosEnlace"\)\.hidden = modoActual\(\) !== "ecommerce"/);
});

test('Reiniciar chat limpia el borrador, las fotos sueltas y las adjuntas, también por mensaje, sin tocar lo guardado', () => {
  const srv = leer('../supabase/functions/asistente-catalogo/index.ts');
  const f = srv.slice(srv.indexOf('async function reiniciarChat'), srv.indexOf('async function limpiarHuerfanas') > 0 ? srv.indexOf('// Fotos del borrador de este usuario con más de 7 días') : undefined);
  assert.match(f, /nuevoBorrador\(b\.ultimo_guardado\)/);
  assert.match(f, /lr_agente_fotos_sin_uso/, 'solo borra fotos que ningún producto usa');
  assert.doesNotMatch(f, /lr_agente_productos/, 'no toca los productos guardados');
  assert.doesNotMatch(f, /registrarUso|consumo/, 'no toca el consumo de Tokens LR');
  assert.match(srv, /!trajoFotos && pideReiniciar\(mensaje\)\) \{\s*const limpio = await reiniciarChat\(tenant, userId\)/);
  const app = leer('../app.js');
  assert.match(app, /accion: "reiniciar"\}\);\s*prodBorrador = r\.borrador;\s*prodAdjuntas = \[\];/);
});

test('versiones de app.js y estilos.css iguales', () => {
  const h = leer('../index.html');
  assert.equal(h.match(/app\.js\?v=(\d+)/)[1], h.match(/estilos\.css\?v=(\d+)/)[1]);
});
