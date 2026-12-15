// «Conectar número a mano» del Super Admin: lo que protege el token y a las otras cuentas.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const leer = (r) => readFileSync(new URL(r, import.meta.url), 'utf8');
const admin = leer('../supabase/functions/admin-acciones/index.ts');
const sql = leer('../supabase/sql/170-admin-conectar-numero.sql');
const html = leer('../index.html');
const app = leer('../app.js');
const runbook = leer('../docs/RUNBOOK-WHATSAPP.md');

// El cuerpo de la acción, de su `case` al siguiente.
const accion = admin.slice(admin.indexOf('case "conectar_numero"'), admin.indexOf('case "eliminar_cuenta_completa"'));

test('la acción existe, exige nota y valida lo que se le pasa', () => {
  assert.ok(accion.length > 500);
  assert.match(accion, /nota\.trim\(\)\.length < 3/);
  assert.match(accion, /\^\\d\{8,20\}\$/);
  assert.match(accion, /\^\[A-Za-z0-9_-\]\{20,600\}\$/);
  assert.match(accion, /\^\\d\{6\}\$/);
  assert.match(accion, /pinCrudo \|\| "000000"/);
});

test('solo la usa un super admin: la comprobación va antes que el switch', () => {
  assert.ok(admin.indexOf('lr_agente_super_admins') < admin.indexOf('case "conectar_numero"'));
});

test('las comprobaciones van antes de escribir, en el orden del flujo automático', () => {
  const orden = [
    'yaEsta.tenant_id !== tenantId',          // número de otra cuenta
    '/phone_numbers',                         // el número está en esa WABA según Meta
    '/subscribed_apps',                       // la app queda suscrita
    'from("lr_agente_numeros").upsert',       // y solo entonces se escribe
    '.neq("phone_number_id", phoneNumberId)', // se apagan los números anteriores
    'numero_conectado: true',
    '/register',                              // el alta, que ya no deshace nada
  ];
  let desde = 0;
  for (const marca of orden) {
    const i = accion.indexOf(marca, desde);
    assert.ok(i >= 0, 'falta o está desordenado: ' + marca);
    desde = i;
  }
});

test('el token no sale: ni en la respuesta, ni en la bitácora, ni en la consola', () => {
  // Ninguna respuesta lleva una propiedad `token`, ni lo interpola en un texto.
  for (const m of accion.matchAll(/responder\(\{[\s\S]*?\}(?:, \d+)?\)/g)) {
    assert.doesNotMatch(m[0], /\btoken\s*[:,]|\$\{token\}/);
  }
  // Los registros y la bitácora reciben identificadores, nunca la variable `token`.
  for (const m of accion.matchAll(/(?:registrar|anotar)\([^;]*\);/g)) assert.doesNotMatch(m[0], /(?:, |\(|\$\{)token\b(?!\s*para)/);
  const detalle = accion.slice(accion.indexOf('const detalle'), accion.indexOf('};', accion.indexOf('const detalle')));
  assert.doesNotMatch(detalle, /token/);
});

test('la bitácora del admin admite la acción nueva', () => {
  assert.match(sql, /'conectar_numero'/);
  assert.match(sql, /drop constraint if exists lr_agente_admin_logs_accion_valida/);
  assert.match(admin, /accion: "conectar_numero"/);
});

test('la interfaz: campos, token como contraseña y token vaciado', () => {
  assert.match(html, /Conectar número a mano/);
  assert.match(html, /id="manualToken" autocomplete="new-password"/);
  assert.match(html, /type="password" id="manualToken"/);
  assert.match(app, /"conectar_numero"/);
  assert.match(app, /\$\("manualToken"\)\.value = ""/);
  assert.doesNotMatch(app, /\.innerHTML\s*(=|\+=)/);
});

test('el runbook explica la vía corta y la migración', () => {
  assert.match(runbook, /Conectar número a mano/);
  assert.match(runbook, /170-admin-conectar-numero\.sql/);
});

test('app.js y estilos.css llevan la misma versión', () => {
  assert.equal(html.match(/app\.js\?v=(\d+)/)[1], html.match(/estilos\.css\?v=(\d+)/)[1]);
});
