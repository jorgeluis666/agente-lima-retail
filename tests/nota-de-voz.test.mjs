// Etapa 4b del playbook: el agente envía la nota de voz del tema que el cliente nombró.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tipoDeAudio, rutaDeAudioValida, audiosPendientes, notaDeAudiosParaElModelo, audioDeMomentoPendiente } from '../supabase/functions/_compartido/audio.js';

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
  assert.match(t, /rutaDeAudioValida\(ruta, cliente\.tenantId\)/);
  assert.match(t, /tipoDeAudio\(bytes\)/);
  assert.match(t, /enviarMedia\(cliente, waId, "audio", mediaId\)/);
  assert.match(t, /\(nota de voz\) \$\{nombre\}/, 'queda en el historial');
  assert.match(t, /estado\.audios_enviados = \[\.\.\.enviados, clave\]/);
  assert.match(t, /const tema = pendientes\[0\]/, 'un audio por mensaje');
  assert.match(t, /ctx\.audiosTurno = salida/);
  assert.match(t, /mandarAudio\(ctx, tema\.audio_ruta, tema\.nombre, tema\.id, estado\)/);
});

test('el webhook: el audio sale antes del modelo, solo en tiendas, y el estado conserva los audios enviados', () => {
  const w = leer('../supabase/functions/webhook-whatsapp/index.ts');
  const iAtajo = w.indexOf('await atajoDeFotos(');
  const iAudio = w.indexOf('await enviarAudiosDeTemas(');
  const iPrecarga = w.indexOf('Promise.all([precargarComercio(ctx)');
  assert.ok(iAtajo > 0 && iAudio > iAtajo && iPrecarga > iAudio);
  assert.match(w, /if \(ctx\.modo === "ecommerce"\) \{\s+await enviarAudiosDeTemas/);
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

test('audios por momento: ruta en la carpeta «momentos», una vez por conversación y solo los dos momentos fijos', () => {
  const t = '11111111-1111-1111-1111-111111111111';
  assert.equal(rutaDeAudioValida(`${t}/momentos/a.ogg`, t), true);
  assert.equal(rutaDeAudioValida(`22222222-2222-2222-2222-222222222222/momentos/a.ogg`, t), false);
  assert.equal(rutaDeAudioValida(`${t}/momentos/../x.ogg`, t), false);
  const audios = { cobro: { ruta: `${t}/momentos/c.ogg` }, catalogo: { ruta: `${t}/momentos/p.ogg` } };
  assert.deepEqual(audioDeMomentoPendiente('cobro', audios, []), { clave: 'momento:cobro', nombre: 'Cobro y pago', ruta: `${t}/momentos/c.ogg` });
  assert.equal(audioDeMomentoPendiente('cobro', audios, ['momento:cobro']), null, 'no se repite');
  assert.equal(audioDeMomentoPendiente('catalogo', audios, ['momento:cobro']).nombre, 'Productos y venta');
  assert.equal(audioDeMomentoPendiente('cobro', {}, []), null, 'sin audio configurado');
  assert.equal(audioDeMomentoPendiente('pedido', { pedido: { ruta: 'x' } }, []), null, 'solo los momentos fijos');
});

test('el envío por momento: cobro antes de contestar (si habla de pagar), productos después de la respuesta', () => {
  const t = leer('../supabase/functions/_shared/audio.ts');
  assert.match(t, /!pideCobro\(texto\)/);
  assert.match(t, /ctx\.audiosTurno\?\.enviados\.length/, 'un audio por mensaje');
  const w = leer('../supabase/functions/webhook-whatsapp/index.ts');
  const iTemas = w.indexOf('await enviarAudiosDeTemas(');
  const iCobro = w.indexOf('await enviarAudioDeCobro(');
  const iModelo = w.indexOf('await responder(ctx, previos)');
  const iTexto = w.indexOf('await guardarMensajePropio(cliente, entrante.waId, resultado.texto');
  const iProductos = w.indexOf('await enviarAudioDeProductos(');
  assert.ok(iTemas > 0 && iCobro > iTemas && iModelo > iCobro, 'cobro: después del tema y antes del modelo');
  assert.ok(iProductos > iTexto && iTexto > iModelo, 'productos: después de guardar el texto');
  assert.match(w, /if \(normal && vistosTurno\.length\) await enviarAudioDeProductos/);
  assert.match(w, /leerAudiosDeMomentos\(cliente\)/);
  const d = leer('../supabase/functions/_shared/datos.ts');
  assert.match(d, /from\("lr_agente_momentos_audios"\)/);
  assert.match(d, /if \(error\) return \{\}/, 'sin el SQL 410 no hay audios y nada se rompe');
});

test('SQL 410: tabla por negocio y momento, ruta atada a la carpeta «momentos» y bucket ampliado', () => {
  const sql = leer('../supabase/sql/410-audios-de-momentos.sql');
  assert.match(sql, /momento in \('catalogo', 'cobro'\)/);
  assert.match(sql, /primary key \(tenant_id, momento\)/);
  assert.match(sql, /tenant_id::text \|\| '\/momentos\/'/);
  assert.match(sql, /in \('temas', 'momentos'\)/);
  assert.doesNotMatch(sql, /@limaretail\.com|jorgeluis/i);
  assert.match(leer('../supabase/sql/410-verificacion.sql'), /as bucket_admite_momentos/);
});
