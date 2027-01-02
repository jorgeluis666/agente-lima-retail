import { linkParaRevisor } from '../supabase/functions/_compartido/cobromp.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  construirPreferencia, itemsDeMP, linkDePreferencia, mensajeDePagoRecibido, pagoCubrePedido, totalDeLineas, urlDeAviso,
} from '../supabase/functions/_compartido/cobromp.js';

const lineas = [
  { producto_id: 'a1b2c3d4-0000-4000-8000-000000000001', nombre: 'Hoka Clifton 10', cantidad: 1, precio_unitario_pen: 480 },
  { producto_id: 'a1b2c3d4-0000-4000-8000-000000000002', nombre: 'Medias técnicas', cantidad: 2, precio_unitario_pen: 19.9 },
];
const leer = (r) => readFileSync(new URL('../' + r, import.meta.url), 'utf8');

test('el total sale de las líneas, en céntimos exactos', () => {
  assert.equal(totalDeLineas(lineas), 519.8);
  assert.equal(totalDeLineas([{ cantidad: 3, precio_unitario_pen: 0.1 }]), 0.3);
});

test('la preferencia lleva el pedido como referencia, soles, aviso y vigencia de 24 horas', () => {
  const ahora = new Date('2026-12-18T10:00:00.000Z');
  const p = construirPreferencia({
    pedidoId: 'p-1', tenantId: 't-1', lineas, ahora,
    urlAviso: urlDeAviso('https://x.supabase.co/', 't-1'), urlVuelta: 'https://agente.limaretail.com/pago.html',
  });
  assert.equal(p.external_reference, 'p-1');
  assert.equal(p.items[0].currency_id, 'PEN');
  assert.equal(p.items[1].quantity, 2);
  assert.equal(p.notification_url, 'https://x.supabase.co/functions/v1/webhook-mercadopago-pedidos?t=t-1');
  assert.equal(p.expiration_date_to, '2026-12-19T10:00:00.000Z');
  assert.equal(p.back_urls.success, 'https://agente.limaretail.com/pago.html');
  assert.throws(() => construirPreferencia({ pedidoId: '', lineas: [], urlAviso: '', urlVuelta: '' }));
});

test('solo se da un link https de verdad, y el de prueba solo en cuentas de prueba', () => {
  const pref = { init_point: 'https://www.mercadopago.com.pe/checkout/v1/redirect?pref_id=1', sandbox_init_point: 'https://sandbox.mercadopago.com.pe/x?pref_id=1' };
  assert.equal(linkDePreferencia(pref, false), pref.init_point);
  assert.equal(linkDePreferencia(pref, true), pref.sandbox_init_point);
  assert.equal(linkDePreferencia({ init_point: 'javascript:alert(1)' }), null);
  assert.equal(linkDePreferencia({ init_point: 'http://x.com/a' }), null);
  assert.equal(linkDePreferencia({}), null);
});

test('un pago solo cubre el pedido si está aprobado, en soles, por el importe y con su referencia', () => {
  const pedido = { id: 'p-1', total: 519.8 };
  const bueno = { status: 'approved', currency_id: 'PEN', transaction_amount: 519.8, external_reference: 'p-1' };
  assert.deepEqual(pagoCubrePedido(bueno, pedido), { ok: true });
  assert.equal(pagoCubrePedido({ ...bueno, transaction_amount: 1 }, pedido).motivo, 'importe');
  assert.equal(pagoCubrePedido({ ...bueno, transaction_amount: 519.81 }, pedido).motivo, 'importe');
  assert.equal(pagoCubrePedido({ ...bueno, external_reference: 'p-2' }, pedido).motivo, 'referencia');
  assert.equal(pagoCubrePedido({ ...bueno, currency_id: 'USD' }, pedido).motivo, 'moneda');
  assert.equal(pagoCubrePedido({ ...bueno, status: 'rejected' }, pedido).motivo, 'estado_rejected');
  assert.equal(pagoCubrePedido({ ...bueno, status: 'refunded' }, pedido).definitivo, true);
  const pendiente = pagoCubrePedido({ ...bueno, status: 'in_process' }, pedido);
  assert.equal(pendiente.ok, false);
  assert.equal(pendiente.definitivo, false, 'un pago en proceso puede llegar después: no es un problema');
  assert.equal(pagoCubrePedido(null, pedido).ok, false);
});

test('el aviso al cliente lo escribe el sistema con el total', () => {
  assert.match(mensajeDePagoRecibido(1250), /S\/ 1,250\.00/);
  assert.match(mensajeDePagoRecibido(480), /Recibimos tu pago de S\/ 480\.00/);
});

