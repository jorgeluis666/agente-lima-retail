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
