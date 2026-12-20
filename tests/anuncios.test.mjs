// Anuncios con Meta (E5-a): qué anuncios traen mensajes y ventas. Solo lectura, y el token no sale del servidor.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {diaLima, rangoDias, mensajesDe, filaDeMeta, paginaSegura, veredicto, costoPorVenta, totales} from '../supabase/functions/_compartido/anuncios.js';

const leer = (r) => readFileSync(new URL('../' + r, import.meta.url), 'utf8');
const sinComentarios = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

test('los días se cuentan en hora de Lima', () => {
  // 02:00 UTC del 16 es todavía el 15 a las 21:00 en Lima
  assert.equal(diaLima(Date.UTC(2026, 11, 16, 2, 0, 0)), '2026-12-15');
  assert.deepEqual(rangoDias(7, Date.UTC(2026, 11, 16, 18, 0, 0)), {desde: '2026-12-10', hasta: '2026-12-16', dias: 7});
  assert.equal(rangoDias(9999).dias, 90);
  assert.equal(rangoDias('x').dias, 7);
});

test('mensajes = conversaciones iniciadas según Meta; sin ellas, cero', () => {
  assert.equal(mensajesDe([{action_type: 'link_click', value: '40'}, {action_type: 'onsite_conversion.messaging_conversation_started_7d', value: '12'}]), 12);
  assert.equal(mensajesDe(undefined), 0);
  assert.equal(mensajesDe([{action_type: 'onsite_conversion.messaging_conversation_started_7d', value: '-3'}]), 0);
});

test('una fila de Meta se limpia y lo que no sirve se descarta', () => {
  const f = filaDeMeta({ad_id: '123', ad_name: 'Polo azul', campaign_name: 'Verano', date_start: '2026-12-10', spend: '12.345', impressions: '900', reach: '700', clicks: '30',
    actions: [{action_type: 'onsite_conversion.messaging_conversation_started_7d', value: '4'}]});
  assert.deepEqual(f, {ad_id: '123', nombre: 'Polo azul', campana: 'Verano', dia: '2026-12-10', gasto: 12.35, impresiones: 900, alcance: 700, clics: 30, mensajes: 4});
  assert.equal(filaDeMeta({ad_name: 'sin id', date_start: '2026-12-10'}), null);
  assert.equal(filaDeMeta({ad_id: '1', date_start: 'ayer'}), null);
  assert.equal(filaDeMeta({ad_id: '1', date_start: '2026-12-10', spend: 'abc'}).gasto, 0);
});

test('solo se siguen páginas del Graph de Meta', () => {
  assert.equal(paginaSegura('https://graph.facebook.com/v21.0/act_1/insights?after=x'), true);
  for (const u of ['http://graph.facebook.com/x', 'https://graph.facebook.com.evil.com/x', 'https://evil.com/graph.facebook.com', 'no es url']) assert.equal(paginaSegura(u), false, u);
});

test('el veredicto dice hechos, no promete rentabilidad', () => {
  assert.equal(veredicto({gasto: 50, ventas: 2, mensajes: 10, clientes: 5}).texto, 'Te trajo 2 ventas');
  assert.equal(veredicto({gasto: 50, ventas: 1}).texto, 'Te trajo 1 venta');
  assert.equal(veredicto({gasto: 50, ventas: 0, mensajes: 3}).clave, 'mensajes');
  assert.equal(veredicto({gasto: 50, ventas: 0, mensajes: 0, clientes: 0}).clave, 'nada');
  assert.equal(veredicto({gasto: 0}).clave, 'sin_datos');
  for (const a of [{gasto: 9, ventas: 3}, {gasto: 9, mensajes: 3}, {gasto: 9}]) assert.doesNotMatch(veredicto(a).texto, /rentab|ganan|ROAS/i);
});

test('costo por venta solo con ventas, y los totales suman', () => {
  assert.equal(costoPorVenta(100, 4), 25);
  assert.equal(costoPorVenta(100, 0), null);
  const t = totales([{gasto: 50.1, mensajes: 10, ventas: 1, ingresos: 78}, {gasto: 30.2, mensajes: 2, ventas: 0, ingresos: 0}]);
  assert.deepEqual(t, {gasto: 80.3, mensajes: 12, ventas: 1, ingresos: 78, costoPorVenta: 80.3});
});

// ── El servidor ──
const fn = sinComentarios(leer('supabase/functions/anuncios-meta/index.ts'));

test('anuncios-meta: sesión obligatoria, negocio y usuario del JWT, y solo lectura', () => {
  assert.match(leer('supabase/config.toml'), /\[functions\.anuncios-meta\]\s*\r?\nverify_jwt = true/);
  assert.match(fn, /db\.auth\.getUser\(jwt\)/);
  assert.doesNotMatch(fn, /c\.tenant|c\.user|cuerpo\.tenant/);
  // todo lo que va a Meta es GET, salvo retirar el permiso al desconectar
  const metodos = [...fn.matchAll(/method:\s*"(\w+)"/g)].map((m) => m[1]);
  assert.deepEqual(metodos, ['DELETE']);
  assert.doesNotMatch(fn, /ads_management|business_management|\/ads\?|campaigns\?/);
});

