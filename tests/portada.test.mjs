// La portada: entrar y crear cuenta.
//
// Lo que se vigila aquí es un fallo que no rompe nada y cuesta usuarios: al crear la cuenta se
// mostraba «te mandamos un correo» y la línea siguiente llamaba a `ponerModo("entrar")`, que
// terminaba con `avisar("")` y lo borraba. El formulario volvía solo a «Ingresar» sin decir nada.
// Visto desde fuera: «le doy a crear y me devuelve acá».
//
// No hay nada que se caiga, ningún error en consola y ningún tipo que falle. Por eso está escrito
// como prueba: es la única forma de que no vuelva.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const leer = (ruta) => readFileSync(new URL(ruta, import.meta.url), 'utf8');
const APP = leer('../app.js');
const CSS = leer('../estilos.css');
const INDEX = leer('../index.html');

test('al crear la cuenta, el aviso sobrevive al cambio de modo', () => {
  const alta = APP.slice(APP.indexOf('signUp('), APP.indexOf('signUp(') + 1200);

  assert.match(alta, /ponerModo\("entrar", false\)/,
    'el cambio a «Ingresar» no puede borrar el aviso que se acaba de poner');

  const cambio = alta.indexOf('ponerModo("entrar", false)');
  const aviso = alta.indexOf('avisar(');
  assert.ok(cambio >= 0 && aviso > cambio,
    'y el aviso se escribe después del cambio, no antes');
});

test('ponerModo solo limpia el aviso cuando se le pide', () => {
  // Hasta el cierre de la función, no hasta `$("enlaceModo")`: esa cadena aparece DENTRO de
  // ponerModo, así que cortar ahí dejaba fuera justo la línea que se quiere comprobar.
  const inicio = APP.indexOf('function ponerModo(');
  const fn = APP.slice(inicio, APP.indexOf('\n  }', inicio));
  assert.match(fn, /limpiarAviso = true/, 'limpiar sigue siendo lo normal');
  assert.match(fn, /if \(limpiarAviso\) avisar\(""\)/, 'pero es una decisión de quien llama');
});

test('el aviso de cuenta creada dice qué hacer y dónde', () => {
  const alta = APP.slice(APP.indexOf('signUp('), APP.indexOf('signUp(') + 1200);
  assert.match(alta, /correo \+/, 'el mensaje lleva el correo: la errata al escribirlo es el fallo más común');
  assert.match(alta, /"bueno"/, 'y se marca como buena noticia, no como error');
  assert.match(alta, /\$\("clave"\)\.value = ""/,
    'la contraseña se vacía: dejarla escrita hace que parezca que no pasó nada');
});

test('la buena noticia se ve, y el hueco vacío no deja una caja', () => {
  assert.match(CSS, /\.gate-aviso\.bueno:not\(:empty\) \{/,
    'el bloque solo se dibuja cuando hay algo que decir');
  const bloque = CSS.slice(CSS.indexOf('.gate-aviso.bueno:not(:empty)'));
  assert.match(bloque.slice(0, 300), /background: #f0fdf4/, 'con fondo, para que no pase inadvertida');
});

test('la portada y sus archivos van juntos', () => {
  // El ?v= es lo que evita que GitHub Pages sirva el app.js viejo de la caché. Si se toca app.js y
  // no sube, el cambio no llega y se pierde media hora midiendo código antiguo.
  const css = INDEX.match(/estilos\.css\?v=(\d+)/)[1];
  const js = INDEX.match(/app\.js\?v=(\d+)/)[1];
  assert.equal(css, js, 'los dos ?v= van al mismo número');
});
