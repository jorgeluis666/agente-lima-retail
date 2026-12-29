// Varias fotos en una respuesta: se suben a la vez y se mandan de una en una, en el orden pedido.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const leer = (r) => readFileSync(new URL(r, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const comercio = leer('../supabase/functions/_shared/comercio.ts');
const asistente = leer('../supabase/functions/_shared/asistente.ts');
const atajo = leer('../supabase/functions/_shared/atajo.ts');

test('preparar no manda nada: solo sube, sin repetir ni volver a lo ya enviado', () => {
  const preparar = comercio.slice(comercio.indexOf('export async function prepararFotos'), comercio.indexOf('export async function enviarFotoProducto'));
  assert.match(preparar, /new Set\(/);
  assert.match(preparar, /!ctx\.efectos\?\.\[`foto:\$\{id\}`\]/);
  assert.match(preparar, /Promise\.allSettled/);
  assert.doesNotMatch(preparar, /enviarMedia|guardarMensajePropio|anotarEvento/);
});

test('el envío usa la foto ya subida y, si no la hay, la sube', () => {
  assert.match(comercio, /ctx\.fotosPreparadas\?\.get\(id\) \?\? subirFoto\(ctx, id\)/);
});

test('el agente y el atajo preparan las fotos antes del bucle que las manda en orden', () => {
  assert.ok(asistente.indexOf('await prepararFotos(') < asistente.indexOf('for (const uso of usos)'));
  assert.match(asistente, /anotarHerramienta\(ctx, "subir_fotos"/);
  assert.ok(atajo.indexOf('await prepararFotos(') < atajo.indexOf('await enviarFotoProducto('));
});
