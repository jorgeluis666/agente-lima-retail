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

test('el descuento que escribió el dueño se puede decir; otro no', () => {
  const fuente = ts.slice(ts.indexOf('const quitarOfertaDelDueno'), ts.indexOf('const sinNegacionesDeOferta')).replace(/^\/\/.*$/gm, '');
  const quitar = new Function(fuente.replace('(borrador: string, delDueno: string)', '(borrador, delDueno)') + 'return quitarOfertaDelDueno;')();
  const regla = 'el unico descuento es de 20 soles en el total al llevar dos pares';
  const ofrece = (t) => /descuento|rebaja/.test(quitar(t, regla));
  for (const t of ['si llevas dos pares, el total tiene s/ 20 de descuento', 'llevando dos te damos 20 soles de descuento', 'hay un descuento de s/ 20 por dos pares']) assert.ok(!ofrece(t), t);
  for (const t of ['te doy s/ 50 de descuento', 'tiene 120 soles de descuento', 'hay un descuento de s/ 200', 'te hago un descuento']) assert.ok(ofrece(t), t);
  assert.ok(/descuento/.test(quitar('s/ 20 de descuento', 'no hacemos descuentos')));
});
