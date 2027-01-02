import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  opcionesDeModelos, elegirModelos, esAfirmacionCorta, marcaDe, modelosOfrecidos, ofreceFotos,
  parecidos, recortarHistorial, resumenDeEstado, revisionNecesaria, tallaDe, tituloBoton, vigente, recientes,
} from '../supabase/functions/_compartido/estadoconv.js';

const leer = (r) => readFileSync(new URL('../' + r, import.meta.url), 'utf8');
const modelos = [{ id: 'a', nombre: 'Hoka Clifton 10' }, { id: 'b', nombre: 'Hoka Mach 6' }];
const vistos = [
  { producto_id: 'a', nombre: 'Hoka Clifton 10', disponible: true, tiene_foto: true },
  { producto_id: 'b', nombre: 'Hoka Mach 6', disponible: true, tiene_foto: true },
  { producto_id: 'c', nombre: 'Brooks Ghost 16', disponible: true, tiene_foto: true },
];

test('el caso de la captura: «Sí» tras «¿te mando la foto?» elige todos los modelos mostrados', () => {
  const oferta = 'Sí, tenemos Hoka en talla EU 38. 1. Hoka Clifton 10, S/ 480. 2. Hoka Mach 6, S/ 480. ¿Quieres que te envíe la foto de alguno para elegir?';
  assert.equal(ofreceFotos(oferta), true);
  const ofrecidos = modelosOfrecidos(oferta, vistos);
  assert.deepEqual(ofrecidos.map((m) => m.id), ['a', 'b']); // Brooks no se nombró: no entra
  for (const dicho of ['Si', 'Sí', 'ok', 'dale', 'mándame', 'ok dale', 'sí por favor', 'mándame las fotos']) {
    assert.deepEqual(elegirModelos(dicho, ofrecidos).map((m) => m.id), ['a', 'b'], dicho);
  }
});

test('un nombre o «todos» eligen lo que toca; una pregunta o una charla distinta no se interceptan', () => {
  assert.deepEqual(elegirModelos('el clifton', modelos).map((m) => m.id), ['a']);
  assert.deepEqual(elegirModelos('solo el mach 6', modelos).map((m) => m.id), ['b']);
  assert.deepEqual(elegirModelos('mándame todos', modelos).map((m) => m.id), ['a', 'b']);
  assert.deepEqual(elegirModelos('mándame el clifton y el mach', modelos).map((m) => m.id), ['a', 'b']);
  assert.deepEqual(elegirModelos('cuánto cuesta el clifton?', modelos), []);
  assert.deepEqual(elegirModelos('no gracias', modelos), []);
  assert.deepEqual(elegirModelos('quiero comprar', modelos), []);
  assert.deepEqual(elegirModelos('sí pero cuánto cuesta el envío', modelos), []);
  assert.deepEqual(elegirModelos('Si', []), []);
  assert.equal(esAfirmacionCorta('hola'), false);
  assert.equal(esAfirmacionCorta('no'), false);
});

test('opciones: un id foto_<producto> por modelo, con el precio de descripción y título de 20 como máximo', () => {
  const ops = opcionesDeModelos(modelos, [{ producto_id: 'a', precio_vigente: 'S/ 480.00' }]);
  assert.deepEqual(ops.map((o) => o.id), ['foto_a', 'foto_b']);
  assert.deepEqual(ops.map((o) => o.titulo), ['Ver Clifton 10', 'Ver Mach 6']);
  assert.equal(ops[0].descripcion, 'S/ 480.00');
  for (const n of ['On The Roger ADV Pro Clay', 'Autry Medalist Low', 'Saucony Endorphin Speed 4']) {
    assert.ok(tituloBoton(n).length <= 20, n);
  }
});

test('estado: vigencia, talla, marca, historial recortado y resumen', () => {
  assert.equal(vigente({ at: new Date().toISOString() }), true);
  assert.equal(vigente({ at: new Date(Date.now() - 4 * 3600e3).toISOString() }), false);
  assert.equal(vigente({}), false);
  assert.equal(tallaDe(['Hola, tienes hoja en talla 38 ?']), '38');
  assert.equal(tallaDe(['busco zapatillas', 'EU 40']), '40');
  assert.equal(tallaDe(['hola']), null);
  assert.equal(marcaDe(vistos.slice(0, 2)), 'Hoka');
  assert.equal(marcaDe(vistos), null);
  const hilo = Array.from({ length: 12 }, (_, i) => ({ rol: i % 2 ? 'cliente' : 'asistente', texto: String(i) }));
  const v = recortarHistorial(hilo, 6);
  assert.ok(v.length <= 6 && v[0].rol === 'cliente');
  assert.equal(recortarHistorial(hilo, 99).length <= 12, true);
  assert.match(resumenDeEstado({ fase: 'esperando_foto', talla: '38', modelos }), /esperando_foto.*38.*Clifton/);
  assert.equal(resumenDeEstado({}), '');
});

