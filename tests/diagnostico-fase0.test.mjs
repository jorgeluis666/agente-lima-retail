// Fase 0 de Diagnóstico: medir mejor (sub-tramos del previo, tiempo por herramienta) y compararlo en el panel.
// No cambia lo que el agente hace: solo lo que anota y lo que el panel enseña.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const leer = (r) => readFileSync(new URL(r, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const webhook = leer('../supabase/functions/webhook-whatsapp/index.ts');
const asistente = leer('../supabase/functions/_shared/asistente.ts');
const app = leer('../app.js');

test('webhook: cada tramo del previo se marca en orden y la suma cierra en msPrevio', () => {
  const orden = ['conversacion', 'config', 'plan', 'descarga', 'voz', 'adjunto', 'guardar', 'lecturas', 'modo', 'atajos', 'audios', 'catalogo', 'historial'];
  let desde = webhook.indexOf('const subPrevio');
  assert.ok(desde > 0);
  for (const m of orden) {
    const i = webhook.indexOf(`marca("${m}")`, desde);
    assert.ok(i > desde, `marca("${m}") falta o está fuera de orden`);
    desde = i;
  }
  assert.ok(webhook.indexOf('const msPrevio = Date.now() - inicio') > desde, 'msPrevio se calcula después de la última marca');
  assert.match(webhook, /let ultimaMarca = inicio;/, 'el primer tramo arranca en el mismo reloj que el total');
  assert.match(webhook, /previo_detalle: subPrevio/);
  // Solo mide: las llamadas de siempre siguen en el mismo orden relativo.
  const secuencia = ['abrirConversacion(', 'leerConfig(cliente)', 'abrirAtencion(', 'guardarMensajeCliente(', 'leerEstandares(cliente)', 'leerModo(cliente)',
    'atajoDeNombre(', 'atajoDeFotos(', 'enviarAudiosDeTemas(', 'precargarComercio(ctx)', 'historial(cliente, entrante.waId, 20)'];
  let p = webhook.indexOf('async function atender');
  for (const s of secuencia) {
    const i = webhook.indexOf(s, p);
    assert.ok(i > p, `${s} cambió de lugar`);
    p = i;
  }
});

test('asistente: vueltas del modelo, tiempo por herramienta y revisor llamado u omitido', () => {
  assert.match(asistente, /msModelo\.vueltas = \(msModelo\.vueltas \?\? 0\) \+ 1/);
  assert.match(asistente, /function anotarHerramienta\(ctx: Contexto, nombre: string, ms: number\)/);
  assert.equal((asistente.match(/anotarHerramienta\(ctx, uso\.name,/g) || []).length, 2, 'tanto si la herramienta sale bien como si falla');
  assert.match(asistente, /lista\.length < 12/);
  assert.match(asistente, /m\.revisor_llamadas = \(m\.revisor_llamadas \?\? 0\) \+ 1/);
  assert.match(asistente, /if \(primero && !hayQueRevisar\)[^\n]*revisor_omitido = true/);
  assert.match(webhook, /herramientas_detalle: ctx\.ms\.herramientas_detalle/);
  // lo que decide el comportamiento no se tocó
  assert.match(asistente, /const hayQueRevisar = !esComercio\(ctx\) \|\| revisionNecesaria\(primero\);/);
  assert.match(asistente, /thinking: \{ type: "adaptive" \}/);
});

test('el RPC ya devuelve todo `ms`, así que no hace falta SQL nuevo', () => {
  const sql = leer('../supabase/sql/290-diagnostico-respuestas.sql');
  assert.match(sql, /'ms', \(l\.detalle::jsonb\) -> 'ms'/);
  assert.doesNotMatch(sql, /'texto'/, 'sigue sin devolver el contenido de los mensajes');
});

test('panel: resumen de las 50 nuevas contra las 50 anteriores, sin innerHTML', () => {
  assert.match(app, /p_limite: 200/);
  assert.match(app, /modelo\.slice\(0, 50\)/);
  assert.match(app, /modelo\.slice\(50, 100\)/);
  assert.ok(!/\.innerHTML\s*=/.test(app));
  assert.match(leer('../index.html'), /id="diagResumen"/);
  assert.match(app, /Respuestas en 8 s o menos/);
  assert.match(app, /Revisor: se saltó/);

  // La cuenta del promedio, ejecutada de verdad.
  const fases = app.match(/const DIAG_FASES = \[[\s\S]*?\];\n/)[0];
  const fn = app.match(/function diagPromedios\(filas\) \{[\s\S]*?\n  \}\n/)[0];
  const diagPromedios = new Function(fases + fn + '\nreturn diagPromedios;')();
  const filas = [
    { ms: { previo: 1000, modelo: 3000, herramientas: 0, revisor: 0, envio: 500, total: 4500 } },
    { ms: { previo: 3000, modelo: 5000, herramientas: 2000, revisor: 4000, envio: 500, total: 14500 } },
  ];
  const r = diagPromedios(filas);
  assert.equal(r.n, 2);
  assert.equal(r.previo, 2000);
  assert.equal(r.modelo, 4000);
  assert.equal(r.total, 9500);
  assert.equal(r.rapidas, 1);
  assert.equal(diagPromedios([{ ms: {} }]).previo, null, 'sin dato no se inventa un cero');
});
