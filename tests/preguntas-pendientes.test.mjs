import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import '../preguntas.js';

const {pendientes, TIPICAS} = globalThis.LR_AGENTE_PREGUNTAS;

test('sin instrucciones salen todas las frecuentes; lo ya escrito no se vuelve a preguntar', () => {
  assert.equal(pendientes().length, TIPICAS.length);
  const q = pendientes({textos: 'A provincia enviamos por agencia. Aceptamos Yape.'}).map((p) => p.pregunta);
  assert.ok(!q.some((p) => /provincia|medios de pago/.test(p)));
  assert.ok(q.includes('¿Dan boleta o factura?'));
});

test('las consultas reales van primero, sin repetirse ni volver tras responderlas o descartarlas', () => {
  const consultas = [{detalle: 'Pregunta si hay estacionamiento'}, {detalle: 'pregunta si hay  estacionamiento.'}];
  const a = pendientes({consultas});
  assert.deepEqual(a[0], {pregunta: 'Pregunta si hay estacionamiento', origen: 'cliente'});
  assert.equal(a.filter((p) => p.origen === 'cliente').length, 1);
  assert.equal(pendientes({consultas, preguntas: ['Pregunta si hay estacionamiento']}).filter((p) => p.origen === 'cliente').length, 0);
  assert.ok(!pendientes({consultas: [{detalle: 'Quiere saber si dan factura'}]}).some((p) => p.pregunta === '¿Dan boleta o factura?'));
  assert.ok(!pendientes({descartadas: ['¿Venden por mayor?']}).some((p) => p.pregunta === '¿Venden por mayor?'));
});

test('el panel carga las preguntas antes que la app y las pinta al cargar la configuración', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.ok(html.indexOf('preguntas.js') < html.indexOf('app.js?v='));
  assert.match(html, /id="pregPendientes"/);
  const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  assert.match(app, /pintarPreguntas\(\)\.catch/);
  assert.match(app, /#cfgDerivarSi, #asDerivar, \.tema-nombre, \.tema-palabras/);
  assert.match(app, /closest\("#cfgDerivarSiFilas"\)/);
});
