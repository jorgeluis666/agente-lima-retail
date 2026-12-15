// Fase 2 de «ventas»: el seguimiento anti-abandono.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const leer = (ruta) => readFileSync(new URL(ruta, import.meta.url), 'utf8');
const sql = leer('../supabase/sql/150-seguimiento.sql');
const funcion = leer('../supabase/functions/enviar-seguimientos/index.ts');
const asistente = leer('../supabase/functions/_shared/asistente.ts');
const workflow = leer('../.github/workflows/desplegar-funciones.yml');
const toml = leer('../supabase/config.toml');
const html = leer('../index.html');
const app = leer('../app.js');

test('solo es candidata una conversación dentro de la ventana gratuita de Meta', () => {
  assert.match(sql, /now\(\) - c\.ultimo_cliente_at <  interval '22 hours'/);
  assert.match(sql, />= make_interval\(hours => g\.seguimiento_horas\)/);
  // el seguimiento se mide desde lo último que dijo el cliente, no desde el último mensaje
  assert.match(sql, /m\.rol = 'asistente' and m\.creado_at > c\.ultimo_cliente_at/);
});

test('solo interesados, sin seguimiento previo y que lleve el asistente', () => {
  assert.match(sql, /c\.semaforo in \('verde', 'amarillo'\)/);
  assert.match(sql, /c\.seguimiento_at is null/);
  assert.match(sql, /c\.estado = 'bot'/);
  assert.match(sql, /c\.etapa is distinct from 'agendado'/);
  assert.match(sql, /g\.seguimiento_activo and g\.bot_activo/);
});

test('un solo seguimiento: se reclama de forma atómica antes de gastar y no se devuelve', () => {
  assert.match(sql, /seguimiento_at is null\s+and estado = 'bot'\s+and ultimo_cliente_at = p_ultimo_cliente/);
  const reclamar = funcion.indexOf('lr_agente_seguimiento_reclamar');
  const redactar = funcion.indexOf('responder(ctx');
  assert.ok(reclamar > 0 && reclamar < redactar, 'se reclama antes de llamar al modelo');
  assert.doesNotMatch(funcion, /seguimiento_at: null/);
});

test('pasa por el mismo freno del plan y suelta su reserva', () => {
  assert.match(funcion, /abrirAtencion\(cliente, waId\)/);
  assert.match(funcion, /finally \{[\s\S]*liberarReserva\(permiso\.reserva_id\)/);
});

test('si el filtro frena el borrador no se envía la respuesta segura', () => {
  assert.match(funcion, /resultado\.veredicto === "frenado" \|\| resultado\.transferido/);
});

test('de noche no se manda', () => {
  assert.match(funcion, /hora >= 22 \|\| hora < 7/);
  assert.match(funcion, /America\/Lima/);
});

test('la función pública se defiende con un secreto que genera y compara la base', () => {
  assert.match(funcion, /lr_agente_seguimiento_autorizar/);
  assert.match(funcion, /status: 401/);
  assert.match(sql, /vault\.create_secret/);
  assert.match(sql, /gen_random_uuid\(\)/);
  assert.match(sql, /grant execute on function public\.lr_agente_seguimiento_autorizar\(text\) to service_role/);
  // ningún valor de secreto escrito en el SQL: se genera dentro
  assert.doesNotMatch(sql, /create_secret\(\s*'/);
  assert.match(toml, /\[functions\.enviar-seguimientos\]\s+verify_jwt = false/);
});

test('se despliega como pública y el workflow comprueba que contesta 401', () => {
  assert.match(workflow, /- enviar-seguimientos/);
  assert.match(workflow, /deploy enviar-seguimientos --remote="\$REF" --yes --no-verify-jwt/);
  assert.match(workflow, /enviar-seguimientos:401\) ;;/);
  assert.match(workflow, /deno check [^\n]*enviar-seguimientos\/index\.ts/);
});

test('el seguimiento retoma la venta y no vuelve a contestar el último mensaje', () => {
  // en el seguimiento no se recorta el final de la conversación: acaba con un aviso de la agencia
  assert.match(asistente, /if \(ctx\.seguimiento\) \{[\s\S]*Aviso de la agencia, no es un mensaje del cliente/);
  assert.match(asistente, /llamada: ctx\.prueba \? "prueba" : ctx\.seguimiento \? "seguimiento" : "chat"/);
  assert.match(asistente, /UNA vez/);
});

test('el dueño lo activa o apaga y elige 2 o 4 horas', () => {
  assert.match(html, /Recuperar clientes que dejan en visto/);
  assert.match(html, /id="cfgSeguimientoHoras"[\s\S]*value="2"[\s\S]*value="4"/);
  assert.match(app, /seguimiento_activo: \$\("cfgSeguimientoActivo"\)\.checked/);
  assert.match(app, /seguimiento_horas: \$\("cfgSeguimientoHoras"\)\.value === "4" \? 4 : 2/);
  assert.match(sql, /check \(seguimiento_horas in \(2, 4\)\)|seguimiento_horas = 4 then 4 else 2/);
});

test('app.js y estilos.css llevan la misma versión', () => {
  const js = html.match(/app\.js\?v=(\d+)/)[1];
  const css = html.match(/estilos\.css\?v=(\d+)/)[1];
  assert.equal(js, css);
});
