// Comercio por WhatsApp, entrega 4: pedidos confirmados y Resultados de Venta.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {
  aCentimos, esClaveValida, esMetodoValido, haceCuanto, subtotalDe, totalConDescuento, unidadesDe, validarItems,
} from '../supabase/functions/_compartido/pedidos.js';

const leer = (r) => readFileSync(new URL('../' + r, import.meta.url), 'utf8');
const sinComentarios = (t) => t.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
const sql = sinComentarios(leer('supabase/sql/210-pedidos.sql'));
const verificacion = leer('supabase/sql/210-verificacion.sql');
const fn = leer('supabase/functions/gestionar-pedidos/index.ts');
const html = leer('index.html');
const app = leer('app.js');
const css = leer('estilos.css');
const flujo = leer('.github/workflows/desplegar-funciones.yml');
const config = leer('supabase/config.toml');

const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

test('prueba 6: 2 polos a S/ 39 y una gorra a S/ 20 son S/ 98 y 3 unidades', () => {
  const lineas = [{cantidad: 2, precio_unitario_pen: 39}, {cantidad: 1, precio_unitario_pen: 20}];
  assert.equal(subtotalDe(lineas), 98);
  assert.equal(unidadesDe(lineas), 3);
  const t = totalConDescuento(lineas, 0);
  assert.equal(t.total, 98);
});

test('el descuento resta, no puede ser negativo ni mayor que la venta', () => {
  const lineas = [{cantidad: 2, precio_unitario_pen: 39}, {cantidad: 1, precio_unitario_pen: 20}];
  assert.equal(totalConDescuento(lineas, 8).total, 90);
  assert.equal(totalConDescuento(lineas, '').total, 98);
  assert.ok(totalConDescuento(lineas, -1).error);
  assert.ok(totalConDescuento(lineas, 99).error);
  assert.ok(totalConDescuento(lineas, 'abc').error);
  assert.ok(totalConDescuento([], 0).error);
});

test('los céntimos no se arrastran: 0.1 + 0.2 es 0.30', () => {
  assert.equal(aCentimos(0.1 + 0.2), 0.3);
  assert.equal(subtotalDe([{cantidad: 3, precio_unitario_pen: 0.1}]), 0.3);
});

test('los productos que llegan se validan: ids, cantidades y repetidos', () => {
  assert.ok(validarItems([{producto_id: uuid(1), cantidad: 2}]).ok);
  assert.ok(validarItems([]).error);
  assert.ok(validarItems([{producto_id: 'x', cantidad: 1}]).error);
  assert.ok(validarItems([{producto_id: uuid(1), cantidad: 0}]).error);
  assert.ok(validarItems([{producto_id: uuid(1), cantidad: 100}]).error);
  assert.ok(validarItems([{producto_id: uuid(1), cantidad: 1.5}]).error);
  assert.ok(validarItems([{producto_id: uuid(1), cantidad: 1}, {producto_id: uuid(1), cantidad: 2}]).error);
  assert.ok(validarItems([{producto_id: uuid(1), cantidad: 0}], {permitirCero: true}).ok);
  assert.ok(validarItems(Array.from({length: 21}, (_, i) => ({producto_id: uuid(i + 1), cantidad: 1}))).error);
});

test('método de pago y clave de operación', () => {
  for (const m of ['yape', 'plin', 'transferencia', 'efectivo', 'otro']) assert.ok(esMetodoValido(m), m);
  assert.ok(!esMetodoValido('bitcoin'));
  assert.ok(!esMetodoValido(''));
  assert.ok(esClaveValida('0a1b2c3d-4e5f-6789-abcd-ef0123456789'));
  assert.ok(!esClaveValida('corta'));
  assert.ok(!esClaveValida('con espacios y ñ ......'));
});

test('«hace 3 días» dice cuánto lleva esperando un pedido', () => {
  const ahora = Date.parse('2026-12-15T12:00:00Z');
  assert.equal(haceCuanto('2026-12-15T11:59:50Z', ahora), 'hace un momento');
  assert.equal(haceCuanto('2026-12-15T11:30:00Z', ahora), 'hace 30 min');
  assert.equal(haceCuanto('2026-12-15T07:00:00Z', ahora), 'hace 5 h');
  assert.equal(haceCuanto('2026-12-12T12:00:00Z', ahora), 'hace 3 días');
});