test('revisor y repetición', () => {
  assert.equal(revisionNecesaria('¿Qué talla usas?'), false);
  assert.equal(revisionNecesaria('Perfecto, ¿te mando la foto?'), false);
  assert.equal(revisionNecesaria('El Clifton está a S/ 480'), true);
  assert.equal(revisionNecesaria('Sí, está disponible'), true);
  assert.equal(parecidos('Perfecto, en talla EU 38 tenemos dos modelos disponibles: Clifton y Mach', 'Sí, en talla EU 38 tenemos dos modelos disponibles: Clifton y Mach'), true);
  assert.equal(parecidos('Ahí los tienes. ¿Cuál te gusta más?', 'Sí, tenemos dos modelos en talla 38 a S/ 480'), false);
});

test('el webhook usa el atajo antes del modelo, recorta el historial y manda botones', () => {
  const w = leer('supabase/functions/webhook-whatsapp/index.ts');
  assert.ok(w.indexOf('atajoDeFotos(') < w.indexOf('await responder(ctx'), 'el atajo va antes del modelo');
  assert.match(w, /recortarHistorial\(todos, config\.ventana_historial\)/);
  assert.match(w, /buildWhatsAppPayload\(/);
  assert.match(w, /enviarPayload\(cliente, armado\.payload\)/);
  assert.match(w, /entrante\.botonId/);
  assert.match(w, /guardarEstadoIA\(/);
  assert.match(w, /etiquetas:/);
  assert.match(w, /ms: \{\s*previo: msPrevio/);
});

test('el modelo recibe el prompt con caché y el estado aparte; las tres reglas están en el prompt', () => {
  const a = leer('supabase/functions/_shared/asistente.ts');
  assert.match(a, /cache_control: \{ type: "ephemeral" \}/);
  assert.match(a, /ctx\.contextoWa \?\?= await contextoDe\("whatsapp"\)/);
  assert.match(a, /Anti-repetición: nunca vuelvas a listar en texto productos/);
  assert.match(a, /Confirmaciones cortas: si ofreciste enviar fotos/);
  assert.match(a, /Respuestas breves: mantén cada respuesta concisa/);
  assert.match(a, /!esComercio\(ctx\) \|\| revisionNecesaria\(primero\)/);
});

test('SQL 270 y configuración: columnas, límites y valores por defecto', () => {
  const sql = leer('supabase/sql/270-estado-conversacion.sql');
  for (const c of ['estado_ia jsonb', 'usar_botones boolean not null default true', 'ventana_historial integer not null default 6', "accion_si_foto text not null default 'fotos'", 'between 4 and 12']) {
    assert.ok(sql.includes(c), c);
  }
  const d = leer('supabase/functions/_shared/datos.ts');
  assert.match(d, /usar_botones: fila\.usar_botones !== false/);
  assert.match(d, /Math\.min\(12, Math\.max\(4,/);
});

test('se recuerdan los productos más recientes, sin repetir', () => {
  const p = (n) => ({ producto_id: 'p' + n });
  const lista = Array.from({ length: 14 }, (_, i) => p(i));
  assert.deepEqual(recientes(lista).map((x) => x.producto_id).slice(0, 2), ['p2', 'p3']);
  assert.equal(recientes(lista).at(-1).producto_id, 'p13', 'lo recién buscado no se pierde');
  assert.deepEqual(recientes([p(1), p(2), p(1)]).map((x) => x.producto_id), ['p2', 'p1']);
  assert.deepEqual(recientes(undefined), []);
  assert.match(leer('supabase/functions/webhook-whatsapp/index.ts'), /const vistos = recientes\(/);
  assert.match(leer('supabase/functions/_shared/asistente.ts'), /en esta conversación \(en este mensaje y en los anteriores\)/);
});
