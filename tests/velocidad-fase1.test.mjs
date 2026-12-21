// Velocidad, fase 1: lecturas a la vez, consumo anotado sin hacer esperar al cliente, y el tramo medido en Diagnóstico.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const leer = (r) => readFileSync(new URL(r, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const w = leer('../supabase/functions/webhook-whatsapp/index.ts');
const a = leer('../supabase/functions/_shared/asistente.ts');
const app = leer('../app.js');

test('la conversación, la configuración y la modalidad se piden a la vez', () => {
  assert.match(w, /const \[conversacion, config, modoLeido\] = await Promise\.all\(\[[\s\S]*?abrirConversacion\(/);
  // lo de anuncios sigue después de abrir la conversación, no antes
  assert.match(w, /abrirConversacion\([^)]*\)\.then\(async \(c\) => \{\s*if \(entrante\.anuncio\) await registrarOrigenAnuncio/);
});

test('las lecturas del negocio arrancan a la vez que el permiso del plan y solo si el bot va a contestar', () => {
  const iLect = w.indexOf('const lecturasP = atiende');
  const iPerm = w.indexOf('abrirAtencion(cliente, entrante.waId)');
  assert.ok(iLect > 0 && iPerm > iLect, 'se lanzan antes de esperar el permiso');
  assert.match(w, /\] = await lecturasP!;/);
  assert.match(w, /lecturasP\?\.catch\(\(\) => \{\}\)/);
});

test('el texto suelto se guarda mientras se pide el permiso; adjuntos y notas de voz, después de descargarlos', () => {
  assert.match(w, /const guardarTextoP = !entrante\.media && entrante\.texto\s*\? guardarMensajeCliente\(/);
  assert.match(w, /Promise\.allSettled\(\[\s*atiende \? abrirAtencion/);
  // la reserva se anota antes de propagar un fallo del guardado: así `finally` la suelta
  const iReserva = w.indexOf('reserva.id = permisoR.value.reserva_id');
  const iFallo = w.indexOf('throw guardadoR.reason');
  assert.ok(iReserva > 0 && iFallo > iReserva);
  // el mensaje repetido sigue cortando el turno
  assert.match(w, /if \(!nuevo\) \{\s*await anotar\("info", "webhook", "mensaje repetido, ignorado"/);
});

test('el catálogo y el historial se piden a la vez; el historial arranca con el mensaje ya guardado', () => {
  assert.match(w, /\[, todos\] = await Promise\.all\(\[precargarComercio\(ctx\), historialP\]\)/);
  assert.ok(w.indexOf('const historialP = historial(') > w.indexOf('if (!nuevo) {'), 'el historial se pide con el mensaje ya guardado');
  assert.match(w, /historialP\.catch\(\(\) => \{\}\)/);
});

test('el consumo se anota sin esperar y se espera al final, antes de soltar la reserva', () => {
  assert.equal((a.match(/await registrarUso\(/g) || []).length, 0, 'ninguna anotación de consumo bloquea la respuesta');
  assert.equal((a.match(/anotarUsoSinEsperar\(ctx, \{/g) || []).length, 3, 'modelo + las dos revisiones');
  assert.match(a, /\(ctx\.pendientes \?\?= \[\]\)\.push\(p\)/);
  assert.match(w, /reserva\.pendientes = ctx\.pendientes/);
  // se espera antes del registro «respondido» (con su tiempo) y, pase lo que pase, antes de liberar la reserva
  const iEspera = w.indexOf('await Promise.allSettled(ctx.pendientes ?? [])');
  assert.ok(iEspera > 0 && iEspera < w.indexOf('"respondido"'));
  assert.match(w, /await Promise\.allSettled\(reserva\.pendientes \?\? \[\]\);[\s\S]*?await liberarReserva\(reserva\.id\)/);
  assert.match(w, /consumo: msConsumo,/);
});

test('Diagnóstico enseña el «registro de consumo» y tolera las filas viejas que no lo traen', () => {
  assert.match(app, /\["consumo", "Registro de consumo"\], \["total", "Total"\]/);
  assert.match(app, /Number\.isFinite\(Number\(m\.consumo\)\) \? " · Registro de consumo "/);
});