test('SQL: credenciales sin acceso del navegador y confirmación solo por servidor con importe comprobado', () => {
  const sql = leer('supabase/sql/260-cobro-mercadopago.sql');
  assert.match(sql, /enable row level security/);
  assert.match(sql, /revoke all on public\.lr_agente_mp_cuentas from public, anon, authenticated/);
  assert.match(sql, /grant execute on function public\.lr_agente_confirmar_pedido_mp\(uuid, uuid, text, numeric\) to service_role/);
  assert.match(sql, /abs\(coalesce\(p_monto, -1\) - v_total\) > 0\.01/);
  assert.match(sql, /'mercadopago'/);
  assert.doesNotMatch(sql, /grant execute on function public\.lr_agente_confirmar_pedido_mp[^;]*authenticated/);
  assert.match(sql, /'plataforma', 'plataforma_prueba', 'propia'/);
  assert.match(sql, /raise exception 'Las credenciales de Mercado Pago son legibles/);
});

test('el agente solo ve crear_link_de_pago si el negocio cobra con link, y nunca confirma el pago', () => {
  const as = leer('supabase/functions/_shared/asistente.ts');
  assert.match(as, /h\.name !== "crear_link_de_pago" \|\| ctx\.cobroMP/);
  assert.match(as, /if \(!ctx\.cobroMP\) return \{ ok: false, motivo: "no_disponible_en_este_negocio" \}/);
  assert.match(as, /UNA_VEZ_POR_MENSAJE = \["dejar_solicitud", "transferir_a_humano", "crear_link_de_pago"\]/);
  assert.match(as, /tú no\s+confirmas ni das por recibido ningún pago/);
  const ts = leer('supabase/functions/_shared/cobromp.ts');
  assert.match(ts, /lr_agente_pedido_para_pago/);
  assert.match(ts, /Pega el link EXACTAMENTE/);
  assert.match(ts, /MP_ACCESS_TOKEN_TEST/);
  assert.ok(!ts.includes('access_token:') || !/anotar\([^)]*access_token/.test(ts), 'los tokens no van a la bitácora');
});

test('el webhook de pedidos pregunta el pago a Mercado Pago y confirma solo con la función de la base', () => {
  const w = leer('supabase/functions/webhook-mercadopago-pedidos/index.ts');
  assert.match(w, /\/v1\/payments\//);
  assert.match(w, /pagoCubrePedido\(pago/);
  assert.match(w, /lr_agente_confirmar_pedido_mp/);
  assert.match(w, /\.eq\("tenant_id", tenantId\)/);
  assert.match(w, /confirmado\?\.repetido/);
  assert.match(w, /status: 500/);
  assert.doesNotMatch(w, /\.update\(/, 'no escribe pedidos a partir del cuerpo recibido');
  const cfg = leer('supabase/config.toml');
  assert.match(cfg, /\[functions\.webhook-mercadopago-pedidos\]\s*verify_jwt = false/);
  const wf = leer('.github/workflows/desplegar-funciones.yml');
  assert.match(wf, /webhook-mercadopago-pedidos --remote="\$REF" --yes --no-verify-jwt/);
  assert.match(wf, /webhook-mercadopago-pedidos:200/);
});

test('autoservicio: apagado sin secretos, estado firmado y tokens solo en servidor', () => {
  const c = leer('supabase/functions/conectar-mercadopago/index.ts');
  assert.match(c, /if \(!clientId \|\| !clientSecret\) return responder\(\{ ok: true, disponible: false \}\)/);
  assert.match(c, /Number\(vence\) < Date\.now\(\)/);
  assert.match(c, /iguales\(esperada, firma\)/);
  assert.match(c, /\.eq\("modo", "propia"\)/);
  assert.doesNotMatch(c, /access_token[^;\n]*responder/, 'el token no se devuelve al navegador');
  const app = leer('app.js');
  assert.match(app, /lr_agente_mi_cobro_mp/);
  assert.doesNotMatch(app, /access_token_mp|refresh_token/);
  assert.match(leer('index.html'), /id="cobroMpConectar"/);
});

test('el revisor recibe el link que creó el sistema, y solo ese', () => {
  assert.equal(linkParaRevisor(undefined), '');
  const t = linkParaRevisor('https://sandbox.mercadopago.com.pe/x?pref_id=1');
  assert.match(t, /https:\/\/sandbox\.mercadopago\.com\.pe\/x\?pref_id=1 \./);
  assert.match(t, /vence en 24 horas/);
  assert.match(t, /confirma el sistema/);
  assert.match(t, /Cualquier otro link/);
  assert.match(readFileSync(new URL('../supabase/functions/_shared/asistente.ts', import.meta.url), 'utf8'), /linkParaRevisor\(ctx\.linkPago\)/);
});
