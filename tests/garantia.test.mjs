// La garantía de 7 días y «todo incluido»: lo que se promete en la pantalla de planes.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, existsSync} from 'node:fs';

const leer = (ruta) => readFileSync(new URL(ruta, import.meta.url), 'utf8');
const html = leer('../index.html');

test('la pantalla de planes promete la garantía y dice cómo pedirla', () => {
  const planes = html.slice(html.indexOf('id="planes"'), html.indexOf('bloque-meta'));
  assert.match(planes, /Garantía de 7 días/);
  assert.match(planes, /100&nbsp;% de tu\s+primer pago/);
  assert.match(planes, /Ayuda por WhatsApp/);
});

test('«todo incluido» no promete más de lo que se cumple', () => {
  assert.match(html, /sin costo de instalación, y la IA está incluida hasta tu\s+cupo mensual/);
  // el cobro de Meta sigue explicado aparte: no se oculta
  assert.match(html, /Consumo directo en Meta/);
  assert.doesNotMatch(html, /ilimitad[ao]s? (?:IA|tokens|mensajes)/i);
});

test('la competencia no se nombra en la pantalla', () => {
  assert.doesNotMatch(html, /zolutium|ciro\.pe/i);
});

test('el procedimiento de reembolso existe y cubre cancelar antes de devolver', () => {
  assert.ok(existsSync(new URL('../docs/RUNBOOK-GARANTIA.md', import.meta.url)));
  const doc = leer('../docs/RUNBOOK-GARANTIA.md');
  assert.match(doc, /Cancelar la suscripción/);
  assert.match(doc, /Reembolsar el pago/);
  assert.match(doc, /7 días/);
  assert.ok(doc.indexOf('Cancelar la suscripción') < doc.indexOf('Reembolsar el pago'));
});

test('app.js y estilos.css llevan la misma versión', () => {
  const js = html.match(/app\.js\?v=(\d+)/)[1];
  assert.equal(js, html.match(/estilos\.css\?v=(\d+)/)[1]);
});