test('anuncios-meta: el token no se devuelve al panel ni se escribe en logs', () => {
  const respuestas = [...fn.matchAll(/responder\(\{([^}]*)\}/g)].map((m) => m[1]).join('\n');
  assert.doesNotMatch(respuestas, /\btoken\s*[:,}]/);
  assert.doesNotMatch(fn, /console\.(log|error)\([^)]*token/);
  assert.match(fn, /Solo quien administra la cuenta puede hacer esto/);
  assert.match(fn, /paginaSegura\(r\.paging\.next\)/);
});

test('anuncios-meta está en el flujo de despliegue y se comprueba el 401', () => {
  const wf = leer('.github/workflows/desplegar-funciones.yml');
  assert.match(wf, /- anuncios-meta/);
  assert.match(wf, /deno check [^\n]*anuncios-meta\/index\.ts/);
  assert.match(wf, /anuncios-meta:401\) ;;/);
  assert.match(wf, /anuncios-meta:200\) echo/);
  assert.match(wf, /mirar mi-negocio && (mirar vista-previa-prompt && )?mirar anuncios-meta/);
});

// ── Webhook ──
test('el webhook anota el anuncio de origen solo si viene de un anuncio, y sin tumbar la atención', () => {
  const wa = leer('supabase/functions/_shared/whatsapp.ts');
  assert.match(wa, /String\(ref\.source_type\) === "ad" && ref\.source_id/);
  assert.match(wa, /ctwa_clid/);
  const datos = leer('supabase/functions/_shared/datos.ts');
  const bloque = datos.slice(datos.indexOf('export async function registrarOrigenAnuncio'));
  assert.match(bloque.slice(0, 900), /try \{[\s\S]*catch/);
  assert.match(leer('supabase/functions/webhook-whatsapp/index.ts'), /if \(entrante\.anuncio\) await registrarOrigenAnuncio/);
});

// ── SQL 230 ──
const sql = leer('supabase/sql/230-anuncios-meta.sql');
test('230: el navegador no lee el token ni los teléfonos; todo pasa por funciones con control de acceso', () => {
  for (const t of ['lr_agente_ads_conexion', 'lr_agente_origen_anuncio', 'lr_agente_ads_anuncios', 'lr_agente_ads_dia']) {
    assert.match(sql, new RegExp(`alter table public\\.${t} enable row level security`), t);
    assert.match(sql, new RegExp(`revoke all on public\\.${t} from anon, authenticated`), t);
    assert.doesNotMatch(sql, new RegExp(`create policy[^;]*on public\\.${t}\\b`), t);
  }
  assert.doesNotMatch(sql, /grant (select|insert|update|delete)/i);
  assert.match(sql, /grant execute on function public\.lr_agente_registrar_origen\(uuid, text, text, text, text\) to service_role/);
  assert.doesNotMatch(sql, /registrar_origen[^;]*to[^;]*authenticated;/);
  assert.equal((sql.match(/auth\.uid\(\) is not null and p_tenant not in/g) || []).length, 2);
  assert.doesNotMatch(sql.slice(sql.indexOf('lr_agente_ads_estado(p_tenant'), sql.indexOf('lr_agente_ads_resultados(p_tenant')), /'token'/);
});

test('230: la atribución exige el anuncio de origen y 7 días, y no cuenta una venta dos veces', () => {
  assert.match(sql, /p\.confirmado_at <= o\.visto_at \+ interval '7 days'/);
  assert.match(sql, /distinct on \(p\.id\)/);
  assert.match(sql, /p\.estado = 'confirmado'/);
  assert.match(sql, /America\/Lima/);
});

// ── Pantalla ──
test('la pantalla de Anuncios: conectar, elegir cuenta, resultados con texto y sin innerHTML', () => {
  const app = leer('app.js');
  const html = leer('index.html');
  for (const id of ['anuBotonConectar', 'anuCuentas', 'anuLista', 'anuGasto', 'anuCosto', 'anuDesconectar']) assert.match(html, new RegExp(`id="${id}"`), id);
  assert.match(app, /anuncios:\s+\{vista: "vistaAnuncios",\s+titulo: "Anuncios", cargar: \(\) => cargarAnuncios\(\)\}/);
  assert.match(app, /scope: "ads_read"/);
  assert.doesNotMatch(sinComentarios(app), /\.innerHTML\s*(=|\+=)/);
  assert.doesNotMatch(app.slice(app.indexOf('// ── Anuncios (Meta Ads'), app.indexOf('// ── Resultados de Venta y pedidos')), /client_secret|fb_exchange_token|oauth\/access_token/);
  assert.match(html, /Solo lectura: no puedo crear ni pausar anuncios/);
  const v = (t, r) => t.match(r)[1];
  assert.equal(v(html, /app\.js\?v=(\d+)/), v(html, /estilos\.css\?v=(\d+)/));
});
