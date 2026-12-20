// El prompt del comercio se arma con piezas (núcleo, catálogo, cobro, cierre). Hoy se cargan todas y
// el texto es el de siempre; estas pruebas fijan la estructura para poder cargar solo las que toquen.
import { notaDeAudiosParaElModelo } from '../supabase/functions/_compartido/audio.js';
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
    /nucleoComercio\(ctx\) \+ moduloCatalogo\(\) \+ reglasDeModulo\(ctx, "catalogo"\) \+ moduloCobro\(ctx\) \+\s+cierreComercio\(ctx\)/);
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
  assert.match(partes, /!ctx\.config\.prompt_por_modulos\) return \{ fijo: promptSistema\(ctx\), variable: bloqueNombre\(ctx\) \+ bloqueTemas\(ctx\) \}/,
    'apagado, el prompt es el de siempre (y solo se le suman los temas del dueño)');
  assert.match(partes, /REGLAS_SEGURAS/);
  assert.match(partes, /variable: \(modulos\.includes\("cobro"\) \? moduloCobro\(ctx\) : ""\) \+ bloqueNombre\(ctx\) \+ bloqueTemas\(ctx\)/);
  assert.ok(!/moduloCobro/.test(partes.slice(0, partes.lastIndexOf('variable:'))), 'el cobro no va en la parte fija');
  const pedir = ts.slice(ts.indexOf('async function pedir('), ts.indexOf('export async function redactar') > 0 ? ts.indexOf('async function pedir(') + 3500 : undefined);
  assert.match(pedir, /partes\.fijo \+ ctx\.contextoWa, cache_control/);
  assert.match(pedir, /if \(partes\.variable\) bloques\.push\(\{ type: "text", text: partes\.variable, cache_control/);
});

