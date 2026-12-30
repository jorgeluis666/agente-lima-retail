import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {prometeSinHacer, TEXTO_NO_HECHO} from '../supabase/functions/_compartido/promesa.js';

const ts = readFileSync(new URL('../supabase/functions/asistente-catalogo/index.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('reconoce los anuncios de algo que todavía no pasó', () => {
  for (const t of ['Gracias, voy a cargar las 6 zapatillas.', 'Además creo la columna «Uso» y guardo el abono.', 'Ahora guardo los productos.']) {
    assert.ok(prometeSinHacer(t), t);
  }
  for (const t of ['¿La pongo como deportiva o urbana?', 'Creo que es la talla 38.', 'Toca «Guardar producto» cuando quieras.', TEXTO_NO_HECHO]) {
    assert.ok(!prometeSinHacer(t), t);
  }
});

test('insiste una vez y, si no hizo nada, lo dice', () => {
  assert.match(ts, /!hizo && !insistido && r\.stop_reason === "end_turn" && prometeSinHacer\(textoFinal\)/);
  assert.match(ts, /textoFinal = TEXTO_NO_HECHO/);
  assert.match(ts, /max_tokens: 8000/);
});
