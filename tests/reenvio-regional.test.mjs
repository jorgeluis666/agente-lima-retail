import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const f = readFileSync(new URL('../supabase/functions/webhook-whatsapp/index.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const serve = f.slice(f.indexOf('Deno.serve('));

test('el POST se reenvía a la región de la base con x-region, después de validar la firma', () => {
  assert.match(f, /const REGION_BASE = "sa-east-1"/);
  assert.match(f, /"x-region": region/);
  assert.ok(serve.indexOf('firmaValida(') < serve.indexOf('reenviarARegion('), 'primero la firma, después el reenvío');
  assert.ok(serve.indexOf('reenviarARegion(') < serve.indexOf('JSON.parse(cuerpo)'), 'el reenvío va antes de procesar');
});

test('la llamada regional no se reenvía otra vez y pasa la firma intacta', () => {
  assert.match(f, /"x-lr-regional": "1"/);
  assert.match(serve, /if \(!peticion\.headers\.get\("x-lr-regional"\)\)/);
  assert.match(f, /"x-hub-signature-256": firma \?\? ""/);
  assert.match(f, /body: cuerpo/);
  assert.match(f, /Deno\.env\.get\("SB_REGION"\) === region\) return null/);
});

test('si el reenvío falla o la plataforma da 5xx se atiende donde llegó; el resto de respuestas se devuelven', () => {
  assert.match(f, /respuesta\.status >= 500 \? null : respuesta/);
  assert.match(f, /catch \{\s*return null;/);
  assert.match(f, /AbortSignal\.timeout\(/);
});

test('hay un interruptor sin tocar código y el reenvío no lleva datos del cliente', () => {
  assert.match(f, /secreto\("REGION_WEBHOOK", false\)/);
  assert.match(f, /region === "off"\) return null/);
  const trozo = f.slice(f.indexOf('async function reenviarARegion'), f.indexOf('Deno.serve('));
  assert.doesNotMatch(trozo, /anotar\(|console\./, 'el reenvío no escribe el cuerpo en ningún log');
});
