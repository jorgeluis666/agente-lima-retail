import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const ts = readFileSync(new URL('../supabase/functions/_shared/asistente.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('negar un descuento no cuenta como ofrecerlo', () => {
  const fuente = ts.slice(ts.indexOf('const sinNegacionesDeOferta'), ts.indexOf('export function reglasDuras'));
  const sinNegaciones = new Function(fuente.replace('(t: string)', '(t)') + 'return sinNegacionesDeOferta;')();
  const ofrece = (t) => /descuento|dscto|rebaja|promocion/.test(sinNegaciones(t));
  for (const t of ['no tengo descuentos para ofrecerte', 'no hay ninguna promocion ahora', 'va sin descuento', 'por dos pares no te rebajamos', 'no puedo descontarte ni hacer rebajas']) assert.ok(!ofrece(t), t);
  for (const t of ['te hago un descuento', 'no te preocupes, te hago descuento', 'no solo tiene descuento', 'llevando dos hay rebaja']) assert.ok(ofrece(t), t);
});

test('el segundo borrador no vuelve a pasar por el revisor', () => {
  const f = ts.slice(ts.indexOf('export async function responder('));
  assert.equal([...f.matchAll(/await revisarMidiendo\(/g)].length, 1);
});

test('el revisor de la tienda ve las reglas del dueño', () => {
  const f = ts.slice(ts.indexOf('async function revisarComercio('), ts.indexOf('const ESQUEMA_REVISION'));
  assert.match(f, /reglasDelDuenoParaRevisor\(ctx\)/);
});

test('el descuento que escribió el dueño se puede decir; otro no', () => {
  const fuente = ts.slice(ts.indexOf('const quitarOfertaDelDueno'), ts.indexOf('const sinNegacionesDeOferta')).replace(/^\/\/.*$/gm, '');
  const quitar = new Function(fuente.replace('(borrador: string, delDueno: string)', '(borrador, delDueno)') + 'return quitarOfertaDelDueno;')();
  const regla = 'el unico descuento es de 20 soles en el total al llevar dos pares';
  const ofrece = (t) => /descuento|rebaja/.test(quitar(t, regla));
  for (const t of ['si llevas dos pares, el total tiene s/ 20 de descuento', 'llevando dos te damos 20 soles de descuento', 'hay un descuento de s/ 20 por dos pares']) assert.ok(!ofrece(t), t);
  for (const t of ['te doy s/ 50 de descuento', 'tiene 120 soles de descuento', 'hay un descuento de s/ 200', 'te hago un descuento']) assert.ok(ofrece(t), t);
  assert.ok(/descuento/.test(quitar('s/ 20 de descuento', 'no hacemos descuentos')));
});

test('nombrar la tarjeta como forma de pago no es pedir datos sensibles', () => {
  const linea = ts.split('\n').find((l) => l.startsWith('const PIDE_DATOS_SENSIBLES'));
  const pide = new Function(linea + 'return PIDE_DATOS_SENSIBLES;')();
  for (const t of ['puedes pagar con yape o tarjeta', 'el link acepta tarjeta de credito', 'te envio el link y pagas con tarjeta']) assert.ok(!pide.test(t), t);
  for (const t of ['pasame el numero de tu tarjeta', 'necesito los datos de la tarjeta', 'me envias la foto de tu tarjeta', 'mandame tu tarjeta', 'cual es tu contrasena', 'dime el cvv']) assert.ok(pide.test(t), t);
});

test('el revisor de la tienda conoce las formas de pago y no rechaza el nombre', () => {
  const f = ts.slice(ts.indexOf('async function revisarComercio('), ts.indexOf('const ESQUEMA_REVISION'));
  assert.match(f, /cobroParaRevisor\(ctx\)/);
  assert.match(f, /llama por su nombre, dalo por bueno/);
});

test("sin la talla del cliente, la búsqueda ofrece otra marca que sí la tiene", async () => {
  const { alternativasEnTalla } = await import("../supabase/functions/_compartido/fotostalla.js");
  const p = (nombre, talla, extra = {}) => ({ nombre, atributos: { talla }, activo: true, ...extra });
  const marcaA = p("Alfa Uno", "EU 45");
  const catalogo = [marcaA, p("Beta Dos", "EU 42"), p("Gama Tres", "EU 39")];
  const salida = alternativasEnTalla(catalogo, [marcaA], "42");
  assert.equal(salida.mismaMarca, false);
  assert.deepEqual(salida.productos.map((x) => x.nombre), ["Beta Dos"]);
  assert.equal(alternativasEnTalla(catalogo, [marcaA], "45"), null);
  assert.equal(alternativasEnTalla(catalogo, [marcaA], null), null);
  assert.equal(alternativasEnTalla(catalogo, [{ nombre: "Medias", atributos: {} }], "42"), null);
  assert.equal(alternativasEnTalla([...catalogo, p("Alfa Cuatro", "EU 42")], [marcaA], "42").mismaMarca, true);
  assert.deepEqual(alternativasEnTalla(catalogo, [marcaA], "36").productos, []);
});

test("la alternativa por talla no corta en cinco lo que sí hay", async () => {
  const { alternativasEnTalla } = await import("../supabase/functions/_compartido/fotostalla.js");
  const p = (nombre, talla) => ({ nombre, atributos: { talla }, activo: true });
  const catalogo = Array.from({ length: 8 }, (_, i) => p(`Marca${i} Modelo`, "EU 38"));
  assert.equal(alternativasEnTalla(catalogo, [p("Alfa Uno", "EU 45")], "38").productos.length, 8);
});

test("la respuesta sale antes que las tarjetas y no se repite si estas fallan", () => {
  const c = readFileSync(new URL("../supabase/functions/_shared/carrusel.ts", import.meta.url), "utf8");
  assert.ok(c.indexOf("await enviarTexto(cliente, waId, texto)") < c.indexOf("await enviarPayload(cliente, payload)"));
  assert.match(c, /return idTexto;\r?\n/);
  const w = readFileSync(new URL("../supabase/functions/webhook-whatsapp/index.ts", import.meta.url), "utf8");
  assert.match(w, /nombrados, vistosTurno as any, true\)/);
});

