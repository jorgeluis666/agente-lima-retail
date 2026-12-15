// Páginas públicas que Meta exige para revisar la app: privacidad, condiciones y eliminación de datos.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const leer = (r) => readFileSync(new URL('../' + r, import.meta.url), 'utf8');
const paginas = ['privacidad.html', 'terminos.html', 'eliminacion-de-datos.html'];

test('las tres páginas existen, son públicas y dan un contacto real', () => {
  for (const p of paginas) {
    const h = leer(p);
    assert.match(h, /<html lang="es">/, p);
    assert.match(h, /mailto:hola@limaretail\.com/, p);
    assert.doesNotMatch(h, /noindex/i, p + ' debe poder leerla Meta sin sesión');
    assert.doesNotMatch(h, /<script/i, p + ' es estática, sin código');
  }
});

test('cada página enlaza a las otras dos', () => {
  for (const p of paginas) {
    const h = leer(p);
    for (const otra of paginas) assert.ok(h.includes(otra), `${p} → ${otra}`);
  }
});

test('la eliminación de datos da instrucciones reales y un plazo', () => {
  const h = leer('eliminacion-de-datos.html');
  assert.match(h, /Eliminar mis datos/);
  assert.match(h, /30 días/);
  assert.match(h, /51 949 256 116/);
  assert.match(h, /Summary in English/);
});

test('la privacidad nombra los proveedores y la ley peruana', () => {
  const h = leer('privacidad.html');
  for (const n of ['Meta', 'Supabase', 'Anthropic', 'Mercado Pago']) assert.ok(h.includes(n), n);
  assert.match(h, /29733/);
});

test('las condiciones dicen que el asistente no confirma ventas ni pagos', () => {
  assert.match(leer('terminos.html'), /no confirma ventas ni pagos/i);
});

test('el acceso del sitio enlaza las tres páginas', () => {
  const h = leer('index.html');
  for (const p of paginas) assert.ok(h.includes(`href="${p}"`), p);
});
