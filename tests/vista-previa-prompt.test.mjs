// «Ver lo que el agente lee ahora» (etapa 4 del plan de módulos): el prompt armado para un mensaje de
// ejemplo, de SOLO LECTURA. Lo que se fija aquí: no llama al modelo, sale de las mismas funciones que
// un mensaje real, la cuenta sale del JWT, no enseña lo que no es del negocio y el panel pinta con
// textContent. Las pruebas leen el código fuente porque asistente.ts es de Deno y no se importa desde Node.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const leer = (r) => readFileSync(new URL('../' + r, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const sinComentarios = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

const funcion = sinComentarios(leer('supabase/functions/vista-previa-prompt/index.ts'));
const asistente = leer('supabase/functions/_shared/asistente.ts');
const app = leer('app.js');
const html = leer('index.html');

test('la vista previa no llama al modelo ni escribe nada', () => {
  assert.doesNotMatch(funcion, /anthropic|messages\.create|\bredactar\(|pedir\(/i, 'no toca el modelo');
  assert.doesNotMatch(funcion, /\.(insert|update|upsert|delete|rpc)\(/, 'no escribe ni llama a funciones de la base');
  assert.doesNotMatch(funcion, /fetch\(/, 'no manda nada a ninguna parte');
});

test('arma el prompt con las mismas funciones que un mensaje real', () => {
  assert.match(funcion, /promptParaVistaPrevia\(ctx, mensaje\)/);
  const i = asistente.indexOf('export function promptParaVistaPrevia(');
  assert.ok(i > 0, 'existe promptParaVistaPrevia');
  const cuerpo = asistente.slice(i, asistente.indexOf('\n}\n', i));
  assert.match(cuerpo, /decidirModulos\(ctx,/);
  assert.match(cuerpo, /promptPartes\(ctx\)/);
  // Y redactar usa la MISMA decisión de módulos y de temas, no una copia.
  const r = asistente.indexOf('export async function redactar(');
  assert.match(asistente.slice(r, r + 6000), /decidirModulos\(ctx, mensajes\);/, 'redactar llama a decidirModulos');
});

test('la decisión de módulos y de temas vive en un solo sitio', () => {
  assert.equal(asistente.split('ctx.temasActivos ??=').length - 1, 1, 'los temas se deciden en un solo lugar');
  assert.equal(asistente.split('ctx.modulos ??= elegirModulos(').length - 1, 1, 'y los módulos también');
});

test('la cuenta sale del JWT y de su pertenencia, solo para quien administra', () => {
  assert.match(funcion, /db\.auth\.getUser\(jwt\)/);
  assert.match(funcion, /\.from\("lr_agente_miembros"\)[\s\S]*\.eq\("user_id", user\.id\)[\s\S]*\.in\("rol", \["admin", "agencia"\]\)/);
  assert.doesNotMatch(funcion, /cuerpo\.(tenant|cuenta|cliente)/i, 'el cuerpo no puede decir de quién es la cuenta');
  assert.match(funcion, /miembros\.length > 1/, 'con varias cuentas no adivina');
});

test('sin número ni token de WhatsApp, y sin el material de la agencia', () => {
  assert.match(funcion, /phoneNumberId: "", token: ""/);
  assert.doesNotMatch(funcion, /contextoDe|recursos\.ts/, 'el material de apoyo de la agencia no se enseña');
  const i = asistente.indexOf('export function promptParaVistaPrevia(');
  assert.doesNotMatch(asistente.slice(i, asistente.indexOf('\n}\n', i)), /contextoDe|contextoWa/);
  assert.match(funcion, /no_incluye/, 'y avisa de lo que no incluye');
});

test('el mensaje de ejemplo tiene tope', () => {
  assert.match(funcion, /MAX_MENSAJE = 300/);
  assert.match(funcion, /\.slice\(0, MAX_MENSAJE\)/);
});

test('el panel lo pinta con textContent y de solo lectura', () => {
  const i = app.indexOf('async function verLoQueLee()');
  assert.ok(i > 0, 'existe verLoQueLee');
  const cuerpo = app.slice(i, app.indexOf('\n  }\n', i));
  assert.match(cuerpo, /\/functions\/v1\/vista-previa-prompt/);
  assert.match(cuerpo, /caja\.textContent = /);
  assert.match(cuerpo, /resumen\.textContent = /);
  assert.doesNotMatch(cuerpo, /innerHTML/);
  assert.match(html, /id="vpTexto" hidden/, 'arranca escondida');
  assert.match(html, /<pre class="vista-prompt"/);
  assert.doesNotMatch(html.slice(html.indexOf('id="vpTexto"') - 100, html.indexOf('id="vpTexto"') + 100), /contenteditable/);
});