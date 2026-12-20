// Etapa 4b del playbook: el agente envía la nota de voz del tema que el cliente nombró.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tipoDeAudio, rutaDeAudioValida, audiosPendientes, notaDeAudiosParaElModelo } from '../supabase/functions/_compartido/audio.js';

const leer = (r) => readFileSync(new URL(r, import.meta.url), 'utf8');
const bytes = (...partes) => {
  const salida = [];
  for (const p of partes) salida.push(...(typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : p));
  while (salida.length < 40) salida.push(0);
  return new Uint8Array(salida);
};

test('tipoDeAudio: reconoce por los bytes lo que WhatsApp acepta y rechaza el resto', () => {
  assert.equal(tipoDeAudio(bytes('OggS', [0, 2], new Array(20).fill(0), 'OpusHead')), 'audio/ogg');
  assert.equal(tipoDeAudio(bytes('OggS', [0, 2], new Array(20).fill(0), '\x01vorbis')), null, 'ogg Vorbis no sirve');
  assert.equal(tipoDeAudio(bytes([0, 0, 0, 24], 'ftypM4A ')), 'audio/mp4');
  assert.equal(tipoDeAudio(bytes('#!AMR\n')), 'audio/amr');
  assert.equal(tipoDeAudio(bytes('ID3', [3, 0])), 'audio/mpeg');
  assert.equal(tipoDeAudio(bytes([0xff, 0xf1, 0x50])), 'audio/aac');
  assert.equal(tipoDeAudio(bytes([0xff, 0xfb, 0x90])), 'audio/mpeg');
  assert.equal(tipoDeAudio(bytes([0xff, 0xd8, 0xff, 0xe0], 'JFIF')), null, 'una foto no es audio');
  assert.equal(tipoDeAudio(new Uint8Array(5)), null);
  assert.equal(tipoDeAudio(null), null);
});

test('rutaDeAudioValida: solo la carpeta de temas del propio negocio', () => {
  const t = '11111111-1111-1111-1111-111111111111';
  assert.equal(rutaDeAudioValida(`${t}/temas/a.ogg`, t), true);
  assert.equal(rutaDeAudioValida(`22222222-2222-2222-2222-222222222222/temas/a.ogg`, t), false);
  assert.equal(rutaDeAudioValida(`${t}/temas/../x.ogg`, t), false);
  assert.equal(rutaDeAudioValida(`${t}/otra/a.ogg`, t), false);
  assert.equal(rutaDeAudioValida('', t), false);
});

test('audiosPendientes: una vez por tema y solo los que tienen audio', () => {
  const temas = [{ id: 'a', audio_ruta: 'x' }, { id: 'b', audio_ruta: null }, { id: 'c', audio_ruta: 'y' }];
  assert.deepEqual(audiosPendientes(temas, []).map((t) => t.id), ['a', 'c']);
  assert.deepEqual(audiosPendientes(temas, ['a']).map((t) => t.id), ['c']);
  assert.deepEqual(audiosPendientes(undefined, undefined), []);
});

test('nota para el modelo: dice qué salió y qué no, y sin audios no dice nada', () => {
  assert.equal(notaDeAudiosParaElModelo([], []), '');
  assert.match(notaDeAudiosParaElModelo(['Veja y Autry'], []), /Ya le enviaste.*Veja y Autry.*no repitas/s);
  assert.match(notaDeAudiosParaElModelo([], ['Veja y Autry']), /No se pudo enviar.*por escrito/s);
});

test('el envío: descarga de la carpeta del negocio, revisa los bytes, apunta el tema antes de seguir', () => {
  const t = leer('../supabase/functions/_shared/audio.ts');
  assert.match(t, /const BUCKET_AUDIOS = "audios-agente"/);
  assert.match(t, /temasActivados\(\[texto\], ctx\.temas \?\? \[\]\)/, 'solo mira el mensaje de ahora');
  assert.match(t, /if \(ctx\.prueba\) return/);
  assert.match(t, /rutaDeAudioValida\(tema\.audio_ruta, cliente\.tenantId\)/);
  assert.match(t, /tipoDeAudio\(bytes\)/);
  assert.match(t, /enviarMedia\(cliente, waId, "audio", mediaId\)/);
  assert.match(t, /\(nota de voz\) \$\{tema\.nombre\}/, 'queda en el historial');
  assert.match(t, /estado\.audios_enviados = \[\.\.\.enviados, tema\.id\]/);
  assert.match(t, /const tema = pendientes\[0\]/, 'un audio por mensaje');
  assert.match(t, /ctx\.audiosTurno = salida/);
});

test('el webhook: el audio sale antes del modelo, solo en tiendas, y el estado conserva los audios enviados', () => {
  const w = leer('../supabase/functions/webhook-whatsapp/index.ts');
  const iAtajo = w.indexOf('await atajoDeFotos(');
  const iAudio = w.indexOf('await enviarAudiosDeTemas(');
  const iPrecarga = w.indexOf('await precargarComercio(ctx)');
  assert.ok(iAtajo > 0 && iAudio > iAtajo && iPrecarga > iAudio);
  assert.match(w, /if \(ctx\.modo === "ecommerce"\) await enviarAudiosDeTemas/);
  assert.match(w, /audios_enviados: Array\.isArray\(estadoPrevio\.audios_enviados\) \? estadoPrevio\.audios_enviados : \[\]/);
  assert.match(w, /\{ audio: ctx\.audiosTurno \}/, 'el Diagnóstico muestra el audio');
});

test('temas: la columna de audio es opcional (sin SQL 370 se leen igual) y el prompt lleva la nota', () => {
  const d = leer('../supabase/functions/_shared/datos.ts');
  assert.match(d, /pedir\("id, nombre, palabras, siempre, nunca, audio_ruta"\)/);
  assert.match(d, /if \(error\) \(\{ data, error \} = await pedir\("id, nombre, palabras, siempre, nunca"\)\)/);
  const a = leer('../supabase/functions/_shared/asistente.ts');
  assert.match(a, /notaDeAudiosParaElModelo\(ctx\.audiosTurno\?\.enviados, ctx\.audiosTurno\?\.fallidos\)/);
  assert.match(a, /audiosTurno\?: \{ enviados: string\[\]; fallidos: string\[\] \}/);
});