test('SQL: el total lo calcula la base, bajo bloqueo, desde las líneas guardadas', () => {
  assert.match(sql, /create or replace function public\.lr_agente_confirmar_pedido_calc/);
  assert.match(sql, /sum\(cantidad \* precio_unitario_pen\)/);
  assert.match(sql, /where id = p_pedido and tenant_id = p_tenant for update/);
  assert.match(sql, /v_desc < 0 or v_desc > v_sub/);
  assert.match(sql, /v_total := round\(v_sub - v_desc, 2\)/);
});

test('SQL: confirmar dos veces con la misma clave no cuenta dos veces', () => {
  assert.match(sql, /v_estado = 'confirmado' and v_clave = p_clave/);
  assert.match(sql, /'repetido', true/);
});

test('SQL: solo admin y agencia, método válido y pedido con productos', () => {
  assert.equal((sql.match(/rol in \('admin', 'agencia'\)/g) || []).length, 3);
  assert.match(sql, /p_metodo not in \('yape', 'plin', 'transferencia', 'efectivo', 'otro'\)/);
  assert.match(sql, /El pedido no tiene productos/);
});

test('SQL: un pedido confirmado o anulado no se edita; líneas solo del catálogo del negocio', () => {
  assert.match(sql, /if v_estado <> 'pendiente' then raise exception 'Solo se edita un pedido pendiente'/);
  assert.match(sql, /p\.id = r\.pid and p\.tenant_id = p_tenant and p\.activo and p\.archivado_at is null/);
});

test('SQL: la venta manual es idempotente por clave', () => {
  assert.match(sql, /create unique index if not exists lr_agente_pedidos_creacion_ux/);
  assert.match(sql, /on conflict \(tenant_id, clave_creacion\) where clave_creacion is not null do nothing/);
});

test('SQL: nada queda abierto al navegador y la función vieja que aceptaba el total se cierra', () => {
  for (const f of ['crear_pedido_manual', 'pedido_editar', 'confirmar_pedido_calc']) {
    assert.match(sql, new RegExp(`revoke all on function public\\.lr_agente_${f}\\([^)]*\\) from public, anon, authenticated`), f);
  }
  assert.doesNotMatch(sql, /grant execute[^;]*to authenticated/);
  assert.match(sql, /revoke execute on function public\.lr_agente_confirmar_pedido\(uuid, uuid, uuid, numeric, text, text\) from service_role/);
});

test('la verificación de la prueba 6 se deshace sola y comprueba 98, 3 unidades, precio y anulación', () => {
  assert.match(verificacion, /<> 98 or .*<> 3/);
  assert.match(verificacion, /update public\.lr_agente_productos set precio_pen = 60/);
  assert.match(verificacion, /antes <> 113/);
  assert.match(verificacion, /despues <> 15/);
  assert.match(verificacion, /raise exception 'VERIFICACIÓN CORRECTA/);
});

test('la función: sesión obligatoria, cuenta y rol salen del JWT y no del cuerpo', () => {
  assert.match(fn, /db\.auth\.getUser\(jwt\)/);
  assert.match(fn, /\.in\("rol", \["admin", "agencia"\]\)/);
  assert.doesNotMatch(fn, /c\.tenant|cuerpo\.tenant|c\.usuario|c\.user_id/);
  assert.match(fn, /modo_negocio !== "ecommerce"/);
});

test('la función no recibe ni manda un importe de venta: solo el descuento', () => {
  assert.doesNotMatch(fn, /c\.total|p_total/);
  assert.match(fn, /lr_agente_confirmar_pedido_calc/);
  assert.doesNotMatch(fn, /rpc\("lr_agente_confirmar_pedido"/);
});

test('la función: claves para no duplicar y errores de la base dichos en claro', () => {
  assert.match(fn, /esClaveValida\(c\.clave\)/);
  assert.match(fn, /err\?\.code === "P0001"/);
  assert.match(fn, /Escribe el motivo de la anulación/);
});

test('despliegue: JWT obligatorio, tipos comprobados y respuesta sin sesión rechazada', () => {
  assert.match(config, /\[functions\.gestionar-pedidos\]\s*\nverify_jwt = true/);
  assert.match(flujo, /deno check [^\n]*gestionar-pedidos\/index\.ts/);
  assert.match(flujo, /gestionar-pedidos:401\) ;;/);
  assert.match(flujo, /gestionar-pedidos:200\) echo/);
  assert.match(flujo, /desplegar_catalogo; desplegar_pedidos; desplegar_negocio; (desplegar_vistaprevia; )?desplegar_anuncios; desplegar_vincular(; desplegar_pedidosmp; desplegar_conectarmp)?(; desplegar_contactos)? ;;/);
});

