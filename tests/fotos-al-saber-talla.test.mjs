import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {tallaSola, productosEnTalla} from '../supabase/functions/_compartido/fotostalla.js';

const leer = (r) => readFileSync(new URL('../' + r, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('solo un mensaje que dice la talla y nada más activa el envío', () => {
  for (const t of ['talla 38', 'Que tienes en talla 38 ?', '38', 'hola, qué hay en 38.5']) assert.ok(tallaSola(t), t);
  for (const t of ['hola', 'tienes Hoka en talla 38?', 'negras talla 40', 'cuánto cuesta la talla 38', 'quiero 2']) assert.equal(tallaSola(t), null, t);
});

const p = (nombre, talla, extra = {}) => ({nombre, atributos: {talla}, fotos: ['a'], activo: true, precio_pen: 1, ...extra});

test('entran los disponibles en esa talla que tienen foto', () => {
  const lista = [p('A', 'EU 38'), p('B', '38.5'), p('C', 'EU 40'), p('D', '38', {fotos: []}), p('E', '38', {activo: false}), p('F', '37, 38, 39')];
  assert.deepEqual(productosEnTalla(lista, '38').map((x) => x.nombre), ['A', 'F']);
  assert.deepEqual(productosEnTalla(lista, '38.5').map((x) => x.nombre), ['B']);
});

test('apagado por defecto, en el webhook antes del modelo y con su panel', () => {
  assert.match(leer('supabase/sql/460-fotos-al-saber-talla.sql'), /fotos_al_saber_talla boolean not null default false/);
  assert.match(leer('supabase/functions/_shared/atajo.ts'), /fotos_al_saber_talla !== true \|\| ctx\.prueba\) return false/);
  assert.match(leer('supabase/functions/webhook-whatsapp/index.ts'), /await atajoDeTalla\(/);
  assert.match(leer('app.js'), /campos\.fotos_al_saber_talla = \$\("cfgFotosTalla"\)\.checked/);
  assert.match(leer('app.js'), /ponerNombre\(\);\n    ponerFotosTalla\(\);/);
});

test('por talla sale en carrusel con la pregunta, y las fotos sueltas quedan de respaldo', () => {
  const atajo = leer('supabase/functions/_shared/atajo.ts');
  const f = atajo.slice(atajo.indexOf('export async function atajoDeTalla('), atajo.indexOf('export async function atajoDeFotos('));
  assert.match(f, /ctx\.config\.usar_botones \? await enviarCarrusel\(ctx, cierre, enviados, vistos\) : null/);
  assert.match(f, /\} else \{\n    await prepararFotos/);
});
