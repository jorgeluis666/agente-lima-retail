// Conectar un número es el momento en que una cuenta empieza a poder gastar, y lo que decide a qué
// cliente va el número lo escribe el navegador. O sea que es el sitio del producto donde más barato
// sale equivocarse y más caro cuesta descubrirlo.
//
// Estas pruebas leen los archivos y comprueban el orden y las ausencias. No prueban lógica: prueban
// las cosas que, si se cuelan, no fallan en ninguna parte. Un `tenant_id` leído del cuerpo de la
// petición funciona perfectamente —para quien lo manda—, y una fila escrita antes de canjear el
// `code` deja al motor rechazando mensajes en silencio.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const leer = (ruta) => readFileSync(new URL(ruta, import.meta.url), 'utf8');

const FUNCION = leer('../supabase/functions/conectar-whatsapp/index.ts');
const APP = leer('../app.js');
const INDEX = leer('../index.html');
const CONFIG = leer('../lr-config.js');

test('el cliente sale del token, nunca del cuerpo de la petición', () => {
  // Lo que se lee del cuerpo está escrito a la vista, y son tres cosas. Si algún día aparece ahí un
  // tenant, cualquiera con una sesión podría escribir en la cuenta de otro.
  const cuerpo = FUNCION.match(/let cuerpo: \{[^}]*\}/s);
  assert.ok(cuerpo, 'el cuerpo de la petición se declara con sus campos a la vista');
  assert.doesNotMatch(cuerpo[0], /tenant/i, 'el cuerpo de la petición no trae ningún tenant');

  // Y el que se usa viene de una consulta filtrada por el usuario del token verificado.
  assert.match(FUNCION, /\.eq\("user_id", user\.id\)/,
    'la pertenencia se busca por el usuario que devolvió getUser(jwt)');
  assert.match(FUNCION, /getUser\(jwt\)/, 'el token se verifica con getUser');
});

test('no se escribe nada hasta que Meta ha confirmado', () => {
  const canje = FUNCION.indexOf('oauth/access_token');
  const suscribir = FUNCION.indexOf('subscribed_apps');
  const guardar = FUNCION.indexOf('.from("lr_agente_numeros").upsert');
  const marcar = FUNCION.indexOf('numero_conectado: true');

  assert.ok(canje > 0 && suscribir > 0 && guardar > 0 && marcar > 0,
    'los cuatro pasos están en el archivo');
  assert.ok(canje < guardar, 'el canje del code va antes de escribir el número');
  assert.ok(suscribir < guardar, 'la suscripción a la WABA va antes de escribir el número');
  assert.ok(guardar < marcar, 'la cuenta se marca como conectada después de guardar el número');
});

test('el número que se guarda es uno que Meta dice que es suyo', () => {
  // Sin esto, alguien podría reclamar el phone_number_id de otro cliente. Y como el motor enruta
  // por ese identificador, se quedaría con sus conversaciones.
  assert.match(FUNCION, /\/phone_numbers\?fields=/,
    'se le piden a Meta los números de esa WABA');
  assert.match(FUNCION, /lista\.find\(\(n\) => String\(n\.id\) === phoneNumberId\)/,
    'el número elegido tiene que estar en la lista que devuelve Meta');
  assert.match(FUNCION, /yaEsta\.tenant_id !== tenantId/,
    'un número que ya es de otra cuenta se rechaza');
});

test('el token del cliente no sale de la función', () => {
  // Lo que se devuelve al panel está en los `responder(...)`. El token no puede aparecer en ninguno.
  for (const [, cuerpo] of FUNCION.matchAll(/responder\((\{[^;]*?\}),?\s*\d*\)/gs)) {
    assert.doesNotMatch(cuerpo, /\btoken\b/,
      `una respuesta al panel no puede llevar el token: ${cuerpo.slice(0, 80)}`);
  }
  // Y tampoco a la consola, que la lee cualquiera con acceso al proyecto.
  for (const [, args] of FUNCION.matchAll(/registrar\((.*?)\);/gs)) {
    assert.doesNotMatch(args, /[^.\w]token\b(?!\s*del)/,
      `la bitácora no puede llevar el token: ${args.slice(0, 80)}`);
  }
});

test('el navegador no canjea nada: no puede, y no debe', () => {
  assert.doesNotMatch(APP, /oauth\/access_token/,
    'el canje exige el secreto de la app, y en el navegador no hay secretos');
  assert.doesNotMatch(APP, /client_secret|APP_SECRET/,
    'el secreto de la app no aparece en el navegador');
  assert.match(APP, /\/functions\/v1\/conectar-whatsapp/,
    'el code se manda a la función, que es quien lo canjea');
});

test('solo se escucha a Meta', () => {
  // `message` lo puede disparar cualquier página embebida. Sin comprobar el origen, otra ventana
  // podría decirnos qué número conectar.
  const escucha = APP.slice(APP.indexOf('window.addEventListener("message"'));
  assert.match(escucha.slice(0, 400), /ev\.origin/,
    'el escuchador comprueba de dónde viene el mensaje');
  assert.match(escucha.slice(0, 400), /facebook\\?\.com/,
    'y lo compara contra facebook.com');
});

test('la CSP deja entrar lo justo para Embedded Signup', () => {
  const csp = INDEX.match(/Content-Security-Policy" content="([^"]+)"/)[1];
  assert.match(csp, /script-src[^;]*connect\.facebook\.net/, 'el SDK puede cargarse');
  assert.match(csp, /frame-src[^;]*www\.facebook\.com/, 'la ventana de Meta puede abrirse');
  assert.doesNotMatch(csp, /frame-src 'none'/, 'frame-src ya no es none');
  // Lo que no puede es abrirse a cualquiera.
  assert.doesNotMatch(csp, /script-src[^;]*\*/, 'script-src no admite comodines');
  assert.doesNotMatch(csp, /frame-src[^;]*\*/, 'frame-src no admite comodines');
});

test('los dos identificadores de Meta están puestos y son los públicos', () => {
  const meta = CONFIG.match(/meta: \{(.*?)\}/s)[1];
  assert.match(meta, /appId: "\d{10,}"/, 'el identificador de la app está puesto');
  assert.match(meta, /configId: "\d{10,}"/, 'el de la configuración está puesto');
  // La palabra «secret» sí aparece, y está bien: los comentarios advierten de lo que NO va aquí.
  // Lo que no puede aparecer es un secreto de verdad. Se miran las líneas que asignan algo.
  const asignaciones = CONFIG.split("\n").filter((l) => !l.trim().startsWith("//") && /:\s*"/.test(l));
  for (const linea of asignaciones) {
    assert.doesNotMatch(linea, /sb_secret_|service_role|secret/i,
      `esta línea de lr-config.js asigna algo que parece un secreto: ${linea.trim()}`);
  }
});