test("la búsqueda se adelanta solo cuando el mensaje nombra algo del catálogo", async () => {
  const { productosNombrados } = await import("../supabase/functions/_compartido/comercio.js");
  const catalogo = [{ nombre: "Alfa Uno negro con gris", atributos: { marca: "Alfa" } }];
  assert.equal(productosNombrados(catalogo, "¿tienen alfa en talla 38?"), "alfa");
  assert.equal(productosNombrados(catalogo, "precio del Alfa Uno"), "alfa uno");
  assert.equal(productosNombrados(catalogo, "como se paga?"), "");
  assert.equal(productosNombrados(catalogo, "las quiero en negro con envío"), "");
});

test("las tarjetas no muestran modelos de otra talla", async () => {
  const { soloDeSuTalla } = await import("../supabase/functions/_compartido/fotostalla.js");
  const vistos = [
    { producto_id: "a", datos_registrados: { talla: "EU 38" } },
    { producto_id: "b", datos_registrados: { talla: "EU 45" } },
    { producto_id: "c" },
  ];
  const modelos = [{ id: "a" }, { id: "b" }, { id: "c" }];
  assert.deepEqual(soloDeSuTalla(modelos, vistos, "38").map((m) => m.id), ["a", "c"]);
  assert.equal(soloDeSuTalla(modelos, vistos, null).length, 3);
});

test("la consulta se anota sola solo cuando se nombra un modelo", async () => {
  const { nombraModelo } = await import("../supabase/functions/_compartido/comercio.js");
  const catalogo = [{ nombre: "Alfa Uno negro", atributos: { marca: "Alfa" } }, { nombre: "Beta Rayo 10" }];
  assert.equal(nombraModelo(catalogo, "precio del alfa uno?"), true);
  assert.equal(nombraModelo(catalogo, "cuánto el rayo"), true);
  assert.equal(nombraModelo(catalogo, "¿tienen alfa?"), false);
  assert.equal(nombraModelo(catalogo, "cómo se paga"), false);
});

test("se recuerda el distrito que dijo el cliente", async () => {
  const { distritoDe, resumenDeEstado } = await import("../supabase/functions/_compartido/estadoconv.js");
  assert.equal(distritoDe(["hacen envios a Surco? cuanto cuesta", "y cuanto demora?"]), "Surco");
  assert.equal(distritoDe(["estoy en san juan de miraflores"]), "San Juan de Miraflores");
  assert.equal(distritoDe(["soy de Surco", "mejor envíalo a Lince"]), "Lince");
  assert.equal(distritoDe(["hacen envíos en Lima?", "son originales?"]), null);
  assert.match(resumenDeEstado({ distrito: "Surco" }), /"distrito_que_menciono":"Surco"/);
});

test("el revisor ve las respuestas aprobadas por el dueño", () => {
  const f = ts.slice(ts.indexOf('async function revisarComercio('), ts.indexOf('const ESQUEMA_REVISION'));
  assert.match(f, /criteriosParaRevisor\(ctx\)/);
});

test("pedir tenis busca los modelos de ese deporte", async () => {
  const { pideTenis, deTenis } = await import("../supabase/functions/_compartido/comercio.js");
  assert.equal(pideTenis("zapatillas para tenis"), true);
  assert.equal(pideTenis("zapatillas para correr"), false);
  const cat = [{ nombre: "Modelo A Clay", atributos: {} }, { nombre: "Modelo B", descripcion_comercial: "Para cancha dura", atributos: {} }, { nombre: "Modelo C", atributos: {} }];
  assert.deepEqual(deTenis(cat).map((p) => p.nombre), ["Modelo A Clay", "Modelo B"]);
});
