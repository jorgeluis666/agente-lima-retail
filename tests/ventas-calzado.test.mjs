import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buscar, buscarDetallado, distancia, tolerancia } from '../supabase/functions/_compartido/comercio.js';
import { limpiarCobro, mezclarCobro, textoCobro } from '../supabase/functions/_compartido/cobro.js';

const zapatillas = [
  { id: 'a', nombre: 'Hoka Clifton 10', descripcion_comercial: '', atributos: { color: 'azul marino con naranja', talla: 'EU 38' }, activo: true },
  { id: 'b', nombre: 'Hoka Mach 6', descripcion_comercial: '', atributos: { color: 'rosa' }, activo: true },
  { id: 'c', nombre: 'Nike Pegasus 41', descripcion_comercial: '', atributos: {}, activo: true },
  { id: 'd', nombre: 'Adidas Samba', descripcion_comercial: '', atributos: {}, activo: true },
  { id: 'e', nombre: 'On The Roger ADV Pro Clay', descripcion_comercial: '', atributos: {}, activo: true },
  { id: 'f', nombre: 'Autry Medalist Low', descripcion_comercial: '', atributos: {}, activo: true },
];
const ids = (q) => buscar(zapatillas, q).map((p) => p.id).sort().join('');

test('búsqueda tolerante: marcas mal escritas encuentran el producto', () => {
  assert.equal(ids('hoka'), 'ab');
  assert.equal(ids('Hooka'), 'ab');
  assert.equal(ids('hoja'), 'ab');
  assert.equal(ids('joka'), 'ab');
  assert.equal(ids('naik'), 'c');
  assert.equal(ids('adida'), 'd');
  assert.equal(ids('autri'), 'f');
});

test('búsqueda tolerante: palabras cortas o sin parecido no inventan coincidencias', () => {
  assert.equal(ids('un'), '');
  assert.equal(ids('puma'), '');
  assert.equal(ids('reebok'), '');
  assert.equal(tolerancia('on'), 0);
  assert.equal(tolerancia('hoka'), 1);
  assert.equal(tolerancia('saucony1'), 2);
  assert.equal(distancia('naik', 'nike'), 2, 'por eso «naik» va en los alias de marcas');
  assert.equal(distancia('hooka', 'hoka'), 1);
  assert.equal(distancia('hoja', 'hoka'), 1);
});

test('lo exacto va primero y solo lo hallado por parecido se marca como aproximado', () => {
  assert.equal(buscarDetallado(zapatillas, 'hoka').aproximada, false);
  assert.equal(buscarDetallado(zapatillas, 'hooka').aproximada, true);
  assert.equal(buscarDetallado(zapatillas, 'puma').aproximada, false);
  const dos = [{ id: 'x', nombre: 'Hoja de papel', atributos: {}, activo: true }, zapatillas[0]];
  assert.equal(buscar(dos, 'hoja')[0].id, 'x', 'una palabra exacta le gana a un parecido');
});

test('link de pago: solo https sin espacios; lo demás no se guarda', () => {
  assert.deepEqual(limpiarCobro({ link: 'https://mpago.la/abc' }), { link: 'https://mpago.la/abc' });
  assert.deepEqual(limpiarCobro({ link: 'mpago.la/abc' }), {});
  assert.deepEqual(limpiarCobro({ link: 'javascript:alert(1)' }), {});
  assert.deepEqual(limpiarCobro({ link: 'https://a.com/x y' }), {});
  assert.deepEqual(mezclarCobro({ link: 'https://a.com/x' }, { link: '' }), {});
  assert.match(textoCobro({ link: 'https://mpago.la/abc' }), /- Link de pago: https:\/\/mpago\.la\/abc/);
});

test('agente de productos: flujo de venta, estándares del negocio y fotos solo si las pide', () => {
  const ts = readFileSync(new URL('../supabase/functions/_shared/asistente.ts', import.meta.url), 'utf8');
  const prompt = ts.slice(ts.indexOf('function promptComercio'), ts.indexOf('function bloqueCobro'));
  for (const frase of ['nunca contestes solo «no encuentro»', 'aproximada=true', 'Primero conversa, luego muestra', 'nunca con un', 'Nunca mandes fotos que no pidió', 'ver la imagen de alguno', 'conversacional, inteligente y educada',
    'Sin stock o sin su talla', 'solo si en el catálogo existe', 'UN solo llamado a la acción']) {
    assert.ok(prompt.includes(frase), frase);
  }
  assert.match(prompt, /ctx\.estandares\.ejemplos/);
  assert.match(prompt, /bloqueCriterio\(ctx\.criterios\)/);
  assert.match(prompt, /Estándares del negocio/);
  const inicioFlujo = prompt.indexOf('Cómo vendes (en orden');
  const flujo = prompt.slice(inicioFlujo, prompt.indexOf('`;', inicioFlujo));
  assert.ok(flujo.length > 500 && !flujo.includes('`'), 'sin comillas invertidas en el flujo de venta (rompe deno check)');
  const com = readFileSync(new URL('../supabase/functions/_shared/comercio.ts', import.meta.url), 'utf8');
  assert.match(com, /base = paraTenis\.length \? paraTenis : catalogo/);
  assert.match(com, /buscarDetallado\(base, consulta/);
  assert.match(com, /aproximada: true/);
  assert.match(com, /pregunta cuál le gusta o si quiere ver otra/);
});

test('plantilla Calzado y color con nombre en el asistente de carga', () => {
  const cfg = readFileSync(new URL('../lr-config.js', import.meta.url), 'utf8');
  assert.match(cfg, /clave: "calzado"/);
  assert.match(cfg, /hoja, hooka, joka por Hoka/);
  const cat = readFileSync(new URL('../supabase/functions/asistente-catalogo/index.ts', import.meta.url), 'utf8');
  assert.match(cat, /COLOR: el color se identifica MIRANDO LA FOTO/);
  assert.match(cat, /link: \{ type: "string"/);
  const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  assert.match(app, /link: "cfgCobroLink"/);
  assert.match(readFileSync(new URL('../index.html', import.meta.url), 'utf8'), /id="cfgCobroLink"/);
});

test('bandeja: columna de 360px, alto mínimo y chat que llena el hilo', () => {
  const css = readFileSync(new URL('../estilos.css', import.meta.url), 'utf8');
  assert.match(css, /\.bandeja \{[^}]*grid-template-columns: 360px 1fr[^}]*min-height: max\(520px, calc\(100vh - 150px\)\)/);
  assert.match(css, /\.bandeja \{[^}]*grid-template-rows: minmax\(0, 1fr\)/);
  assert.match(css, /#hiloContenido:not\(\[hidden\]\) \{[^}]*display: flex[^}]*flex: 1[^}]*min-height: 0/);
});
