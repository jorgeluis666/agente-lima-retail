import { quedaronFuera } from '../supabase/functions/_compartido/comercio.js';
// Comercio por WhatsApp, entrega 3: el agente busca productos, manda fotos y anota intenciones.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {
  buscar, claveEvento, DICE_QUE_ENVIO_FOTO, enteroDe, normalizar, palabrasDe, paraElModelo, pieDeFoto,
  precioVigente, preciosDe, soles,
} from '../supabase/functions/_compartido/comercio.js';

const leer = (r) => readFileSync(new URL(r, import.meta.url), 'utf8');
const sinComentarios = (t) => t.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
const sql = sinComentarios(leer('../supabase/sql/200-comercio-whatsapp.sql'));
const asistente = leer('../supabase/functions/_shared/asistente.ts');
const comercio = leer('../supabase/functions/_shared/comercio.ts');
const webhook = leer('../supabase/functions/webhook-whatsapp/index.ts');
const datos = leer('../supabase/functions/_shared/datos.ts');

const catalogo = [
  {id: 'a1', nombre: 'Polo de algodón azul', descripcion_comercial: 'Cómodo', atributos: {tallas: 'M, L'}, precio_pen: 45, precio_oferta_pen: 39, activo: true, fotos: ['t/a.jpg']},
  {id: 'a2', nombre: 'Gorra negra', atributos: {}, precio_pen: 20, precio_oferta_pen: null, activo: true, fotos: []},
  {id: 'a3', nombre: 'Polo rojo', atributos: {tallas: 'S'}, precio_pen: 40, precio_oferta_pen: null, activo: false, fotos: ['t/r.jpg']},
];

test('la consulta se limpia: sin tildes, sin signos y sin palabras vacías', () => {
  assert.equal(normalizar('¿Tienes el POLO azul en M?'), 'tienes el polo azul en m');
  assert.deepEqual(palabrasDe('¿Tienes el polo azul en M?'), ['polo', 'azul']);
  assert.deepEqual(palabrasDe('hola buenas'), []);
});

test('«¿Tienes el polo azul en M?» encuentra el polo azul primero y no suelta el catálogo entero', () => {
  const r = buscar(catalogo, '¿Tienes el polo azul en M?', 5);
  assert.equal(r[0].id, 'a1');
  assert.ok(!r.some((p) => p.id === 'a2'), 'la gorra no coincide');
  assert.equal(buscar(catalogo, 'hola', 5).length, 0);
});

test('el límite de resultados se respeta y tiene tope de 10', () => {
  const muchos = Array.from({length: 30}, (_, i) => ({id: 'x' + i, nombre: 'Polo ' + i, atributos: {}, precio_pen: 10, activo: true}));
  assert.equal(buscar(muchos, 'polo', 3).length, 3);
  assert.equal(buscar(muchos, 'polo', 99).length, 10);
});

test('un producto agotado sale marcado y detrás; el modelo ve disponible=false', () => {
  const r = buscar(catalogo, 'polo', 5);
  assert.equal(r[0].activo, true);
  const rojo = paraElModelo(catalogo[2]);
  assert.equal(rojo.disponible, false);
});

test('el modelo ve el precio vigente con la oferta explicada, y nunca rutas ni ids ajenos', () => {
  const v = paraElModelo(catalogo[0]);
  assert.equal(v.precio_vigente, 'S/ 39.00');
  assert.equal(v.precio_antes, 'S/ 45.00');
  assert.equal(v.en_oferta, true);
  assert.deepEqual(v.datos_registrados, {tallas: 'M, L'});
  assert.equal(JSON.stringify(v).includes('t/a.jpg'), false);
  assert.equal(precioVigente(catalogo[1]), 20);
  assert.equal(pieDeFoto(catalogo[0]), 'Polo de algodón azul');
  assert.equal(pieDeFoto(catalogo[0], true), 'Polo de algodón azul · S/ 39.00');
});

test('los precios verdaderos del catálogo (regular y de oferta) los acepta el filtro', () => {
  const p = preciosDe(catalogo);
  for (const n of ['45', '39', '20', '40']) assert.ok(p.has(n), n);
  assert.equal(enteroDe('S/ 1,250.00'), '1250');
  assert.equal(soles(98), 'S/ 98.00');
});

