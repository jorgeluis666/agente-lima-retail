import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const subir = app.slice(app.indexOf('async function subirFotos('), app.indexOf('async function enviarProd('));

test('al terminar de subir, la flecha de enviar se vuelve a calcular ya sin estar ocupado', () => {
  const fin = subir.slice(subir.indexOf('} finally {'));
  assert.ok(fin.indexOf('refrescarEnvioProd()') > fin.indexOf('prodOcupado = false'));
});

test('mientras sube, el aviso sale grande y dice cuál va', () => {
  assert.match(subir, /avisoProd\("Subiendo foto " \+ \(i \+ 1\) \+ " de " \+ lista\.length \+ "…", false, true\)/);
});

test('al enviar, el texto y las fotos salen de la caja antes de esperar la respuesta, y vuelven si falla', () => {
  const enviar = app.slice(app.indexOf('async function enviarProd('), app.indexOf('async function reiniciarChatProductos('));
  const espera = enviar.indexOf('await llamarCatalogo(');
  assert.ok(enviar.indexOf('prodAdjuntas = [];') < espera);
  assert.ok(enviar.indexOf('$("prodTexto").value = "";') < espera);
  assert.match(enviar, /fotos: enviadas\}/);
  assert.match(enviar.slice(enviar.indexOf('} catch (err) {')), /prodAdjuntas = enviadas;/);
});

test('el tope de fotos cuenta solo las sueltas, no las que ya son de un producto', () => {
  const ts = readFileSync(new URL('../supabase/functions/asistente-catalogo/index.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.doesNotMatch(ts, /b\.subidas\.length >= 40/);
  assert.match(ts, /b\.subidas\.filter\(\(r\) => !enLista\.has\(r\)\)/);
  assert.match(ts, /lr_agente_fotos_sin_uso", \{ p_tenant: tenant, p_rutas: sueltas \}/);
});
