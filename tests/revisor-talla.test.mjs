import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tallaDe, tallaParaRevisor } from '../supabase/functions/_compartido/estadoconv.js';

test('el revisor sabe la talla que el cliente ya dio', () => {
  assert.equal(tallaParaRevisor(null), '');
  assert.match(tallaParaRevisor(tallaDe(['¿Tienes Nike en talla 45?', '¿Qué marcas tienes?'])), /Talla 45\./);
  const fuente = readFileSync(new URL('../supabase/functions/_shared/asistente.ts', import.meta.url), 'utf8');
  assert.match(fuente, /tallaParaRevisor\(ctx\.tallaCliente\)/);
});
