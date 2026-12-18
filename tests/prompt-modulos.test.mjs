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

test('promptComercio arma núcleo, catálogo, cobro y cierre, en ese orden', () => {
  assert.match(pieza('promptComercio'),
    /nucleoComercio\(ctx\) \+ moduloCatalogo\(\) \+ moduloCobro\(ctx\) \+ cierreComercio\(ctx\)/);
});

test('cada pieza tiene lo suyo y nada de lo ajeno', () => {
  assert.match(pieza('nucleoComercio'), /no agendas citas/);
  const cat = pieza('moduloCatalogo');
  assert.match(cat, /Cómo vendes \(en orden/);
  assert.match(cat, /Reglas para no dar vueltas/);
  assert.ok(!/bloqueCobro|bloqueLinkMP|ctx\./.test(cat), 'el catálogo es texto fijo, sin datos del cliente');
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
