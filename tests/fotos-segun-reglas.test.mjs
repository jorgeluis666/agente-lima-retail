// Las reglas del negocio deciden cuándo salen las fotos; sin una regla así, primero se conversa.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const ts = readFileSync(new URL('../supabase/functions/_shared/asistente.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const flujo = ts.slice(ts.indexOf('const FLUJO_DE_VENTA = `'), ts.indexOf('const SIN_DAR_VUELTAS'));

test('las reglas del negocio sobre las fotos ganan al flujo fijo', () => {
  assert.match(flujo, /si las reglas del negocio dicen cuándo mandar las imágenes, mandan ellas/);
  assert.match(flujo, /apenas se sabe la talla[\s\S]*enviar_foto por cada producto disponible en esa talla/);
  assert.match(flujo, /no mandes fotos de otra talla sin avisarlo/);
});

test('sin una regla así se sigue conversando antes de mostrar', () => {
  assert.match(flujo, /Sin una regla así, vale esto\. Primero conversa, luego muestra/);
  assert.match(flujo, /SIN fotos todavía/);
});

test('la herramienta de fotos admite el envío que piden las reglas', () => {
  assert.match(ts, /o cuando las reglas del negocio mandan las imágenes sin que las pida/);
});
