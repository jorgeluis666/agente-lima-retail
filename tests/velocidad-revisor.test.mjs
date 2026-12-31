import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const ts = readFileSync(new URL('../supabase/functions/_shared/asistente.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('negar un descuento no cuenta como ofrecerlo', () => {
  const fuente = ts.slice(ts.indexOf('const sinNegacionesDeOferta'), ts.indexOf('export function reglasDuras'));
  const sinNegaciones = new Function(fuente.replace('(t: string)', '(t)') + 'return sinNegacionesDeOferta;')();
  const ofrece = (t) => /descuento|dscto|rebaja|promocion/.test(sinNegaciones(t));
  for (const t of ['no tengo descuentos para ofrecerte', 'no hay ninguna promocion ahora', 'va sin descuento', 'por dos pares no te rebajamos', 'no puedo descontarte ni hacer rebajas']) assert.ok(!ofrece(t), t);
  for (const t of ['te hago un descuento', 'no te preocupes, te hago descuento', 'no solo tiene descuento', 'llevando dos hay rebaja']) assert.ok(ofrece(t), t);
});

test('el segundo borrador no vuelve a pasar por el revisor', () => {
  const f = ts.slice(ts.indexOf('export async function responder('));
  assert.equal([...f.matchAll(/await revisarMidiendo\(/g)].length, 1);
});

test('el revisor de la tienda ve las reglas del dueño', () => {
  const f = ts.slice(ts.indexOf('async function revisarComercio('), ts.indexOf('const ESQUEMA_REVISION'));
  assert.match(f, /reglasDelDuenoParaRevisor\(ctx\)/);
});
