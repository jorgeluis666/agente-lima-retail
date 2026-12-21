// Eliminar contactos de la bandeja, uno a uno y en masa.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  telefonosValidos, pideEscribir, textoDeConfirmacion, MAX_CONTACTOS, UMBRAL_CONFIRMAR_ESCRIBIENDO, PALABRA_CONFIRMAR,
} from '../supabase/functions/_compartido/contactos.js';

const leer = (r) => readFileSync(new URL(r, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const funcion = leer('../supabase/functions/gestionar-contactos/index.ts');
const app = leer('../app.js');
const html = leer('../index.html');
const workflow = leer('../.github/workflows/desplegar-funciones.yml');
const config = leer('../supabase/config.toml');

test('teléfonos: limpia repetidos y rechaza lo que no es un contacto', () => {
  assert.deepEqual(telefonosValidos(['51987759829', '51987759829', '51911111111']), ['51987759829', '51911111111']);
  assert.equal(telefonosValidos([]), null);
  assert.equal(telefonosValidos('51987759829'), null);
  assert.equal(telefonosValidos(['51 987']), null);
  assert.equal(telefonosValidos(["51'; drop table x;--"]), null);
  assert.equal(telefonosValidos([123]), null);
  assert.equal(telefonosValidos(Array.from({ length: MAX_CONTACTOS + 1 }, (_, i) => String(10000 + i))), null);
  assert.equal(telefonosValidos(Array.from({ length: MAX_CONTACTOS }, (_, i) => String(10000 + i))).length, MAX_CONTACTOS);
});

test('confirmación: con diez o más hay que escribir la palabra', () => {
  assert.equal(pideEscribir(9), false);
  assert.equal(pideEscribir(10), true);
  assert.match(textoDeConfirmacion(1, 'Ana'), /a Ana/);
  assert.match(textoDeConfirmacion(3), /3 contactos/);
  assert.match(textoDeConfirmacion(3), /No se puede deshacer/);
});

test('panel y servidor usan los mismos números', () => {
  assert.match(app, new RegExp(`const MAX_CONTACTOS = ${MAX_CONTACTOS};`));
  assert.match(app, new RegExp(`const UMBRAL_ESCRIBIR = ${UMBRAL_CONFIRMAR_ESCRIBIENDO};`));
  assert.match(app, new RegExp(`const PALABRA_CONFIRMAR = "${PALABRA_CONFIRMAR}";`));
});

test('función: sesión y rol primero, y cada borrado filtra por el negocio', () => {
  assert.ok(funcion.indexOf('auth.getUser(jwt)') < funcion.indexOf('.delete()'));
  assert.match(funcion, /in\("rol", \["admin", "agencia"\]\)/);
  assert.match(funcion, /const tenant = miembros\[0\]\.tenant_id/);
  const borrados = funcion.match(/\.delete\(\)[^;]*;/g) ?? [];
  assert.equal(borrados.length, 3, 'mensajes, solicitudes y conversaciones');
  for (const b of borrados) assert.match(b, /\.eq\("tenant_id", tenant\)/, b);
  assert.doesNotMatch(funcion, /c\.tenant|cuerpo\.tenant|c\.tenant_id/, 'el negocio nunca sale del cuerpo');
});

test('función: lo que debe conservar no se toca', () => {
  for (const tabla of ['lr_agente_leads_periodo', 'lr_agente_pedidos', 'lr_agente_eventos_venta', 'lr_agente_origen_anuncio']) {
    assert.doesNotMatch(funcion, new RegExp(`from\\("${tabla}"\\)`), tabla);
  }
  assert.match(funcion, /startsWith\(tenant \+ "\/"\)/, 'solo archivos de la carpeta de este negocio');
  assert.ok(funcion.indexOf('.from("lr_suite_agenda_mensajes").delete()') < funcion.indexOf('storage.from(BUCKET).remove'),
    'primero las filas, después los archivos');
});

test('función: la bitácora no lleva teléfonos ni nombres', () => {
  const anotaciones = funcion.match(/anotar\([^)]*\)/g) ?? [];
  assert.ok(anotaciones.length >= 1);
  for (const a of anotaciones) assert.doesNotMatch(a, /wa_id|nombre|\bids\b(?!\.length)/i, a);
});

test('despliegue: registrada con verificación de sesión en todos los sitios', () => {
  assert.match(config, /\[functions\.gestionar-contactos\]\nverify_jwt = true/);
  assert.match(workflow, /- gestionar-contactos\n/);
  assert.match(workflow, /gestionar-contactos\/index\.ts/);
  assert.match(workflow, /desplegar_contactos\(\)/);
  assert.match(workflow, /gestionar-contactos\)\s+desplegar_contactos/);
  assert.match(workflow, /gestionar-contactos:401\) ;;/);
  assert.match(workflow, /gestionar-contactos:200\) echo/);
  assert.match(workflow, /gestionar-contactos\)\s+mirar gestionar-contactos/);
});

test('panel: casilla por fila fuera del botón, barra de selección y aviso propio', () => {
  assert.match(html, /id="barraSeleccion"/);
  assert.match(html, /id="botonEliminar"/);
  assert.match(app, /nodo\("div", "conversacion-item/);
  assert.match(app, /caja\.type = "checkbox"/);
  // La casilla va en el item, nunca dentro del botón que abre la conversación.
  assert.match(app, /item\.append\(marca\);[\s\S]*item\.append\(fila\);/);
  // Aviso propio, no el del navegador, y la palabra solo se exige con muchos.
  assert.doesNotMatch(app.slice(app.indexOf('function confirmarEliminar'), app.indexOf('async function eliminarContactos')), /\bconfirm\(/);
  assert.match(app, /waIds\.length >= UMBRAL_ESCRIBIR/);
  assert.match(app, /accion: "eliminar", wa_ids: waIds/);
  // Quien solo mira no ve casillas ni botones.
  assert.match(app, /const puedeEliminar = \(\) => !!cuenta && \(cuenta\.rol === "admin" \|\| cuenta\.rol === "agencia"\)/);
  assert.match(app, /if \(puedeEliminar\(\)\) \{\s*const marca/);
});

test('panel: al borrar el abierto se cierra el hilo y se vuelve a leer la lista', () => {
  const i = app.indexOf('async function eliminarContactos');
  const cuerpo = app.slice(i, i + 3500);
  assert.match(cuerpo, /waIds\.includes\(elegida\)/);
  assert.match(cuerpo, /await cargarConversaciones\(\)/);
  assert.match(cuerpo, /Authorization: "Bearer "/);
});
