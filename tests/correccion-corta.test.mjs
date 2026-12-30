// La corrección del filtro sigue la conversación con el modelo en vez de empezar de cero.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resumir } from '../supabase/functions/_compartido/mejoras.js';

const leer = (r) => readFileSync(new URL(r, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const asistente = leer('../supabase/functions/_shared/asistente.ts');
const redactar = asistente.slice(asistente.indexOf('export async function redactar('), asistente.indexOf('export function reglasDuras'));

test('la corrección reusa el borrador y lo consultado, y devuelve antes los resultados pendientes', () => {
  assert.match(redactar, /const hilo = observaciones\.length \? ctx\.hilo : undefined;\n\s*ctx\.hilo = undefined;/);
  assert.match(redactar, /content: \[\.\.\.hilo\.pendientes, \{/);
  assert.match(redactar, /no repitas herramientas/);
  assert.match(redactar, /pendientes = resultados;/);
});

test('el hilo solo se guarda si el turno cerró con texto; si la corrección falla, se redacta de cero', () => {
  assert.match(redactar, /respuesta\.stop_reason === "end_turn" && texto\(respuesta\)\.trim\(\)\) \{\n\s*ctx\.hilo =/);
  assert.match(redactar, /if \(!hilo\) throw error;[\s\S]*return await redactar\(ctx, previos, observaciones\);/);
});

test('el análisis separa las cifras por día de Lima', () => {
  const fila = (creado_at, total) => ({ evento: 'respondido', creado_at, detalle: { ms: { total } } });
  const r = resumir([fila('2026-12-29T02:00:00Z', 4000), fila('2026-12-29T23:00:00Z', 6000), fila('2026-12-23T15:00:00Z', 20000)]);
  assert.deepEqual(Object.keys(r.por_dia), ['2026-12-23', '2026-12-28', '2026-12-29']);
  assert.equal(r.por_dia['2026-12-23'].total, 20000);
  assert.equal(r.mas_lentas[0].fecha, '2026-12-23');
});
