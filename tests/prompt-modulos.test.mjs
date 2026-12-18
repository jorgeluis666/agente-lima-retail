// El prompt del comercio se arma con piezas (núcleo, catálogo, cobro, cierre). Hoy se cargan todas y
// el texto es el de siempre; estas pruebas fijan la estructura para poder cargar solo las que toquen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const ts = readFileSync(new URL('../supabase/functions/_shared/asistente.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const pieza = (nombre) => {
  const i = ts.indexOf(`function ${nombre}(`);
  assert.ok(i > 0, `falta la función ${nombre}`);
  return ts.slice(i, ts.indexOf('\n}\n', i));
};

// El texto de una constante `const NOMBRE = `...`;` sin evaluar.
const texto = (nombre) => {
  const marca = `const ${nombre} = \``;
  const i = ts.indexOf(marca);
  assert.ok(i > 0, `falta ${nombre}`);
  return ts.slice(i + marca.length, ts.indexOf('`;\n', i));
};

test('promptComercio arma núcleo, catálogo, cobro y cierre, en ese orden', () => {
  assert.match(pieza('promptComercio'),
    /nucleoComercio\(ctx\) \+ moduloCatalogo\(\) \+ moduloCobro\(ctx\) \+ cierreComercio\(ctx\)/);
});