test('el link de pago solo viaja con el módulo de cobro cargado', () => {
  assert.match(ts, /\.filter\(\(h\) => h\.name !== "crear_link_de_pago" \|\| cobroCargado\(ctx\)\)/);
  assert.match(ts, /const cobroCargado = \(ctx: Contexto\) =>\s+moduloActivo\(ctx, "cobro"\) && \(!ctx\.config\.prompt_por_modulos/);
});

test('red de seguridad: si el borrador habla de pagar sin el cobro, se repite una vez y sin herramientas', () => {
  const r = ts.slice(ts.indexOf('export async function redactar'));
  // La decisión vive en decidirModulos (la comparte la vista previa del panel) y redactar la llama.
  assert.match(ts, /export function decidirModulos[\s\S]*ctx\.modulos \?\?= elegirModulos\(/);
  assert.match(r, /decidirModulos\(ctx, mensajes\);/);
  assert.match(r, /!usoHerramientas/);
  assert.match(r, /mencionaPago\(texto\(respuesta\)\)/);
  assert.match(r, /if \(repetida\.stop_reason !== "tool_use" && texto\(repetida\)\) respuesta = repetida/);
});

test('el interruptor vive en la configuración del negocio y se anota en la bitácora', () => {
  const datos = readFileSync(new URL('../supabase/functions/_shared/datos.ts', import.meta.url), 'utf8');
  assert.match(datos, /prompt_por_modulos: fila\.prompt_por_modulos === true/, 'apagado por defecto');
  const web = readFileSync(new URL('../supabase/functions/webhook-whatsapp/index.ts', import.meta.url), 'utf8');
  assert.match(web, /ctx\.modulos \|\| ctx\.temasActivos\?\.length/);
  assert.match(web, /modulos: \[\.\.\.\(ctx\.modulos \?\? \[\]\), \.\.\.\(ctx\.temasActivos \?\? \[\]\)\.map\(\(t\) => `tema:\$\{t\.nombre\}`\)\]/);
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

// ── Etapa 3: reglas por módulo ──────────────────────────────────────────────
const sinTipos = (f) => f
  .replace('ctx: Contexto, modulo: string): string', 'ctx, modulo)')
  .replace('(titulo: string, items: string[])', '(titulo, items)')
  .replace(/\(x\) =>/g, '(x) =>');

test('las reglas de un módulo se escriben solo en ese módulo y sin reglas no hay bloque', () => {
  const f = new Function(sinTipos(pieza('reglasDeModulo')).replace('function reglasDeModulo', 'return function reglasDeModulo') + '\n}')();
  const ctx = { reglasModulos: { cobro: { siempre: ['Recuerda el abono'], nunca: ['No ofrezcas descuentos'] }, catalogo: { siempre: [], nunca: [] } } };
  const cobro = f(ctx, 'cobro');
  assert.match(cobro, /Siempre:\n- Recuerda el abono/);
  assert.match(cobro, /Nunca:\n- No ofrezcas descuentos/);
  assert.equal(f(ctx, 'catalogo'), '', 'un módulo sin reglas no añade nada');
  assert.equal(f({}, 'cobro'), '');
  assert.equal(f(ctx, 'humano'), '');
});

test('las reglas del cobro viajan con el cobro y las del catálogo con la parte fija', () => {
  assert.match(pieza('moduloCobro'), /reglasDeModulo\(ctx, "cobro"\)/);
  assert.match(pieza('moduloCobro'), /if \(!moduloActivo\(ctx, "cobro"\)\) return ""/, 'cobro apagado no se carga');
  const partes = pieza('promptPartes');
  assert.match(partes, /reglasDeModulo\(ctx, "catalogo"\) \+ cierreComercio\(ctx\)/);
  assert.ok(!/reglasDeModulo\(ctx, "cobro"\)/.test(partes.slice(0, partes.indexOf('variable:'))), 'las reglas del cobro no van en la parte fija');
});

test('con el cobro apagado no hay módulo, ni link de pago, ni red de seguridad', () => {
  assert.match(ts, /const moduloActivo = \(ctx: Contexto, modulo: string\) =>/);
  assert.match(ts, /activos: ctx\.config\.modulos_activos/);
  assert.match(ts, /!ctx\.modulos\.includes\("cobro"\) && moduloActivo\(ctx, "cobro"\)/);
});

test('el router no añade el cobro si el negocio lo apagó', () => {
  const activos = ['catalogo', 'pedido', 'humano'];
  assert.deepEqual(elegirModulos({ textos: ['me llevo el Clifton, ¿cómo pago?'], activos }), ['catalogo']);
  assert.deepEqual(elegirModulos({ textos: ['¿cómo pago?'], activos: ['catalogo', 'cobro'] }), ['catalogo', 'cobro']);
  assert.deepEqual(elegirModulos({ textos: ['¿cómo pago?'], activos: null }), ['catalogo', 'cobro']);
});

test('las reglas se leen sin tumbar la conversación y se cargan en cada mensaje', () => {
  const datos = readFileSync(new URL('../supabase/functions/_shared/datos.ts', import.meta.url), 'utf8');
  const f = datos.slice(datos.indexOf('export async function leerReglasModulos'), datos.indexOf('export async function leerCriterios'));
  assert.match(f, /\.from\("lr_agente_modulos_reglas"\)/);
  assert.match(f, /\.eq\("tenant_id", cliente\.tenantId\)/);
  assert.match(f, /return \{\};/, 'si falla, el agente contesta como antes');
  assert.match(datos, /modulos_activos: Array\.isArray\(fila\.modulos_activos\)/);
  const web = readFileSync(new URL('../supabase/functions/webhook-whatsapp/index.ts', import.meta.url), 'utf8');
  assert.match(web, /leerReglasModulos\(cliente\)/);
  assert.match(web, /\r?\n    reglasModulos,\r?\n/);
});

test('el panel guarda las reglas por tema solo si la tabla existe, valida antes de escribir y no toca otros momentos', () => {
  const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  for (const id of ['momCatalogoSiempre', 'momCatalogoNunca', 'momCobroSiempre', 'momCobroNunca', 'cfgModuloCobro', 'pasoMomentosBoton']) {
    assert.ok(html.includes(`id="${id}"`), id);
  }
  assert.match(html, /data-paso="momentos"/);
  assert.match(app, /reglasDisponible = !r\.error/);
  assert.match(app, /const reglasNuevas = reglasDisponible \? leerReglasModulos\(\) : null;/);
  assert.match(app, /if \(reglasNuevas\) await guardarReglasModulos\(reglasNuevas\)/);
  assert.match(app, /mios\.has\(f\.modulo\) && !quedan\.has\(clave\(f\)\)/, 'solo borra reglas de los momentos que muestra');
  assert.match(app, /const TOPE_REGLAS = 10/);
  assert.match(app, /entre 3 y 300 letras/);
  assert.ok(!/\.innerHTML\s*=/.test(app), 'sin innerHTML');
});

// ── Temas propios ───────────────────────────────────────────────────────────
import { temasActivados } from '../supabase/functions/_compartido/modulos.js';

const TEMAS = [
  { id: '1', nombre: 'Garantía y cambios', palabras: ['garantía', 'cambio', 'devolución'] },
  { id: '2', nombre: 'Delivery', palabras: ['delivery', 'a domicilio', 'olva'] },
  { id: '3', nombre: 'Tallas', palabras: ['talla'] },
];
const nombres = (textos, temas = TEMAS) => temasActivados(textos, temas).map((t) => t.nombre);

test('temas: se activan con las palabras del cliente, sin importar tildes ni mayúsculas', () => {
  assert.deepEqual(nombres(['¿Tienen GARANTIA?']), ['Garantía y cambios']);
  assert.deepEqual(nombres(['quiero una devolución']), ['Garantía y cambios']);
  assert.deepEqual(nombres(['hola, ¿qué modelos tienen?']), []);
  assert.deepEqual(nombres(['¿hacen delivery? y ¿cuánto dura la garantía?']), ['Garantía y cambios', 'Delivery']);
});

test('temas: una palabra de 4 letras o más vale como comienzo de otra, las cortas deben ser exactas', () => {
  assert.deepEqual(nombres(['¿cuántas garantías dan?']), ['Garantía y cambios'], 'garantía → garantías');
  assert.deepEqual(nombres(['quiero cambiar de talla']), ['Tallas'], '«cambio» no empieza «cambiar»: hay que escribir la raíz');
  assert.deepEqual(nombres(['quiero cambiar de talla'], [{ id: '4', nombre: 'Cambios', palabras: ['cambi'] }]), ['Cambios'], 'con la raíz «cambi» sí');
  assert.deepEqual(nombres(['tallas disponibles']), ['Tallas']);
  const cortos = [{ id: '9', nombre: 'Uno', palabras: ['no'] }];
  assert.deepEqual(nombres(['nota importante'], cortos), [], '«no» no salta dentro de «nota»');
  assert.deepEqual(nombres(['no gracias'], cortos), ['Uno']);
});

test('temas: las frases valen y se miran solo los últimos 3 mensajes', () => {
  assert.deepEqual(nombres(['¿envían a domicilio?']), ['Delivery']);
  assert.deepEqual(nombres(['¿cómo es la garantía?', 'ok', 'gracias']), ['Garantía y cambios']);
  assert.deepEqual(nombres(['¿cómo es la garantía?', 'ok', 'gracias', 'tienes en azul?']), [], 'a los tres mensajes ya no lo mira');
});

test('temas: sin temas, sin textos o sin palabras no se activa nada', () => {
  assert.deepEqual(temasActivados(['garantía'], []), []);
  assert.deepEqual(temasActivados(['garantía'], null), []);
  assert.deepEqual(temasActivados([], TEMAS), []);
  assert.deepEqual(temasActivados(['garantía'], [{ id: 'x', nombre: 'Vacío', palabras: [] }]), []);
  assert.deepEqual(temasActivados(['garantía'], [{ id: 'x', nombre: 'Raro', palabras: ['  ', '...'] }]), []);
});

test('temas: el bloque del prompt solo existe con temas activos y va en la parte variable', () => {
  const f = new Function('notaDeAudiosParaElModelo', sinTipos(pieza('bloqueTemas'))
    .replace('function bloqueTemas(ctx: Contexto): string', 'return function bloqueTemas(ctx)')
    .replace('(titulo: string, items: string[])', '(titulo, items)') + '\n}')(notaDeAudiosParaElModelo);
  assert.equal(f({}), '');
  assert.equal(f({ temasActivos: [] }), '');
  const txt = f({ temasActivos: [{ nombre: 'Garantía y cambios', siempre: ['Explica que son 30 días'], nunca: ['No prometas devolver el dinero'] }] });
  assert.match(txt, /## Garantía y cambios\nSiempre:\n- Explica que son 30 días\nNunca:\n- No prometas devolver el dinero/);
  assert.match(txt, /ganan sobre la frase «Déjame confirmar ese detalle con el encargado»/, 'la regla del dueño gana sobre el «confirmo con el encargado» de siempre');
  assert.match(txt, /confirma solo lo que aquí NO figure/);
  const partes = pieza('promptPartes');
  assert.match(partes, /variable: bloqueNombre\(ctx\) \+ bloqueTemas\(ctx\)/, 'sin módulos, los temas igual se suman');
  assert.ok(!/bloqueTemas/.test(partes.slice(0, partes.indexOf('const modulos'))) || /variable: bloqueNombre\(ctx\) \+ bloqueTemas/.test(partes));
});

test('temas: se leen sin tumbar la conversación y se activan una vez por mensaje', () => {
  const datos = readFileSync(new URL('../supabase/functions/_shared/datos.ts', import.meta.url), 'utf8');
  const f = datos.slice(datos.indexOf('export async function leerTemas'), datos.indexOf('export async function leerCriterios'));
  assert.match(f, /\.from\("lr_agente_temas"\)/);
  assert.match(f, /\.eq\("tenant_id", cliente\.tenantId\)/);
  assert.match(f, /\.limit\(5\)/);
  assert.match(f, /return \[\];/, 'si falla, el agente contesta como antes');
  assert.match(ts, /ctx\.temasActivos \?\?= temasActivados\(textosDelCliente\(mensajes\), ctx\.temas\)/);
  assert.match(ts, /esComercio\(ctx\) && ctx\.temas\?\.length && !ctx\.seguimiento/);
  const web = readFileSync(new URL('../supabase/functions/webhook-whatsapp/index.ts', import.meta.url), 'utf8');
  assert.match(web, /leerTemas\(cliente\)/);
  assert.match(web, /\r?\n    temas,\r?\n/);
});

test('temas: el SQL 330 pone los topes en la base y cierra la tabla a otros clientes', () => {
  const sql = readFileSync(new URL('../supabase/sql/330-temas-propios.sql', import.meta.url), 'utf8');
  assert.match(sql, /create table if not exists public\.lr_agente_temas/);
  assert.match(sql, /tenant_id uuid not null references public\.lr_agente_tenants\(id\) on delete cascade/);
  assert.ok(!/tenant_id[^\n]*default/.test(sql.replace(/--[^\n]*/g, '')), 'tenant_id sin valor por defecto');
  assert.match(sql, />= 5 then/);
  assert.match(sql, /between 3 and 30/);
  assert.match(sql, /between 3 and 300/);
  assert.match(sql, /cardinality\(siempre\) \+ cardinality\(nunca\) between 1 and 10/);
  assert.equal((sql.match(/create policy "producto /g) || []).length, 4);
  assert.match(sql, /revoke all on public\.lr_agente_temas from anon/);
  assert.ok(!/drop table|truncate|delete from/i.test(sql), 'el SQL no borra datos');
  const ver = readFileSync(new URL('../supabase/sql/330-verificacion.sql', import.meta.url), 'utf8');
  assert.equal((ver.match(/'OK'/g) || []).length, 6);
});

test('el panel de temas valida antes de escribir, borra primero y respeta el tope de 5', () => {
  const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  for (const id of ['zonaTemas', 'cfgTemas', 'botonAnadirTema']) assert.ok(html.includes(`id="${id}"`), id);
  assert.match(html, /id="zonaTemas" hidden/);
  assert.match(app, /const TOPE_TEMAS = 5;/);
  assert.match(app, /temasDisponible = !r\.error/);
  assert.match(app, /const temasNuevos = temasDisponible \? leerTemas\(\) : null;/);
  assert.match(app, /if \(temasNuevos\) await guardarTemas\(temasNuevos\)/);
  assert.match(app, /entre 3 y 40 letras/);
  assert.match(app, /de 1 a 10 palabras/);
  assert.ok(app.indexOf('const borrar = temasOriginales') < app.indexOf('const datos = {nombre: t.nombre'), 'borra antes de insertar');
  assert.match(app, /String\(x\)\.startsWith\("tema:"\)/, 'el Diagnóstico muestra los temas');
  assert.ok(!/\.innerHTML\s*=/.test(app));
});

test('temasActivados devuelve el mismo tipo de tema que recibe (si no, deno check falla en el CI)', () => {
  const js = readFileSync(new URL('../supabase/functions/_compartido/modulos.js', import.meta.url), 'utf8');
  assert.match(js, /@template \{\{nombre: string, palabras: string\[\]\}\} T/);
  assert.match(js, /@returns \{T\[\]\} los temas activados/);
  assert.ok(!/@returns \{object\[\]\}/.test(js));
});

test('los precios que el dueño escribe en temas y reglas no se toman por inventados', () => {
  const ts = readFileSync(new URL('../supabase/functions/_shared/asistente.ts', import.meta.url), 'utf8');
  const i = ts.indexOf('const textoDelDueno');
  assert.ok(i > 0, 'falta leer los números de temas y reglas');
  const trozo = ts.slice(i, i + 500);
  assert.match(trozo, /ctx\.temasActivos/);
  assert.match(trozo, /ctx\.reglasModulos/);
  assert.match(trozo, /permitidos\.add\(enteroDe\(n\)\)/);
});