test('pantalla: las cuatro tarjetas, los tres periodos y el ranking', () => {
  for (const t of ['Productos consultados', 'Clientes listos para comprar', 'Pedidos confirmados', 'Ventas estimadas']) {
    assert.ok(html.includes(t), t);
  }
  for (const p of ['Hoy', 'Últimos 7 días', 'Este mes']) assert.ok(html.includes(p), p);
  assert.match(html, /id="resRanking"/);
  assert.match(app, /lr_agente_resultados_venta/);
  assert.match(app, /resultados: \{vista: "vistaResultados", titulo: "Resultados de Venta", cargar: \(\) => cargarVentas\(\)\}/);
});

test('pantalla: el estado de cada cosa va con texto y los botones son grandes', () => {
  assert.match(html, /Marcar venta/);
  assert.match(html, /Revisar y confirmar|Confirmar venta/);
  // El tamaño ya no lo decide este módulo. Lo que se vigila aquí es que no se lo vuelva a
  // poner: las medidas del panel viven en :root y se reparten en el bloque del final.
  assert.doesNotMatch(css, /\.res \{ font-size/);
  assert.doesNotMatch(css, /\.res \.boton \{/);
});

test('pantalla: confirmar pide cómo pagó, el descuento no pasa de la venta y no se manda el total', () => {
  assert.match(app, /Elige cómo pagó el cliente/);
  assert.match(app, /El descuento no puede ser mayor que la venta/);
  const confirmar = app.slice(app.indexOf('accion: "confirmar"'), app.indexOf('accion: "confirmar"') + 200);
  assert.doesNotMatch(confirmar, /total:/);
});

test('pantalla: un doble clic no duplica y la clave se conserva hasta que sale bien', () => {
  assert.match(app, /if \(resOcupado\) return/);
  assert.match(app, /claveConfirmar: crypto\.randomUUID\(\)/);
  assert.match(app, /claveCrear: crypto\.randomUUID\(\)/);
});

test('pantalla: anular pide motivo y quien no administra no ve los botones', () => {
  assert.match(app, /Escribe el motivo de la anulación/);
  assert.match(app, /Solo quien administra el negocio puede confirmar o anular/);
  assert.match(app, /const esDueno = \(\) => !!cuenta && \(cuenta\.rol === "admin" \|\| cuenta\.rol === "agencia"\)/);
});

test('pantalla: contador de pedidos pendientes en el menú y caché subida a 39', () => {
  assert.match(html, /id="resContador"/);
  assert.match(app, /contarPendientes/);
  // El número sube en cada despliegue que toque app.js o estilos.css; lo que no puede pasar es
  // que suba en uno y no en el otro, ni que se quede atrás.
  const vCss = Number(html.match(/estilos\.css\?v=(\d+)/)[1]);
  const vApp = Number(html.match(/app\.js\?v=(\d+)/)[1]);
  assert.equal(vCss, vApp);
  assert.ok(vCss >= 58, "el ?v= se quedó en " + vCss);
});

test('el bloque de pedidos no escribe HTML a mano', () => {
  const ini = app.indexOf('// ── Resultados de Venta y pedidos');
  const fin = app.indexOf('// ── Super Admin');
  const bloque = app.slice(ini, fin);
  assert.doesNotMatch(bloque, /\.innerHTML\s*[+]?=/);
});
