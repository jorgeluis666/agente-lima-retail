// Mejoras sugeridas de Diagnóstico: cifras por código, propuestas de Claude, y solo para Super Admin.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resumir, validarMejoras, sinDatos, ESQUEMA, MAX_MEJORAS } from '../supabase/functions/_compartido/mejoras.js';

const leer = (r) => readFileSync(new URL(r, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const sql = leer('../supabase/sql/450-mejoras-sugeridas.sql');
const funcion = leer('../supabase/functions/analizar-respuestas/index.ts');
const app = leer('../app.js');
const flujo = leer('../.github/workflows/desplegar-funciones.yml');

const fila = (total, extra = {}) => ({ evento: 'respondido', detalle: { veredicto: 'aprobado', ms: { total, modelo: total / 2, vueltas: 1 }, ...extra } });

test('las cifras salen de la bitácora: medianas, rápidas, rechazos y atajos', () => {
  const r = resumir([
    fila(4000), fila(6000),
    fila(30000, { veredicto: 'corregido', observaciones: ['Dice un precio que no está'], etiquetas: ['repeticion'] }),
    { evento: 'atajo de fotos', detalle: { ms: { total: 2000 } } },
    { evento: 'respondido', detalle: {} },
  ]);
  assert.equal(r.con_modelo, 3);
  assert.equal(r.atajos, 1);
  assert.equal(r.total.mediana, 6000);
  assert.equal(r.pct_en_8s, 67);
  assert.equal(r.veredictos.corregido, 1);
  assert.equal(r.motivos_de_rechazo['Dice un precio que no está'], 1);
  assert.equal(r.repeticiones, 1);
  assert.equal(r.mas_lentas[0].total, 30000);
});

test('sin respuestas no inventa cifras', () => {
  const r = resumir([]);
  assert.equal(r.con_modelo, 0);
  assert.equal(r.total.mediana, null);
  assert.equal(r.pct_en_8s, null);
});

test('a Claude no le llegan teléfonos ni correos', () => {
  assert.equal(sinDatos('Escribe a ana@correo.com o al +51 999 888 777'), 'Escribe a [correo] o al [número]');
  assert.match(sinDatos('Talla 38 a S/ 480'), /Talla 38 a S\/ 480/);
});

test('las propuestas se recortan a tres, sin repetir las que ya existen', () => {
  const m = (clave) => ({ clave, titulo: 'T ' + clave, tipo: 'otro' });
  const r = validarMejoras({ mejoras: [m('ya'), m('Una Cosa'), m('una-cosa'), m('b'), m('c'), m('d'), {}] }, [{ clave: 'ya' }]);
  assert.deepEqual(r.map((x) => x.clave), ['una-cosa', 'b', 'c']);
  assert.equal(r.length, MAX_MEJORAS);
  assert.equal(r[0].tipo, 'codigo');
  assert.deepEqual(validarMejoras(null), []);
  assert.equal(ESQUEMA.additionalProperties, false);
});

test('la función exige el secreto del cron o una sesión de Super Admin', () => {
  assert.match(funcion, /lr_agente_analisis_autorizar/);
  assert.ok(funcion.indexOf('lr_agente_super_admins') < funcion.indexOf('await intentar(tenantId)'));
  assert.match(funcion, /respuesta\.stop_reason !== "end_turn"/);
  assert.doesNotMatch(funcion, /lr_suite_agente_uso/);
});

test('las tablas quedan cerradas y las funciones del panel piden Super Admin', () => {
  assert.match(sql, /revoke all on table public\.lr_agente_analisis, public\.lr_agente_mejoras from anon, authenticated/);
  for (const nombre of ['lr_agente_mis_mejoras', 'lr_agente_mejora_marcar']) {
    const cuerpo = sql.slice(sql.indexOf(`function public.${nombre}(`), sql.indexOf('end $f$;', sql.indexOf(`function public.${nombre}(`)));
    assert.match(cuerpo, /if not public\.es_super_admin\(\)/, nombre);
  }
});

test('el panel pinta las mejoras sin innerHTML y la función se despliega sin JWT', () => {
  const bloque = app.slice(app.indexOf('// «Mejoras sugeridas»'), app.indexOf('async function cargarDiagnostico'));
  assert.doesNotMatch(bloque, /innerHTML/);
  assert.match(bloque, /!soyAdmin/);
  assert.match(flujo, /deploy analizar-respuestas --remote="\$REF" --yes --no-verify-jwt/);
});

test('Diagnóstico no crece sin fin: mejoras plegadas y respuestas de a pocas', () => {
  assert.match(app, /nodo\("details", "diag-fila diag-mejora"\)/);
  assert.match(app, /filas\.slice\(0, diagVer\)/);
  assert.match(leer('../index.html'), /id="diagVerMas" hidden/);
});
