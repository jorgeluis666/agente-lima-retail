import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { agregarColumna, claveDeColumna, completarColumnas, contarConDato, MAX_COLUMNAS_CATALOGO } from '../supabase/functions/_compartido/columnas-catalogo.js';

const leer = (r) => readFileSync(new URL('../' + r, import.meta.url), 'utf8');

test('la clave de una columna es el nombre sin tildes ni mayúsculas', () => {
  assert.equal(claveDeColumna('Tipo de Pisada'), 'tipo de pisada');
  assert.equal(claveDeColumna('  Tonalidad!! '), 'tonalidad');
  assert.equal(claveDeColumna('Ñandú'), 'nandu');
});

test('sin nada guardado hay cuatro columnas base, en orden', () => {
  assert.deepEqual(completarColumnas([]).map((c) => c.key), ['marca', 'precio', 'atributos', 'entrega']);
  assert.deepEqual(completarColumnas(null).map((c) => c.orden), [1, 2, 3, 4]);
});

test('crear una columna: va al final, o después de la que se pida', () => {
  const a = agregarColumna([], { label: 'Uso' });
  assert.equal(a.ok, true);
  assert.deepEqual(a.columnas.map((c) => c.key), ['marca', 'precio', 'atributos', 'entrega', 'uso']);
  const b = agregarColumna(a.columnas, { label: 'Tipo de pisada', despues_de: 'Marca' });
  assert.deepEqual(b.columnas.map((c) => c.key), ['marca', 'tipo de pisada', 'precio', 'atributos', 'entrega', 'uso']);
  assert.deepEqual(b.columnas.map((c) => c.orden), [1, 2, 3, 4, 5, 6]);
});

test('no se duplica ni se pisa una columna fija; una oculta vuelve a verse', () => {
  assert.equal(agregarColumna([], { label: 'Marca' }).ok, false);
  assert.equal(agregarColumna([], { label: 'Estado' }).ok, false);
  assert.equal(agregarColumna([], { label: '   ' }).ok, false);
  const oculta = completarColumnas([{ key: 'uso', label: 'Uso', visible: false, orden: 9 }]);
  const r = agregarColumna(oculta, { label: 'USO' });
  assert.equal(r.ya_existia, true);
  assert.equal(r.columnas.find((c) => c.key === 'uso').visible, true);
  assert.equal(r.columnas.filter((c) => c.key === 'uso').length, 1);
});

test('hay un máximo de columnas propias', () => {
  let cols = [];
  for (let i = 0; i < MAX_COLUMNAS_CATALOGO; i++) cols = agregarColumna(cols, { label: 'Dato ' + String.fromCharCode(97 + i) }).columnas;
  assert.equal(agregarColumna(cols, { label: 'Una más' }).ok, false);
});

test('lo guardado con basura se limpia', () => {
  const l = completarColumnas([{ key: 'uso', label: 'Uso', tipo: 'raro' }, { key: 'foto', label: 'Foto' }, null, { key: 'Mal Clave', label: 'x' }, { key: 'uso', label: 'Otra' }]);
  assert.deepEqual(l.map((c) => c.key), ['uso', 'marca', 'precio', 'atributos', 'entrega']);
  assert.equal(l[0].tipo, 'texto');
});

test('cuenta cuántos productos ya traen el dato', () => {
  const ps = [{ atributos: { uso: 'correr' } }, { atributos: { Uso: 'urbana' } }, { atributos: { uso: '' } }, { atributos: {} }, {}];
  assert.equal(contarConDato(ps, 'uso'), 2);
});

test('asistente de carga: herramienta crear_columna_catalogo, que no dice «no puedo»', () => {
  const ts = leer('supabase/functions/asistente-catalogo/index.ts');
  assert.match(ts, /name: "crear_columna_catalogo"/);
  assert.match(ts, /llamada\.name === "crear_columna_catalogo" \? await crearColumna\(tenant/);
  assert.match(ts, /\.update\(\{ columnas_catalogo: r\.columnas \}\)\.eq\("tenant_id", tenant\)/);
  assert.match(ts, /nunca digas que no se puede crear una columna/);
});

test('panel: cabecera dinámica, botón +, arrastrar y soltar, y se relee tras el turno del asistente', () => {
  const html = leer('index.html');
  const app = leer('app.js');
  assert.match(html, /<tr id="prodCabecera"><\/tr>/);
  assert.match(html, /id="colPanel"/);
  assert.match(app, /e\.draggable = true/);
  for (const ev of ['dragstart', 'dragover', 'drop', 'dragend']) assert.ok(app.includes('"' + ev + '"'), ev);
  assert.match(app, /"Agregar una columna a la tabla"/);
  assert.match(app, /"Crear columna"/);
  assert.match(app, /update\(\{columnas_catalogo: lista\}\)\.eq\("app_id", colsApp\)/);
  assert.match(app, /await cargarColumnasCat\(\);\s+pintarCatalogo\(\);\s+\} catch \(err\) \{\s+pensando\.remove\(\)/);
  assert.match(app, /!\(excluir && excluir\.has\(claveCol\(k\)\)\)/);
  // La base de datos: una sola columna jsonb, con el tope.
  const sql = leer('supabase/sql/420-columnas-del-catalogo.sql');
  assert.match(sql, /add column if not exists columnas_catalogo jsonb not null default '\[\]'/);
  assert.match(sql, /jsonb_array_length\(columnas_catalogo\) <= 16/);
});
