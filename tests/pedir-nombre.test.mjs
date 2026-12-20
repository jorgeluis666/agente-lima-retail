// Etapa 3a del playbook: pedir el nombre del cliente antes de enseñarle nada (interruptor por negocio).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { limpiarNombre, preguntaDeNombre, debePreguntarNombre, PREGUNTA_POR_DEFECTO } from '../supabase/functions/_compartido/nombre.js';

const leer = (r) => readFileSync(new URL(r, import.meta.url), 'utf8');

test('limpiarNombre: solo letras, sin emojis, «soy…» ni saludos, con inicial en mayúscula', () => {
  assert.equal(limpiarNombre('juan'), 'Juan');
  assert.equal(limpiarNombre('  MARÍA josé 🔥'), 'María José');
  assert.equal(limpiarNombre('soy luis'), 'Luis');
  assert.equal(limpiarNombre('Hola, me llamo Ana'), 'Ana');
  assert.equal(limpiarNombre('Ana12'), 'Ana');
  assert.equal(limpiarNombre('ñandú'), 'Ñandú');
  assert.equal(limpiarNombre('a'.repeat(80)).length <= 30, true);
  assert.equal(limpiarNombre('uno dos tres cuatro cinco').split(' ').length, 3, 'hasta 3 palabras');
});

test('limpiarNombre: lo que no puede ser un nombre queda vacío', () => {
  for (const malo of ['', null, undefined, '😀', '1234', 'hola', 'Hola buenas', 'sí', 'ok', 'x']) {
    assert.equal(limpiarNombre(malo), '', String(malo));
  }
});

test('preguntaDeNombre: la del negocio si la escribió, la genérica si no; con tope de 200', () => {
  assert.equal(preguntaDeNombre(''), PREGUNTA_POR_DEFECTO);
  assert.equal(preguntaDeNombre(null), PREGUNTA_POR_DEFECTO);
  assert.equal(preguntaDeNombre('  ¿Cómo te llamas?  '), '¿Cómo te llamas?');
  assert.equal(preguntaDeNombre('x'.repeat(500)).length, 200);
});

test('debePreguntarNombre: solo encendido, sin nombre, sin preguntar antes y sin respuestas previas', () => {
  const ok = { activo: true, nombre: null, preguntado: false, hayRespuestasPrevias: false };
  assert.equal(debePreguntarNombre(ok), true);
  assert.equal(debePreguntarNombre({ ...ok, activo: false }), false);
  assert.equal(debePreguntarNombre({ ...ok, activo: undefined }), false);
  assert.equal(debePreguntarNombre({ ...ok, nombre: 'Juan' }), false);
  assert.equal(debePreguntarNombre({ ...ok, preguntado: true }), false, 'se pregunta una sola vez');
  assert.equal(debePreguntarNombre({ ...ok, hayRespuestasPrevias: true }), false, 'no interrumpe una charla en curso');
});

test('SQL 350: dos columnas, apagado por defecto, tope de 200, sin datos de la cuenta', () => {
  const sql = leer('../supabase/sql/350-pedir-nombre.sql');
  assert.match(sql, /add column if not exists pedir_nombre boolean not null default false/);
  assert.match(sql, /add column if not exists pregunta_nombre text/);
  assert.match(sql, /length\(pregunta_nombre\) <= 200/);
  assert.doesNotMatch(sql, /@limaretail\.com|jorgeluis/i);
  const ver = leer('../supabase/sql/350-verificacion.sql');
  assert.match(ver, /as columna_pedir_nombre/);
  assert.match(ver, /as tope_de_200/);
});

test('el webhook pregunta el nombre ANTES del atajo de fotos y guarda el nombre en cada turno', () => {
  const w = leer('../supabase/functions/webhook-whatsapp/index.ts');
  const iNombre = w.indexOf('atajoDeNombre(ctx as any, estadoPrevio)');
  const iFotos = w.indexOf('atajoDeFotos(ctx as any');
  assert.ok(iNombre > 0 && iFotos > iNombre, 'el nombre se pide antes de mandar fotos');
  assert.match(w, /ctx\.nombreCliente = estadoPrevio\.nombre_cliente/);
  assert.match(w, /nombre_cliente: ctx\.nombreCliente \?\? estadoPrevio\.nombre_cliente \?\? null/);
  assert.match(w, /nombre_preguntado: estadoPrevio\.nombre_preguntado === true/);
});

test('atajoDeNombre: sin modelo, una sola vez, no en pruebas y marca que ya se preguntó', () => {
  const a = leer('../supabase/functions/_shared/atajo.ts');
  const i = a.indexOf('export async function atajoDeNombre');
  const f = a.slice(i, a.indexOf('export async function atajoDeFotos'));
  assert.match(f, /ctx\.config\.pedir_nombre !== true \|\| ctx\.prueba\) return false/);
  assert.match(f, /e\.nombre_cliente \|\| e\.nombre_preguntado === true\) return false/);
  assert.match(f, /previos\.some\(\(m\) => m\.rol === "asistente"\)/);
  assert.match(f, /nombre_preguntado: true/);
  assert.doesNotMatch(f, /pedir\(|redactar\(|Anthropic/, 'no llama al modelo');
});

test('el agente: herramienta guardar_nombre solo sin nombre y con el interruptor; el nombre va limpio al prompt', () => {
  const t = leer('../supabase/functions/_shared/asistente.ts');
  assert.match(t, /h\.name !== "guardar_nombre" \|\| \(ctx\.config\.pedir_nombre === true && !ctx\.nombreCliente\)/);
  assert.match(t, /"guardar_nombre", "calcular_total"\];/, 'es una herramienta de comercio');
  assert.match(t, /const limpio = limpiarNombre\(entrada\.nombre\)/);
  assert.match(t, /ctx\.nombreCliente = limpio/);
  const b = t.slice(t.indexOf('function bloqueNombre'), t.indexOf('function bloqueNombre') + 900);
  assert.match(b, /if \(!ctx\.config\.pedir_nombre\) return ""/, 'sin interruptor no hay bloque');
  assert.match(b, /no insistas ni se lo vuelvas a preguntar/);
});

test('panel: interruptor y frase propia, solo en negocios que venden y si existe la columna', () => {
  const app = leer('../app.js');
  assert.match(app, /Object\.hasOwn\(configFila, "pedir_nombre"\)/);
  assert.match(app, /campos\.pedir_nombre = \$\("cfgPedirNombre"\)\.checked/);
  assert.match(app, /campos\.pregunta_nombre = \$\("cfgPreguntaNombre"\)\.value\.trim\(\) \|\| null/);
  const html = leer('../index.html');
  assert.match(html, /id="cfgPedirNombre"/);
  assert.match(html, /id="cfgPreguntaNombre" maxlength="200"/);
  assert.match(html, /app\.js\?v=\d+/);
});