test('cada pieza tiene lo suyo y nada de lo ajeno', () => {
  assert.match(pieza('nucleoComercio'), /no agendas citas/);
  const cat = pieza('moduloCatalogo');
  assert.match(cat, /REGLAS_DE_PRODUCTO \+ REGLAS_SEGURAS \+ FLUJO_DE_VENTA \+ SIN_DAR_VUELTAS/);
  assert.ok(!/bloqueCobro|bloqueLinkMP|ctx\./.test(cat), 'el catálogo es texto fijo, sin datos del cliente');
  assert.match(texto('FLUJO_DE_VENTA'), /Cómo vendes \(en orden/);
  assert.match(texto('SIN_DAR_VUELTAS'), /Reglas para no dar vueltas/);
  assert.match(texto('REGLAS_SEGURAS'), /NUNCA confirmes una venta ni un pago/);
  const cobro = pieza('moduloCobro');
  assert.match(cobro, /bloqueLinkMP\(ctx\)/);
  assert.match(cobro, /bloqueCobro\(ctx\)/);
  const cierre = pieza('cierreComercio');
  assert.match(cierre, /ctx\.estandares\.saludo/);
  assert.match(cierre, /bloqueCriterio\(ctx\.criterios\)/);
  assert.match(cierre, /Estándares del negocio/);
});

test('el prompt de servicios no usa las piezas del comercio', () => {
  const servicios = pieza('promptServicios');
  for (const n of ['nucleoComercio', 'moduloCatalogo', 'moduloCobro', 'cierreComercio']) {
    assert.ok(!servicios.includes(n), n);
  }
});

test('con «prompt por módulos» el cobro va en un bloque aparte y el resto no cambia', () => {
  const partes = pieza('promptPartes');
  assert.match(partes, /!ctx\.config\.prompt_por_modulos\) return \{ fijo: promptSistema\(ctx\), variable: "" \}/,
    'apagado, el prompt es el de siempre');
  assert.match(partes, /REGLAS_SEGURAS/);
  assert.match(partes, /variable: modulos\.includes\("cobro"\) \? moduloCobro\(ctx\) : ""/);
  assert.ok(!/moduloCobro/.test(partes.slice(0, partes.indexOf('variable:'))), 'el cobro no va en la parte fija');
  const pedir = ts.slice(ts.indexOf('async function pedir('), ts.indexOf('export async function redactar') > 0 ? ts.indexOf('async function pedir(') + 3500 : undefined);
  assert.match(pedir, /partes\.fijo \+ ctx\.contextoWa, cache_control/);
  assert.match(pedir, /if \(partes\.variable\) bloques\.push\(\{ type: "text", text: partes\.variable, cache_control/);
});

test('el link de pago solo viaja con el módulo de cobro cargado', () => {
  assert.match(ts, /\.filter\(\(h\) => h\.name !== "crear_link_de_pago" \|\| cobroCargado\(ctx\)\)/);
  assert.match(ts, /const cobroCargado = \(ctx: Contexto\) => !ctx\.config\.prompt_por_modulos/);
});

test('red de seguridad: si el borrador habla de pagar sin el cobro, se repite una vez y sin herramientas', () => {
  const r = ts.slice(ts.indexOf('export async function redactar'));
  assert.match(r, /ctx\.modulos \?\?= elegirModulos\(/);
  assert.match(r, /!usoHerramientas/);
  assert.match(r, /mencionaPago\(texto\(respuesta\)\)/);
  assert.match(r, /if \(repetida\.stop_reason !== "tool_use" && texto\(repetida\)\) respuesta = repetida/);
});

test('el interruptor vive en la configuración del negocio y se anota en la bitácora', () => {
  const datos = readFileSync(new URL('../supabase/functions/_shared/datos.ts', import.meta.url), 'utf8');
  assert.match(datos, /prompt_por_modulos: fila\.prompt_por_modulos === true/, 'apagado por defecto');
  const web = readFileSync(new URL('../supabase/functions/webhook-whatsapp/index.ts', import.meta.url), 'utf8');
  assert.match(web, /ctx\.modulos \? \{ modulos: ctx\.modulos \}/);
  assert.match(web, /prompt_chars: ctx\.promptChars/);
  const sql = readFileSync(new URL('../supabase/sql/310-prompt-por-modulos.sql', import.meta.url), 'utf8');
  assert.match(sql, /add column if not exists prompt_por_modulos boolean not null default false/);
  assert.match(sql, /'modulos', \(l\.detalle::jsonb\) -> 'modulos'/);
  assert.ok(!/delete |drop table|truncate/i.test(sql), 'el SQL no borra nada');
});

test('el panel enseña el interruptor solo a quien administra y solo si la columna existe', () => {
  const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /id="bloqueModulosAdmin" hidden/);
  assert.match(html, /id="cfgPromptModulos"/);
  assert.match(app, /const ver = soyAdmin && modoActual\(\) === "ecommerce" && modulosDisponible\(\)/);
  assert.match(app, /if \(!\$\("bloqueModulosAdmin"\)\.hidden\) campos\.prompt_por_modulos = \$\("cfgPromptModulos"\)\.checked/);
  assert.match(app, /Array\.isArray\(f\.modulos\)/);
});

import { elegirModulos, pideCobro, mencionaPago } from '../supabase/functions/_compartido/modulos.js';

test('router: catálogo siempre; cobro solo cuando el cliente habla de pagar o está cerrando', () => {
  assert.deepEqual(elegirModulos({ textos: ['hola'] }), ['catalogo']);
  assert.deepEqual(elegirModulos({ textos: ['¿tienes Hoka en 38?'] }), ['catalogo']);
  assert.deepEqual(elegirModulos({ textos: ['quiero zapatillas', 'qué modelos tienes'] }), ['catalogo']);
  assert.deepEqual(elegirModulos({ textos: ['me llevo el Clifton, ¿cómo pago?'] }), ['catalogo', 'cobro']);
  assert.deepEqual(elegirModulos({ textos: ['ya pagué', 'te mandé la captura'] }), ['catalogo', 'cobro']);
  assert.deepEqual(elegirModulos({ textos: ['¿hacen envío a Arequipa?'] }), ['catalogo', 'cobro']);
  assert.deepEqual(elegirModulos({ textos: ['¿aceptan Yape?'] }), ['catalogo', 'cobro']);
  assert.deepEqual(elegirModulos(), ['catalogo']);
});

test('router: el cobro se queda unos mensajes y luego se va', () => {
  const textos = ['¿cómo pago?', 'ok', 'gracias', 'y tienen en azul?'];
  assert.deepEqual(elegirModulos({ textos: textos.slice(0, 3) }), ['catalogo', 'cobro']);
  assert.deepEqual(elegirModulos({ textos }), ['catalogo'], 'a los tres mensajes ya no lo mira');
});

test('router: el estado también cuenta', () => {
  assert.deepEqual(elegirModulos({ textos: ['listo'], estado: { talla: '38', modelos: [{ nombre: 'Hoka Clifton 10' }] } }), ['catalogo', 'cobro']);
  assert.deepEqual(elegirModulos({ textos: ['¿cuál me recomiendas?'], estado: { talla: '38', modelos: [{ nombre: 'A' }, { nombre: 'B' }] } }), ['catalogo']);
  assert.deepEqual(elegirModulos({ textos: ['sí'], estado: { talla: '38', modelos: [{ nombre: 'A' }, { nombre: 'B' }] } }), ['catalogo', 'cobro'], 'un «sí» con talla: ante la duda, con cobro');
  assert.deepEqual(elegirModulos({ textos: ['sí'], estado: null }), ['catalogo']);
});

test('router: palabras completas, sin tildes y sin falsos positivos', () => {
  assert.equal(pideCobro('¿Cuánto sería en total?'), true);
  assert.equal(pideCobro('PAGARÉ mañana'), true);
  assert.equal(pideCobro('un plinto de madera'), false);
  assert.equal(pideCobro('me gusta el color'), false);
  assert.equal(pideCobro(''), false);
  assert.equal(pideCobro(null), false);
});

test('router: la red de seguridad detecta cuando el borrador habla de pagar', () => {
  assert.equal(mencionaPago('Puedes pagar por Yape al 999 999 999'), true);
  assert.equal(mencionaPago('Te paso el link de pago'), true);
  assert.equal(mencionaPago('Tenemos el Clifton 10 en talla 38 a S/ 480'), false);
  assert.equal(mencionaPago(''), false);
});
