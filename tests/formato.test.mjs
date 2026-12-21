// «Formato inteligente»: el modelo propone el formato, el código decide si se puede.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  FORMATOS, tipoDeEntrada, criterioLimpio, bloqueDeFormato, resolverFormato, sumarFormato, MAX_CRITERIO_FORMATO,
} from '../supabase/functions/_compartido/formato.js';
import { buildWhatsAppPayload } from '../supabase/functions/_compartido/payloadwa.js';

const leer = (r) => readFileSync(new URL(r, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('tipoDeEntrada: lo que mandó el cliente según Meta', () => {
  assert.equal(tipoDeEntrada({ texto: 'hola' }), 'texto');
  assert.equal(tipoDeEntrada({ media: { clase: 'audio' }, texto: '' }), 'nota_de_voz');
  assert.equal(tipoDeEntrada({ media: { clase: 'imagen' } }), 'imagen');
  assert.equal(tipoDeEntrada({ botonId: 'foto_1', texto: 'Ver Clifton' }), 'toco_una_opcion');
  assert.equal(tipoDeEntrada({ texto: '  ' }), 'otro');
  assert.equal(tipoDeEntrada({ media: { clase: 'rara' } }), 'archivo');
  assert.equal(tipoDeEntrada(), 'otro');
});

test('resolverFormato: sin pedido o inválido, todo sale como siempre', () => {
  for (const malo of [undefined, null, '', 'video', 'constructor', 3]) {
    assert.deepEqual(resolverFormato(malo, { modelos: 5, usarBotones: true }), { formato: null, cambio: false, motivo: 'sin_pedido' });
  }
});

test('resolverFormato: el link de pago manda siempre', () => {
  const r = resolverFormato('carrusel', { modelos: 4, usarBotones: true, linkDePago: true });
  assert.equal(r.formato, null);
  assert.equal(r.cambio, true);
});

test('resolverFormato: texto siempre se puede', () => {
  assert.equal(resolverFormato('texto', { modelos: 0 }).formato, 'texto');
  assert.equal(resolverFormato('texto', { modelos: 0 }).cambio, false);
});

test('resolverFormato: lo interactivo pide botones encendidos y al menos 2 modelos', () => {
  for (const f of ['botones', 'lista', 'carrusel']) {
    assert.deepEqual(resolverFormato(f, { modelos: 3, usarBotones: false }), { formato: 'texto', cambio: true, motivo: 'botones_apagados' });
    assert.equal(resolverFormato(f, { modelos: 1, usarBotones: true }).formato, 'texto');
    assert.equal(resolverFormato(f, { modelos: 0, usarBotones: true }).motivo, 'faltan_modelos');
  }
  assert.equal(resolverFormato('carrusel', { modelos: 2, usarBotones: true }).formato, 'carrusel');
  assert.equal(resolverFormato('lista', { modelos: 2, usarBotones: true }).formato, 'lista');
  assert.equal(resolverFormato('botones', { modelos: 3, usarBotones: true }).formato, 'botones');
});

test('resolverFormato: botones con más de 3 modelos pasa a lista', () => {
  assert.deepEqual(resolverFormato('botones', { modelos: 4, usarBotones: true }), { formato: 'lista', cambio: true, motivo: 'son_mas_de_3' });
});

test('resolverFormato: audio_solo solo si la nota de voz ya salió', () => {
  assert.equal(resolverFormato('audio_solo', { audioYaEnviado: true }).formato, 'audio_solo');
  const sin = resolverFormato('audio_solo', { audioYaEnviado: false });
  assert.equal(sin.formato, null);
  assert.equal(sin.motivo, 'no_salio_audio');
});

test('el formato resuelto produce un payload válido de Meta', () => {
  const ops = [1, 2, 3, 4].map((i) => ({ id: `foto_${i}`, titulo: `Ver modelo ${i}`, descripcion: 'S/ 100.00' }));
  const lista = buildWhatsAppPayload('51999', { mensaje: 'Mira', tipo_sugerido: 'lista', opciones: ops.slice(0, 2) }, {});
  assert.equal(lista.tipo, 'lista');
  const botones = buildWhatsAppPayload('51999', { mensaje: 'Mira', tipo_sugerido: 'botones', opciones: ops.slice(0, 3) }, {});
  assert.equal(botones.tipo, 'botones');
  const texto = buildWhatsAppPayload('51999', { mensaje: 'Mira', tipo_sugerido: 'texto', opciones: ops }, {});
  assert.equal(texto.tipo, 'texto');
});

test('bloqueDeFormato: cuenta lo que Meta dio y respeta los ajustes', () => {
  const b = bloqueDeFormato({ tipoEntrada: 'nota_de_voz', desdeAnuncio: true, usadosAntes: ['lista', 'texto'], usarBotones: true, audioYaEnviado: true, criterio: 'Con audio si pregunta por garantía' });
  assert.match(b, /nota de voz/);
  assert.match(b, /anuncio/);
  assert.match(b, /lista, texto/);
  assert.match(b, /carrusel/);
  assert.match(b, /audio_solo/);
  assert.match(b, /Criterio del dueño del negocio: Con audio si pregunta por garantía/);
  const sinBotones = bloqueDeFormato({ tipoEntrada: 'texto', usarBotones: false });
  assert.doesNotMatch(sinBotones, /carrusel/);
  assert.doesNotMatch(sinBotones, /audio_solo/);
  assert.doesNotMatch(sinBotones, /Criterio del dueño/);
});

test('criterioLimpio: una línea y con tope', () => {
  assert.equal(criterioLimpio('  hola\n\n  mundo  '), 'hola mundo');
  assert.equal(criterioLimpio('x'.repeat(900)).length, MAX_CRITERIO_FORMATO);
  assert.equal(criterioLimpio(null), '');
});

test('sumarFormato guarda los últimos 5', () => {
  assert.deepEqual(sumarFormato(['a', 'b', 'c', 'd', 'e'], 'f'), ['b', 'c', 'd', 'e', 'f']);
  assert.deepEqual(sumarFormato(undefined, 'texto'), ['texto']);
  assert.deepEqual(sumarFormato(['x', 3], null), ['x']);
});

test('conexiones: ajuste apagado por defecto, herramienta solo con el ajuste y el panel lo guarda', () => {
  const datos = leer('../supabase/functions/_shared/datos.ts');
  assert.match(datos, /formato_ia: fila\.formato_ia === true/);
  const asis = leer('../supabase/functions/_shared/asistente.ts');
  assert.match(asis, /formatoActivo\(ctx\) \? \[HERRAMIENTA_FORMATO\] : \[\]/);
  assert.match(asis, /if \(nombre === "elegir_formato"\)/);
  assert.deepEqual(FORMATOS, ['texto', 'botones', 'lista', 'carrusel', 'audio_solo', 'ubicacion', 'documento']);
  const web = leer('../supabase/functions/webhook-whatsapp/index.ts');
  assert.match(web, /config\.formato_ia === true && ctx\.formatoPedido/);
  const app = leer('../app.js');
  assert.match(app, /campos\.formato_ia = \$\("cfgFormatoIA"\)\.checked/);
  const sql = leer('../supabase/sql/430-formato-inteligente.sql');
  assert.match(sql, /formato_ia boolean not null default false/);
});
