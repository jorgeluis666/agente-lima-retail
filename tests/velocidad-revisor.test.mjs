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

test('nombrar la tarjeta como forma de pago no es pedir datos sensibles', () => {
  const linea = ts.split('\n').find((l) => l.startsWith('const PIDE_DATOS_SENSIBLES'));
  const pide = new Function(linea + 'return PIDE_DATOS_SENSIBLES;')();
  for (const t of ['puedes pagar con yape o tarjeta', 'el link acepta tarjeta de credito', 'te envio el link y pagas con tarjeta']) assert.ok(!pide.test(t), t);
  for (const t of ['pasame el numero de tu tarjeta', 'necesito los datos de la tarjeta', 'me envias la foto de tu tarjeta', 'mandame tu tarjeta', 'cual es tu contrasena', 'dime el cvv']) assert.ok(pide.test(t), t);
});

test('el revisor de la tienda conoce las formas de pago y no rechaza el nombre', () => {
  const f = ts.slice(ts.indexOf('async function revisarComercio('), ts.indexOf('const ESQUEMA_REVISION'));
  assert.match(f, /cobroParaRevisor\(ctx\)/);
  assert.match(f, /llama por su nombre, dalo por bueno/);
});

test('el revisor no piensa con Haiku 5.5 y no manda el campo a otros modelos', () => {
  const linea = ts.split('\n').find((l) => l.startsWith('const sinPensar'));
  const sinPensar = new Function(linea.replace('(modelo: string)', '(modelo)') + 'return sinPensar;')();
  assert.deepEqual(sinPensar('claude-haiku-5-5'), { thinking: { type: 'disabled' } });
  assert.deepEqual(sinPensar('claude-sonnet-5-6'), {});
  assert.equal([...ts.matchAll(/\.\.\.sinPensar\(ctx\.config\.modelo_validacion!\)/g)].length, 2);
});
