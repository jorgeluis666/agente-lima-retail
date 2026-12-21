import test from 'node:test';
import assert from 'node:assert/strict';
import {
  anonimizar, armarMuestra, limpiarHallazgos, MAX_CONVERSACIONES, MAX_MENSAJES_CONV, MAX_CHARS_MENSAJE, HERRAMIENTA_HALLAZGOS,
} from '../supabase/functions/_compartido/conversaciones.js';

test('anonimizar: quita teléfonos y correos, deja precios y tallas', () => {
  assert.equal(anonimizar('Escríbeme al 987 654 321 o a ana@correo.com'), 'Escríbeme al [número] o a [correo]');
  assert.equal(anonimizar('Cuesta S/ 1,250.00 en talla 39 40 41'), 'Cuesta S/ 1,250.00 en talla 39 40 41');
  assert.equal(anonimizar('+51 987-654-321'), '[número]');
  assert.equal(anonimizar('a'.repeat(1000)).length, MAX_CHARS_MENSAJE);
});

test('armarMuestra: agrupa por chat sin teléfonos, orden de lectura, y solo chats donde escribió el cliente', () => {
  const filas = [
    { wa_id: '519111', rol: 'asistente', texto: 'Claro, en talla 40 sí.', creado_at: '3' },
    { wa_id: '519111', rol: 'cliente', texto: '¿Tienen talla 40?', creado_at: '2' },
    { wa_id: '519222', rol: 'asistente', texto: 'Hola', creado_at: '1' },
  ];
  const m = armarMuestra(filas);
  assert.equal(m.conversaciones, 1);
  assert.match(m.texto, /### Conversación 1\nCliente: ¿Tienen talla 40\?\nAgente: Claro/);
  assert.doesNotMatch(m.texto, /519/);
});

test('armarMuestra: topes de conversaciones y de mensajes por conversación', () => {
  const filas = [];
  for (let c = 0; c < MAX_CONVERSACIONES + 5; c++) {
    for (let k = 0; k < MAX_MENSAJES_CONV + 5; k++) filas.push({ wa_id: 'w' + c, rol: 'cliente', texto: 'mensaje ' + k, creado_at: '' });
  }
  const m = armarMuestra(filas);
  assert.equal(m.conversaciones, MAX_CONVERSACIONES);
  assert.equal((m.texto.match(/^Cliente:/gm) || []).length, MAX_CONVERSACIONES * MAX_MENSAJES_CONV);
});

const CTX = { momentos: { catalogo: 'Productos y venta', cobro: 'Cobro y pago' }, temas: ['Garantía y cambios'], criterios: ['¿Hacen envíos?'] };

test('limpiarHallazgos: descarta lo repetido, lo vacío y los destinos que no existen', () => {
  const r = limpiarHallazgos({
    preguntas: [
      { pregunta: '¿Hacen envíos?', extractos: ['x'], respuesta: 'sí' },
      { pregunta: '¿Aceptan Yape?', extractos: ['¿Puedo pagar con Yape 987654321?', 'otro', 'tercero'], respuesta: 'Sí, aceptamos Yape.' },
      { pregunta: '¿ACEPTAN yape?', extractos: [], respuesta: '' },
      { pregunta: '   ', extractos: [] },
    ],
    reglas: [
      { destino: 'catalogo', tipo: 'siempre', texto: 'Ofrece primero lo que hay en stock.', motivo: 'Preguntan por stock' },
      { destino: 'Productos y venta', tipo: 'siempre', texto: 'ofrece primero lo que hay en stock.' },
      { destino: 'garantía y cambios', tipo: 'nunca', texto: 'No prometas devolver el dinero.' },
      { destino: 'tema inventado', tipo: 'nunca', texto: 'x' },
      { destino: 'cobro', tipo: 'quizás', texto: 'x' },
    ],
  }, CTX);
  assert.equal(r.preguntas.length, 1);
  assert.equal(r.preguntas[0].pregunta, '¿Aceptan Yape?');
  assert.deepEqual(r.preguntas[0].extractos, ['¿Puedo pagar con Yape [número]?', 'otro']);
  assert.equal(r.reglas.length, 2);
  assert.deepEqual(r.reglas[0].destino, { tipo: 'momento', clave: 'catalogo', nombre: 'Productos y venta' });
  assert.deepEqual(r.reglas[1].destino, { tipo: 'tema', clave: 'Garantía y cambios', nombre: 'Garantía y cambios' });
});

test('limpiarHallazgos: entrada rara no rompe y la herramienta solo propone', () => {
  assert.deepEqual(limpiarHallazgos(null, CTX), { preguntas: [], reglas: [] });
  assert.deepEqual(limpiarHallazgos({ preguntas: 'x', reglas: 5 }, CTX), { preguntas: [], reglas: [] });
  assert.equal(HERRAMIENTA_HALLAZGOS.name, 'proponer_hallazgos');
});