test('un evento tiene la misma clave si se reentrega o se reescribe', () => {
  assert.equal(claveEvento('wamid.1', 'a1', 'consulta'), claveEvento('wamid.1', 'a1', 'consulta'));
  assert.notEqual(claveEvento('wamid.1', 'a1', 'consulta'), claveEvento('wamid.1', 'a1', 'intencion'));
  assert.notEqual(claveEvento('wamid.1', 'a1', 'consulta'), claveEvento('wamid.2', 'a1', 'consulta'));
});

test('no se dice «te envié la foto» si no salió ninguna', () => {
  assert.ok(DICE_QUE_ENVIO_FOTO.test('Te envié la foto del polo.'));
  assert.ok(DICE_QUE_ENVIO_FOTO.test('Aquí te dejo la foto'));
  assert.ok(DICE_QUE_ENVIO_FOTO.test('Ya te mande la foto.'));
  assert.ok(DICE_QUE_ENVIO_FOTO.test('Esa es la foto que te mandé, la imagen'));
  assert.ok(!DICE_QUE_ENVIO_FOTO.test('¿Quieres que te mande la foto o prefieres el link de pago?'));
  assert.ok(!DICE_QUE_ENVIO_FOTO.test('Si quieres que te envie las fotos, dime.'));
  assert.ok(!DICE_QUE_ENVIO_FOTO.test('El polo azul cuesta S/ 39.00 en oferta.'));
  assert.match(asistente, /Dice que envió una foto y en este turno no salió ninguna/);
});

test('el escenario de venta: dos polos a S/ 39 y una gorra a S/ 20 son 3 unidades y S/ 98', () => {
  const lineas = [{c: 2, p: precioVigente(catalogo[0])}, {c: 1, p: precioVigente(catalogo[1])}];
  assert.equal(lineas.reduce((s, l) => s + l.c * l.p, 0), 98);
  assert.equal(lineas.reduce((s, l) => s + l.c, 0), 3);
  // Cambiar el precio después no altera lo ya anotado: la línea guarda el precio unitario del momento.
  assert.match(sql, /nombre_snapshot, cantidad, precio_unitario_pen/);
});

test('SQL: intención = pedido PENDIENTE, nunca venta; cantidad fija, sin duplicar', () => {
  assert.doesNotMatch(sql, /estado\s*=\s*'confirmado'|'confirmado'\s*,/);
  assert.match(sql, /on conflict \(pedido_id, producto_id\) do update/);
  assert.match(sql, /set cantidad = excluded\.cantidad/);
  assert.match(sql, /create unique index if not exists lr_agente_pedidos_un_pendiente_ux[\s\S]*estado = 'pendiente'/);
});

test('SQL: precio y disponibilidad se releen y solo cuentan productos del negocio, activos y no archivados', () => {
  assert.match(sql, /p\.id = r\.pid and p\.tenant_id = p_tenant and p\.activo and p\.archivado_at is null/);
  assert.match(sql, /precio_oferta_pen < p\.precio_pen/);
});

test('SQL: solo el servidor la ejecuta y el límite de búsqueda va de 1 a 10', () => {
  assert.match(sql, /revoke all on function public\.lr_agente_registrar_intencion\(uuid, text, jsonb\) from public, anon, authenticated/);
  assert.doesNotMatch(sql, /grant execute[^;]*to authenticated/);
  assert.match(sql, /check \(catalogo_limite between 1 and 10\)/);
  assert.match(datos, /Math\.min\(10, Math\.max\(1, Number\(fila\.catalogo_limite \?\? 5\)\)\)/);
});

test('un negocio que agenda no tiene herramientas de catálogo, ni las ejecuta', () => {
  assert.match(asistente, /if \(!esComercio\(ctx\)\) return base;[\s\S]*\.\.\.deComercio, \.\.\.formato, \.\.\.base/);
  assert.match(asistente, /if \(!esComercio\(ctx\)\) return \{ ok: false, motivo: "no_disponible_en_este_negocio" \}/);
  for (const n of ['buscar_productos', 'enviar_foto', 'registrar_interes']) assert.ok(asistente.includes(`name: "${n}"`), n);
});

