// «Cómo cobras»: los datos de cobro del negocio. Los usa el agente de WhatsApp y los edita el panel.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {limpiarCobro, mezclarCobro, textoCobro, CAMPOS_COBRO} from '../supabase/functions/_compartido/cobro.js';

const leer = (r) => readFileSync(new URL('../' + r, import.meta.url), 'utf8');

test('limpiarCobro: solo campos conocidos, como texto corto, sin vacíos', () => {
  const c = limpiarCobro({yape: '  999 123 456  a nombre de Ana ', plin: '', banco: 'BCP 191-1', inventado: 'x', abono: 12});
  assert.deepEqual(c, {yape: '999 123 456 a nombre de Ana', banco: 'BCP 191-1', abono: '12'});
  assert.deepEqual(limpiarCobro(null), {});
  assert.deepEqual(limpiarCobro([1, 2]), {});
  assert.equal(limpiarCobro({otros: 'x'.repeat(999)}).otros.length, CAMPOS_COBRO.otros.max);
});

test('mezclarCobro: lo nuevo pisa campo por campo, en blanco borra, lo no mencionado se queda', () => {
  const actual = {yape: '111', plin: '222', abono: 'S/ 50'};
  assert.deepEqual(mezclarCobro(actual, {yape: '999', plin: '', otros: 'Envía la captura'}),
    {yape: '999', abono: 'S/ 50', otros: 'Envía la captura'});
  assert.deepEqual(mezclarCobro(undefined, {yape: '5'}), {yape: '5'});
});

test('textoCobro: una línea por dato y nada si no hay datos', () => {
  assert.equal(textoCobro({}), '');
  assert.equal(textoCobro({yape: '999', abono: 'S/ 50 por Yape'}), '- Yape: 999\n- Abono para separar el pedido: S/ 50 por Yape');
});

test('SQL 250: columna aditiva, con tope, sin secretos ni cambios de RLS', () => {
  const sql = leer('supabase/sql/250-cobro.sql');
  assert.match(sql, /add column if not exists datos_cobro jsonb not null default '\{\}'::jsonb/);
  assert.match(sql, /jsonb_typeof\(datos_cobro\) = 'object'/);
  assert.match(sql, /Revertir:/);
  assert.doesNotMatch(sql, /policy|enable row level|grant /i);
  assert.doesNotMatch(sql, /sb_secret|service_role|eyJ/);
});

test('agente de WhatsApp: da solo los datos cargados, no confirma pagos y no marca el abono como monto inventado', () => {
  const ts = leer('supabase/functions/_shared/asistente.ts');
  assert.match(ts, /function bloqueCobro\(ctx: Contexto\)/);
  assert.match(ts, /function moduloCobro\(ctx: Contexto\)[^}]*\$\{bloqueLinkMP\(ctx\)\}\$\{bloqueCobro\(ctx\)\}/, 'el cobro es un módulo del prompt');
  assert.match(ts, /moduloCobro\(ctx\) \+\s+cierreComercio\(ctx\)/, 'el módulo de cobro va antes del saludo');
  const f = ts.slice(ts.indexOf('function bloqueCobro'), ts.indexOf('function promptServicios'));
  assert.match(f, /if \(!texto\) return ""/, 'sin datos, el agente se comporta como siempre');
  assert.match(f, /No inventes/);
  assert.match(f, /Sigue sin confirmar pagos/);
  assert.match(ts, /textoCobro\(ctx\.config\.datos_cobro\)\)/, 'el control de precios conoce el abono');
  const datos = leer('supabase/functions/_shared/datos.ts');
  assert.match(datos, /datos_cobro: limpiarCobro\(fila\.datos_cobro\) as Record<string, string>/);
});

test('asistente de carga: guarda cómo cobra el negocio, no el producto, y avisa si falta la columna', () => {
  const ts = leer('supabase/functions/asistente-catalogo/index.ts');
  assert.match(ts, /name: "guardar_datos_cobro"/);
  assert.match(ts, /tools: \[HERRAMIENTA, HERRAMIENTA_LOTE, HERRAMIENTA_COMUN, HERRAMIENTA_COBRO, HERRAMIENTA_COLUMNA\]/);
  assert.match(ts, /llamada\.name === "guardar_datos_cobro" \? await guardarCobro\(tenant/);
  const f = ts.slice(ts.indexOf('async function guardarCobro'), ts.indexOf('// Lo que es igual para todos'));
  assert.match(f, /mezclarCobro\(data\?\.datos_cobro, entrada\)/);
  assert.match(f, /Todavía no se pueden guardar/);
  assert.doesNotMatch(f, /lr_agente_productos/);
  const prompt = ts.slice(ts.indexOf('return `Eres'), ts.indexOf('Catálogo actual del negocio'));
  assert.match(prompt, /guardar_datos_cobro/);
  assert.ok(!prompt.slice(8).includes('`'), 'sin comillas invertidas dentro del texto (rompe deno check)');
});

test('panel: «Cómo cobras» solo con la columna, y nunca se escribe si no existe', () => {
  const html = leer('index.html');
  for (const id of ['cfgCobroYape', 'cfgCobroPlin', 'cfgCobroBanco', 'cfgCobroAbono', 'cfgCobroOtros', 'pasoCobroBoton']) {
    assert.match(html, new RegExp('id="' + id + '"'));
  }
  assert.match(html, /data-paso="cobro"/);
  const js = leer('app.js');
  assert.match(js, /Object\.hasOwn\(configFila, "datos_cobro"\)/);
  assert.match(js, /if \(cobroDisponible\(\)\) campos\.datos_cobro = leerCobro\(\)/);
  assert.match(js, /cobro: \["Cómo cobras"/);
  assert.match(js, /modoActual\(\) === "ecommerce" && cobroDisponible\(\)/);
});
