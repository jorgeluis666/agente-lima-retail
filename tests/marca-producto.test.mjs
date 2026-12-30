import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { inferirMarca, marcaDeProducto, atributosSinMarca, leerAtributos, validarProducto, aplicarCampos } from '../supabase/functions/_compartido/catalogo.js';
import { buscar } from '../supabase/functions/_compartido/comercio.js';
import { marcaDe } from '../supabase/functions/_compartido/estadoconv.js';

const leer = (r) => readFileSync(new URL('../' + r, import.meta.url), 'utf8');

test('la marca sale del nombre cuando empieza por una conocida', () => {
  assert.equal(inferirMarca('Hoka Mach 6'), 'Hoka');
  assert.equal(inferirMarca('On The Roger ADV Pro Clay'), 'On');
  assert.equal(inferirMarca('Online Shirt'), null);
  assert.equal(inferirMarca('New Balance 574'), 'New Balance');
  assert.equal(inferirMarca('Polo azul'), null);
  assert.equal(marcaDeProducto({ nombre: 'Brooks Ghost 16', atributos: {} }), 'Brooks');
  assert.equal(marcaDeProducto({ nombre: 'Ghost 16', atributos: { Marca: 'Brooks' } }), 'Brooks');
});

test('al validar un producto la marca queda en atributos.marca, escrita o inferida', () => {
  const a = validarProducto({ nombre: 'Hoka Mach 6', precio: 480, atributos: { color: 'rosa' } });
  assert.equal(a.ok, true);
  assert.equal(a.producto.atributos.marca, 'Hoka');
  const b = validarProducto({ nombre: 'Mach 6', precio: 480, atributos: { MARCA: 'Hoka', color: 'rosa' } });
  assert.equal(b.producto.atributos.marca, 'Hoka');
  const c = validarProducto({ nombre: 'Polo azul', precio: 39, atributos: {} });
  assert.equal(c.producto.atributos.marca, undefined);
  assert.deepEqual(atributosSinMarca({ marca: 'Hoka', color: 'rosa' }), { color: 'rosa' });
  assert.equal(leerAtributos('Marca: Hoka; color: rosa').marca, 'Hoka');
});

test('el agente puede buscar por marca y el estado la usa', () => {
  const productos = [
    { id: 'a', nombre: 'Mach 6', descripcion_comercial: '', atributos: { marca: 'Hoka', color: 'rosa' }, activo: true },
    { id: 'b', nombre: 'Ghost 16', descripcion_comercial: '', atributos: { marca: 'Brooks' }, activo: true },
  ];
  assert.deepEqual(buscar(productos, 'tienes hoka').map((p) => p.id), ['a']);
  assert.equal(marcaDe([{ nombre: 'Mach 6', datos_registrados: { marca: 'Hoka' } }, { nombre: 'Clifton 10', datos_registrados: { marca: 'Hoka' } }]), 'Hoka');
});

test('panel: columna y campo Marca, sin repetirla entre los atributos', () => {
  const h = leer('index.html');
  assert.match(h, /<tr id="prodCabecera">/);
  const a = leer('app.js');
  assert.match(a, /clave: "marca", etiqueta: "Marca"/);
  assert.match(a, /celdaTabla\("Marca"/);
  assert.match(a, /k\.toLowerCase\(\) !== "marca"/);
  assert.match(a, /td\.colSpan = document\.querySelectorAll\("#prodCabecera th"\)\.length \|\| 8/);
  assert.match(a, /\{key: "marca", label: "Marca"\}, \{key: "precio", label: "Precio \/ Oferta"\}/);
  assert.match(leer('supabase/functions/asistente-catalogo/index.ts'), /MARCA: pon siempre la marca en el atributo «marca»/);
  assert.match(leer('supabase/sql/300-marcas-demo.sql'), /not \(coalesce\(p\.atributos, '\{\}'::jsonb\) \? 'marca'\)/);
});

test('editar la marca de una ficha, y editar los atributos no la borra', () => {
  const ficha = { nombre: 'Mach 6', precio: 480, atributos: { marca: 'Hoka', color: 'rosa' } };
  const cambiada = aplicarCampos(ficha, { marca: 'Hoka One One' });
  assert.equal(cambiada.propuesta.atributos.marca, 'Hoka One One');
  assert.equal(cambiada.propuesta.atributos.color, 'rosa');
  const sinMarca = aplicarCampos(ficha, { marca: '' });
  assert.equal(sinMarca.propuesta.atributos.marca, undefined);
  const attrs = aplicarCampos(ficha, { atributos: 'color: azul marino' });
  assert.equal(attrs.propuesta.atributos.marca, 'Hoka');
  assert.equal(attrs.propuesta.atributos.color, 'azul marino');
});

test('el color se pasa a español si llega en inglés y no toca lo que ya está en español', async () => {
  const { colorEnEspanol } = await import('../supabase/functions/_compartido/catalogo.js');
  assert.equal(colorEnEspanol('White/Grey/Blue'), 'blanco / gris / azul');
  assert.equal(colorEnEspanol('Light Blue'), 'azul claro');
  assert.equal(colorEnEspanol('azul marino con naranja'), 'azul marino con naranja');
  assert.equal(colorEnEspanol('RSLT'), 'RSLT');
  const a = validarProducto({ nombre: 'Brooks Ghost 16', precio: 380, atributos: { Color: 'White/Grey' } });
  assert.equal(a.producto.atributos.Color, 'blanco / gris');
  assert.equal(leerAtributos('color: Black').color, 'negro');
  assert.match(leer('supabase/functions/asistente-catalogo/index.ts'), /SIEMPRE en español/);
});

test('menú con contador en cuatro columnas y etiqueta de estado igual a la de Agenda', () => {
  const css = leer('estilos.css');
  assert.match(css, /\.modulo:has\(\.modulo-contador:not\(\[hidden\]\)\) \{ grid-template-columns: 40px minmax\(0, 1fr\) auto 14px; \}/);
  assert.match(css, /\.modulo-contador\[hidden\] \{ display: none; \}/);
  assert.match(css, /\.prod-estado \{[^}]*white-space: nowrap; padding: 2px 7px[^}]*border: 1px solid var\(--borde\)/);
  assert.match(css, /\.etiqueta \{\s*display: inline-block; font-size: 11px; font-weight: 600; padding: 2px 7px;/);
});

test('escala compacta: medidas globales, campos a 16 px y envío acortado en la tabla', () => {
  const css = leer('estilos.css');
  for (const [v, n] of [['titulo', '22px'], ['subtitulo', '16px'], ['texto', '14px'], ['texto-pequeno', '12px'], ['boton-alto', '36px'], ['pad-contenido', '20px']]) {
    assert.match(css, new RegExp(`--${v}: ${n};`));
  }
  assert.match(css, /\.res-cant \{[^}]*min-height: 40px[^}]*font-size: var\(--campo-texto\)/);
  assert.match(css, /\.prod-envio \{[^}]*text-overflow: ellipsis/);
  assert.match(css, /\.prod-atributos \{[^}]*flex-wrap: nowrap/);
  assert.match(leer('app.js'), /function envioEnCelda\(p\)/);
});

test('las casillas de la configuración alinean casilla y frase en una fila', () => {
  const css = leer('estilos.css');
  assert.match(css, /\.config label\.interruptor, \.config-bloque label\.interruptor \{ display: flex; align-items: center; gap: 10px;/);
  assert.match(css, /\.interruptor input \{ width: 18px; height: 18px; margin: 0;/);
});