test('el negocio sale del número y todo se lee con su tenant_id', () => {
  assert.doesNotMatch(comercio, /entrada\.tenant|entrada\.negocio/);
  assert.match(comercio, /\.eq\("tenant_id", tenantId\)\.is\("archivado_at", null\)/);
  assert.match(comercio, /\.eq\("id", id\)\.eq\("tenant_id", ctx\.cliente\.tenantId\)\.is\("archivado_at", null\)/);
  assert.match(comercio, /ruta\.startsWith\(ctx\.cliente\.tenantId \+ "\/"\)/);
});

test('agotado o archivado no se ofrece ni se le manda foto', () => {
  assert.match(comercio, /if \(!p\.activo\) return \{ ok: false, motivo: "agotado"/);
  assert.match(comercio, /Solo ofrece los que tienen disponible=true/);
});

test('un fallo al mandar la foto sigue con el texto y no anota ninguna venta', () => {
  const foto = comercio.slice(comercio.indexOf('export async function enviarFotoProducto'), comercio.indexOf('// ── registrar_interes'));
  assert.match(foto, /catch \(e\)/);
  assert.match(foto, /motivo: "no_se_pudo_enviar"/);
  assert.match(foto, /NO digas que la enviaste/);
  assert.doesNotMatch(foto.slice(foto.indexOf('catch (e)')), /registrar_intencion|anotarEvento/);
});

test('la foto sale una sola vez por producto aunque el revisor mande reescribir', () => {
  assert.match(comercio, /const clave = `foto:\$\{id\}`/);
  assert.match(comercio, /if \(efectos\[clave\]\) return efectos\[clave\]/);
});

test('los eventos se deduplican por clave y no rompen la respuesta si fallan', () => {
  assert.match(comercio, /onConflict: "tenant_id,dedupe_key", ignoreDuplicates: true/);
  assert.match(comercio, /claveEvento\(ctx\.turno, productoId, tipo\)/);
  assert.match(comercio, /no se pudo anotar el evento/);
});

test('el agente no confirma ventas ni pagos: el prompt, la herramienta y el filtro lo dicen', () => {
  assert.match(asistente, /NUNCA confirmes una venta ni un pago/);
  assert.match(asistente, /Aunque el cliente diga «ya pagué»/);
  assert.match(asistente, /Da por confirmada una venta o un pago/);
  assert.match(comercio, /NO digas que la venta está confirmada/);
});

test('el filtro de comercio acepta los precios del catálogo y no exige reuniones', () => {
  assert.match(asistente, /for \(const n of ctx\.catalogoPrecios \?\? \[\]\) permitidos\.add\(n\)/);
  assert.match(asistente, /const cerrando = etapa\.cerrando && !esComercio\(ctx\)/);
  assert.match(asistente, /if \(esComercio\(ctx\)\) return await revisarComercio/);
});

test('el webhook trae los precios del catálogo solo para negocios que venden', () => {
  assert.match(webhook, /if \(ctx\.modo === "ecommerce"\) \{[^}]*?Promise\.all\(\[precargarComercio\(ctx\), historialP\]\)/);
});

test('«¿Cuánto cuesta?» es consulta; «Quiero dos» es intención', () => {
  assert.match(asistente, /«¿Cuánto cuesta\?» es consulta, nunca intención/);
  assert.match(asistente, /«quiero dos», «me lo llevo»/);
});

test('la búsqueda sabe qué quedó fuera del tope, sin mezclar otras marcas ni agotados', () => {
  const p = (id, nombre, extra = {}) => ({ id, nombre, activo: true, stock_cantidad: 1, atributos: {}, ...extra });
  const base = [p('1', 'Asics Uno'), p('2', 'Asics Dos'), p('3', 'Asics Tres'), p('4', 'Hoka Uno'), p('5', 'Asics Cuatro', { stock_cantidad: 0 })];
  assert.deepEqual(quedaronFuera(base, 'asics', {}, [base[0], base[1]]).map((x) => x.id), ['3']);
  assert.equal(quedaronFuera(base, 'asics', {}, []).length, 0);
  assert.equal(quedaronFuera(base, '', {}, [base[0]]).length, 3);
});
