// «Mi negocio» por WhatsApp (M0-B): vincular el teléfono del dueño con un código y atenderlo aparte
// de los compradores.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {generarCodigo, hashDelCodigo, leerCodigo, leerComandoSesion, enmascarar, TEXTOS} from '../supabase/functions/_compartido/vinculo.js';

const leer = (r) => readFileSync(new URL('../' + r, import.meta.url), 'utf8');
const sinComentarios = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

test('el código son seis dígitos y no se repite siempre', () => {
  const vistos = new Set();
  for (let i = 0; i < 200; i++) { const c = generarCodigo(); assert.match(c, /^\d{6}$/); vistos.add(c); }
  assert.ok(vistos.size > 150);
});

test('el hash depende del código y de la clave, y no es el código', async () => {
  const a = await hashDelCodigo('123456', 'clave-1');
  assert.equal(a, await hashDelCodigo('123456', 'clave-1'));
  assert.notEqual(a, await hashDelCodigo('123457', 'clave-1'));
  assert.notEqual(a, await hashDelCodigo('123456', 'clave-2'));
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.ok(!a.includes('123456'));
});

test('solo un mensaje que ES un código cuenta como código', () => {
  for (const t of ['123456', ' 123 456 ', '123-456', 'código 123456', 'Código: 123456', 'codigo 123456']) assert.equal(leerCodigo(t), '123456', t);
  for (const t of ['mi código es 123456', '12345', '1234567', 'hola 123456', 'confirmar 123456', 'vendí 123456 soles', '']) assert.equal(leerCodigo(t), null, t);
});

test('cerrar sesión se entiende sin pasar por el modelo', () => {
  for (const t of ['cerrar sesión', 'Cerrar sesion', 'salir', 'Desvincular', 'cerrar sesión.']) assert.equal(leerComandoSesion(t), 'cerrar', t);
  for (const t of ['no quiero salir', 'cerrar la venta', 'hola']) assert.equal(leerComandoSesion(t), null, t);
});

test('el teléfono se muestra enmascarado', () => {
  assert.equal(enmascarar('51937409733'), '+51 9•• ••• 733');
  assert.equal(enmascarar('12'), '•••');
  assert.doesNotMatch(enmascarar('51937409733'), /937409/);
});

test('los textos no prometen lo que no hacen', () => {
  assert.match(TEXTOS.sinVinculo, /Vincular mi WhatsApp/);
  assert.match(TEXTOS.bloqueado, /15 minutos/);
  assert.match(TEXTOS.soloTexto, /mensajes de texto y notas de voz/);
});

// ── Webhook ──
const webhook = leer('supabase/functions/webhook-whatsapp/index.ts');
test('el número administrativo se atiende ANTES de buscar el cliente y nunca llega al agente de compradores', () => {
  const proc = webhook.slice(webhook.indexOf('async function procesar('));
  const iAdmin = proc.indexOf('esNumeroAdmin(entrante.phoneNumberId)');
  assert.ok(iAdmin > -1);
  assert.ok(iAdmin < proc.indexOf('clienteDelMensaje(entrante.phoneNumberId)'));
  const bloque = proc.slice(iAdmin, proc.indexOf('clienteDelMensaje(entrante.phoneNumberId)'));
  assert.match(bloque, /atenderAdministrativo\(entrante\)[\s\S]*continue;/);
  const atender = webhook.slice(webhook.indexOf('async function atender('), webhook.indexOf('async function procesar('));
  assert.doesNotMatch(atender, /turnoNegocio|lr_agente_admin_|admin-wa/);
});

const adm = sinComentarios(leer('supabase/functions/_shared/admin-wa.ts'));
test('quién escribe sale de la sesión que escribe la base, no del mensaje', () => {
  assert.match(adm, /from\("lr_agente_admin_sesion"\)[\s\S]*eq\("llave", entrante\.waId\)/);
  assert.match(adm, /eq\("estado", "activo"\)/);
  assert.match(adm, /\["admin", "agencia"\]\.includes/);          // el rol se vuelve a mirar en cada mensaje
  assert.doesNotMatch(adm, /tenant_id:\s*entrante|userId:\s*entrante/);
  assert.match(adm, /turnoNegocio\(q, texto, entrante\.waMessageId, voz\)/); // id de WhatsApp = clave de operación
  assert.match(adm, /if \(r\.repetido\) return;/);                  // un reenvío de Meta no se contesta dos veces
});

test('la vinculación usa el hash, nunca guarda ni registra el código', () => {
  assert.match(adm, /hashDelCodigo\(codigo, claveDeCodigos\(\)\)/);
  assert.match(adm, /lr_agente_admin_otp_verificar/);
  assert.doesNotMatch(adm, /anotar\([^)]*codigo/);
  assert.doesNotMatch(adm, /console\.(log|error)/);
  assert.match(adm, /Deno\.env\.get\("NEGOCIO_ADMIN_PHONE_ID"\)/);
  assert.match(adm, /Deno\.env\.get\("NEGOCIO_ADMIN_TOKEN"\)/);
});

// ── Función del panel ──
const fn = sinComentarios(leer('supabase/functions/vincular-whatsapp/index.ts'));
test('vincular-whatsapp: JWT, negocio del token, solo admin/agencia y teléfonos enmascarados', () => {
  assert.match(leer('supabase/config.toml'), /\[functions\.vincular-whatsapp\]\s*\r?\nverify_jwt = true/);
  assert.match(fn, /db\.auth\.getUser\(jwt\)/);
  assert.doesNotMatch(fn, /c\.tenant|c\.user/);
  assert.match(fn, /Solo quien administra la cuenta puede vincular/);
  assert.match(fn, /lr_agente_admin_otp_crear/);
  assert.doesNotMatch(fn, /console\.(log|error)\([^)]*codigo/);
  assert.match(fn, /telefono: enmascarar\(x\.wa_id\)/);
  assert.doesNotMatch(fn, /wa_id:\s*x\.wa_id/);
});

test('el despliegue incluye vincular-whatsapp con comprobación del 401', () => {
  const wf = leer('.github/workflows/desplegar-funciones.yml');
  assert.match(wf, /- vincular-whatsapp/);
  assert.match(wf, /deno check [^\n]*vincular-whatsapp\/index\.ts/);
  assert.match(wf, /vincular-whatsapp:401\) ;;/);
  assert.match(wf, /vincular-whatsapp:200\) echo/);
  assert.match(wf, /NEGOCIO_ADMIN_PHONE_ID/);
});

// ── Pantalla ──
test('el panel muestra el código sin innerHTML y no tiene el número de nadie escrito', () => {
  const app = leer('app.js');
  const html = leer('index.html');
  for (const id of ['negocioVinculo', 'vinculoPedir', 'vinculoCifra', 'vinculoQuitar']) assert.match(html, new RegExp(`id="${id}"`), id);
  assert.doesNotMatch(sinComentarios(app), /\.innerHTML\s*(=|\+=)/);
  assert.match(leer('lr-config.js'), /negocioWhatsapp: ""/);
});
