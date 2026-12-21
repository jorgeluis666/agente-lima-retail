// Velocidad, fase 2 (A y B): caché corta de lo estable y una llamada menos al modelo con herramientas que solo anotan.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { conCache, vaciarCache } from '../supabase/functions/_shared/cache.ts';

const leer = (r) => readFileSync(new URL(r, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const w = leer('../supabase/functions/webhook-whatsapp/index.ts');
const a = leer('../supabase/functions/_shared/asistente.ts');

test('caché: lee una vez, sirve copias y vence', async () => {
  vaciarCache();
  let lecturas = 0;
  const leerDato = async () => { lecturas += 1; return { reglas: ['a', 'b'] }; };
  const uno = await conCache('t1', 'x', leerDato, 50);
  uno.reglas.push('contaminada');
  const dos = await conCache('t1', 'x', leerDato, 50);
  assert.equal(lecturas, 1, 'la segunda vez sale de la memoria');
  assert.deepEqual(dos.reglas, ['a', 'b'], 'lo que un turno cambie no llega al siguiente');
  await conCache('t2', 'x', leerDato, 50);
  assert.equal(lecturas, 2, 'cada negocio tiene la suya');
  await new Promise((r) => setTimeout(r, 70));
  await conCache('t1', 'x', leerDato, 50);
  assert.equal(lecturas, 3, 'vence');
});

test('caché: un error no se guarda', async () => {
  vaciarCache();
  let n = 0;
  await assert.rejects(conCache('t', 'e', async () => { n += 1; throw new Error('no'); }));
  const v = await conCache('t', 'e', async () => { n += 1; return 7; });
  assert.equal(v, 7);
  assert.equal(n, 2);
});

test('el webhook cachea lo estable y NO la configuración, el catálogo ni la conversación', () => {
  for (const c of ['estandares', 'conocimiento', 'criterios', 'reglas_modulos', 'temas', 'audios_momentos', 'modo']) {
    assert.ok(w.includes(`conCache(cliente.tenantId, "${c}"`), c);
  }
  assert.match(w, /leerConfig\(cliente\),/, 'la configuración se lee siempre: el interruptor del bot debe surtir efecto al instante');
  assert.ok(!/conCache\([^)]*config/.test(w));
  assert.ok(!/conCache\([^)]*(historial|catalogo|conversacion)/.test(w));
});

test('una llamada menos: solo con herramientas que anotan, todas bien y texto ya escrito', () => {
  assert.match(a, /HERRAMIENTAS_SILENCIOSAS = new Set\(\["guardar_nombre", "registrar_interes", "elegir_formato"\]\)/);
  assert.match(a, /usos\.every\(\(u\) => HERRAMIENTAS_SILENCIOSAS\.has\(u\.name\)\)/);
  assert.match(a, /salidas\.every\(\(s\) => \(s as \{ ok\?: boolean \} \| null\)\?\.ok !== false\) && texto\(respuesta\)\.trim\(\)/);
  assert.match(a, /stop_reason: "end_turn" \} as Anthropic\.Message;\s*break;/);
  // un fallo de la herramienta cuenta como no-ok y deja seguir al camino de siempre
  assert.match(a, /salidas\.push\(\{ ok: false \}\)/);
  assert.match(w, /llamada_ahorrada: true/);
  assert.match(leer('../app.js'), /se ahorró la segunda/);
});
