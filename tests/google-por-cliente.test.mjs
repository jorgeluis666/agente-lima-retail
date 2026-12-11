// La cuenta de Google es de cada cliente, y eso tiene un fallo escondido que no da ningún error.
//
// `google.ts` cacheaba el access token en una variable del módulo. Con una sola cuenta —la de la
// agencia— era correcto. Con una cuenta por cliente, un isolate caliente le serviría a un cliente
// el token de otro, y ese token abre el calendario ajeno: se verían sus horas ocupadas y se
// crearían citas en su agenda. No lanza ninguna excepción y no deja rastro en la bitácora.
//
// Por eso esto se prueba leyendo el archivo: el fallo no se manifiesta en una llamada suelta, solo
// bajo carga y entre dos clientes distintos.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const leer = (ruta) => readFileSync(new URL(ruta, import.meta.url), 'utf8');

const GOOGLE = leer('../supabase/functions/_shared/google.ts');
const ASISTENTE = leer('../supabase/functions/_shared/asistente.ts');
const DATOS = leer('../supabase/functions/_shared/datos.ts');
const FUNCION = leer('../supabase/functions/conectar-google/index.ts');
const SQL = leer('../supabase/sql/90-google.sql');
const APP = leer('../app.js');

test('el access token se guarda por cuenta, no en una variable suelta', () => {
  assert.match(GOOGLE, /const tokens = new Map</,
    'el caché va por refresh token');
  assert.doesNotMatch(GOOGLE, /^let token = "";/m,
    'no queda la variable del módulo que servía el token de uno a otro');
  assert.match(GOOGLE, /tokens\.get\(acceso\.refreshToken\)/,
    'y se busca con la credencial de quien pregunta');
});

test('ninguna llamada a Google se queda sin decir de quién es', () => {
  // `accessToken()` sin argumento es exactamente el descuido que vuelve a juntar las cuentas.
  assert.doesNotMatch(GOOGLE, /accessToken\(\)/, 'accessToken siempre recibe el acceso');
  assert.doesNotMatch(GOOGLE, /llamar\(\s*["`]/, 'llamar también');

  // Y el refresh token nunca sale de un secreto del proyecto: ese era el modelo viejo.
  assert.doesNotMatch(GOOGLE, /secreto\("GOOGLE_REFRESH_TOKEN"\)/,
    'el refresh token es del cliente, no del proyecto');
});

test('el asistente pasa la cuenta del cliente en las tres llamadas', () => {
  const miradas = [...ASISTENTE.matchAll(/\b(ocupado|crearEvento)\(/g)].length;
  assert.equal(miradas, 3, 'son tres: dos freebusy y la creación del evento');
  for (const [, llamada] of ASISTENTE.matchAll(/\b(?:ocupado|crearEvento)\(([^,)]*)/g)) {
    assert.match(llamada.trim(), /^ctx\.google/,
      `esta llamada no lleva la cuenta del cliente: ${llamada.trim()}`);
  }
});

test('sin cuenta conectada el agente sigue agendando', () => {
  // Es el caso normal mientras el cliente no la conecte, y no puede ser un error: la cita se
  // guarda en la agenda y se confirma igual.
  assert.match(ASISTENTE, /ctx\.config\.calendar_id && ctx\.google/,
    'se comprueba que haya cuenta antes de llamar a Google');
  assert.match(DATOS, /if \(!data\?\.activo \|\| !data\?\.refresh_token\) return null;/,
    'leerGoogle devuelve null en vez de reventar');
});

test('el refresh token no sale de la base', () => {
  const devuelve = SQL.match(/returns table \(([^)]*)\)/s)[1];
  assert.doesNotMatch(devuelve, /refresh/i, 'la función del panel no lo devuelve');
  assert.match(SQL, /revoke all on table public\.lr_agente_google from anon, authenticated/,
    'la tabla está cerrada a cualquier sesión de navegador');
  assert.match(SQL, /enable row level security/, 'y con RLS encendido');

  for (const [, cuerpo] of FUNCION.matchAll(/responder\((\{[^;]*?\}),?\s*\d*\)/gs)) {
    assert.doesNotMatch(cuerpo, /refresh/i,
      `una respuesta al panel no puede llevar el refresh token: ${cuerpo.slice(0, 70)}`);
  }
});

test('una reconexión sin refresh token no borra el que había', () => {
  // Google lo entrega una sola vez. Machacarlo con null deja al cliente sin agenda y sin forma de
  // arreglarlo salvo revocando el acceso en su cuenta de Google.
  assert.match(FUNCION, /if \(canje\.refresh_token\) fila\.refresh_token =/,
    'solo se escribe si Google lo mandó');
  assert.match(FUNCION, /!canje\.refresh_token && !existia\?\.refresh_token/,
    'y si no viene ni había uno, se dice en vez de dejar un «conectado» que no agenda');
});

test('el consentimiento pide lo justo, y pide el permiso permanente', () => {
  assert.match(APP, /access_type", "offline"/, 'sin esto Google no entrega refresh token');
  assert.match(APP, /prompt", "consent"/, 'ni con esto otro');
  assert.doesNotMatch(APP, /auth\/calendar"/, 'no se pide el permiso completo de Calendar');
  assert.match(APP, /calendar\.readonly/, 'solo ver la disponibilidad');
  assert.match(APP, /calendar\.events/, 'y crear la cita');
  // La vuelta se comprueba: un `code` en un enlace que alguien le pase al cliente no se canjea.
  assert.match(APP, /params\.get\("state"\) !== esperado/, 'el state se compara al volver');
});
