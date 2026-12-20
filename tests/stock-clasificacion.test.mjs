// Etapa 2 del playbook de calzado: pares disponibles, y uso / pisada / tonalidad con valores fijos.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validarProducto, aplicarCampos, leerStock, valorFijo, resumenProducto } from '../supabase/functions/_compartido/catalogo.js';
import { paraElModelo, hayParaVender, filtrarClasificacion, listarPorClasificacion, buscarDetallado } from '../supabase/functions/_compartido/comercio.js';

const leer = (r) => readFileSync(new URL(r, import.meta.url), 'utf8');
const base = { nombre: 'Hoka Clifton 10', precio: 550, atributos: { Talla: '38' } };

test('stock: entero de 0 a 99999; vacío = no se controla; ausente = no se toca', () => {
  assert.deepEqual(leerStock(''), { ok: true, valor: null });
  assert.deepEqual(leerStock(null), { ok: true, valor: null });
  assert.deepEqual(leerStock('3'), { ok: true, valor: 3 });
  assert.deepEqual(leerStock(0), { ok: true, valor: 0 });
  for (const malo of [-1, 1.5, 'tres', 100000]) assert.equal(leerStock(malo).ok, false, String(malo));
  assert.ok(!('stock' in validarProducto(base).producto), 'sin stock en la ficha, la clave no viaja');
  assert.equal(validarProducto({ ...base, stock: 1 }).producto.stock, 1);
  assert.equal(validarProducto({ ...base, stock: null }).producto.stock, null);
  assert.equal(validarProducto({ ...base, stock: -2 }).ok, false);
});

test('uso, pisada y tonalidad se guardan con su valor fijo y su clave en minúscula', () => {
  const v = validarProducto({ ...base, atributos: { Talla: '38', Uso: 'Deportivo', PISADA: 'normal', tonalidad: 'Oscuras' } });
  assert.equal(v.producto.atributos.uso, 'deportiva');
  assert.equal(v.producto.atributos.pisada, 'neutra');
  assert.equal(v.producto.atributos.tonalidad, 'oscura');
  // Un valor que no es ninguno conocido no se guarda.
  const raro = validarProducto({ ...base, atributos: { uso: 'galáctico' } });
  assert.ok(!('uso' in raro.producto.atributos));
  assert.equal(valorFijo('uso', 'Running'), 'deportiva');
  assert.equal(valorFijo('pisada', 'rara'), null);
});

test('el lápiz cambia pares, uso, pisada y tonalidad, y valida cada uno', () => {
  let r = aplicarCampos({ ...base }, { stock: '1', uso: 'vestir', pisada: 'supinador', tonalidad: 'clara' });
  assert.equal(r.ok, true);
  assert.equal(r.propuesta.stock, 1);
  assert.deepEqual([r.propuesta.atributos.uso, r.propuesta.atributos.pisada, r.propuesta.atributos.tonalidad], ['vestir', 'supinador', 'clara']);
  r = aplicarCampos(r.propuesta, { uso: '' });
  assert.ok(!('uso' in r.propuesta.atributos), 'vacío quita el dato');
  assert.equal(aplicarCampos(base, { stock: 'muchos' }).ok, false);
  assert.equal(aplicarCampos(base, { pisada: 'rara' }).ok, false);
  assert.equal(aplicarCampos(r.propuesta, { stock: '' }).propuesta.stock, null);
});

test('el resumen avisa «Último par» y «Agotado» por stock', () => {
  assert.match(resumenProducto({ ...validarProducto({ ...base, stock: 1 }).producto }), /Último par/);
  assert.match(resumenProducto({ ...validarProducto({ ...base, stock: 0 }).producto }), /Agotado/);
  assert.doesNotMatch(resumenProducto({ ...validarProducto({ ...base, stock: 5 }).producto }), /Último par|Agotado/);
});

test('el agente: stock 0 es agotado; solo con 1 par sabe «último par»; nunca ve la cantidad', () => {
  const p = (extra) => ({ id: 'a', nombre: 'Autry Medalist', precio_pen: 550, activo: true, fotos: ['x'], atributos: { talla: '38' }, ...extra });
  assert.equal(hayParaVender(p({})), true, 'stock vacío = como siempre');
  assert.equal(hayParaVender(p({ stock_cantidad: 0 })), false);
  assert.equal(hayParaVender(p({ activo: false, stock_cantidad: 4 })), false);
  assert.equal(paraElModelo(p({ stock_cantidad: 0 })).disponible, false);
  assert.equal(paraElModelo(p({ stock_cantidad: 1 })).ultimo_par, true);
  for (const n of [null, 2, 7]) {
    const visto = paraElModelo(p({ stock_cantidad: n }));
    assert.ok(!('ultimo_par' in visto), `con ${n} no hay marca de último par`);
    assert.ok(!JSON.stringify(visto).includes(String(n ?? 'null-')) || n === null, 'la cantidad no viaja al modelo');
  }
  // Un «stock: 3» viejo guardado como atributo tampoco llega al modelo.
  const viejo = paraElModelo(p({ atributos: { talla: '38', stock: '3', Pares: '3' } }));
  assert.deepEqual(viejo.datos_registrados, { talla: '38' });
});

test('los agotados salen después de los disponibles aunque coincidan igual', () => {
  const lista = [
    { id: '1', nombre: 'Hoka A', activo: true, stock_cantidad: 0, atributos: {} },
    { id: '2', nombre: 'Hoka B', activo: true, stock_cantidad: 2, atributos: {} },
  ];
  assert.deepEqual(buscarDetallado(lista, 'hoka').productos.map((x) => x.id), ['2', '1']);
});

test('filtros: pisada, tonalidad y uso (mixta encaja con ambos); sin dato no se descarta', () => {
  const mk = (id, atributos, extra = {}) => ({ id, nombre: 'M' + id, activo: true, atributos, ...extra });
  const lista = [
    mk('1', { uso: 'deportiva', pisada: 'neutra', tonalidad: 'oscura' }),
    mk('2', { uso: 'deportiva', pisada: 'pronador', tonalidad: 'clara' }),
    mk('3', { uso: 'mixta', tonalidad: 'oscura' }),
    mk('4', { uso: 'vestir', tonalidad: 'oscura' }),
    mk('5', {}),
  ];
  const ids = (l) => l.map((x) => x.id);
  assert.deepEqual(ids(filtrarClasificacion(lista, { pisada: 'neutra' })), ['1', '3', '4', '5']);
  assert.deepEqual(ids(filtrarClasificacion(lista, { uso: 'deportiva' })), ['1', '2', '3', '5']);
  assert.deepEqual(ids(filtrarClasificacion(lista, { uso: 'vestir' })), ['3', '4', '5']);
  assert.deepEqual(ids(filtrarClasificacion(lista, { tonalidad: 'oscura' })), ['1', '3', '4', '5']);
  assert.deepEqual(ids(filtrarClasificacion(lista, {})), ['1', '2', '3', '4', '5']);
  // Sin palabras de producto: solo lo que hay para vender.
  const conAgotado = [...lista, mk('6', { tonalidad: 'oscura' }, { stock_cantidad: 0 })];
  assert.ok(!ids(listarPorClasificacion(conAgotado, { tonalidad: 'oscura' })).includes('6'));
});

test('SQL 340: columna con tope, guardar_producto conoce el stock y la verificación lo comprueba', () => {
  const sql = leer('../supabase/sql/340-stock.sql');
  assert.match(sql, /add column if not exists stock_cantidad integer/);
  assert.match(sql, /between 0 and 99999/);
  assert.match(sql, /v_hay_stock := p_datos \? 'stock'/);
  assert.match(sql, /stock_cantidad = case when v_hay_stock then v_stock else stock_cantidad end/);
  assert.match(sql, /revoke all on function public\.lr_agente_guardar_producto/);
  assert.match(sql, /grant execute on function public\.lr_agente_guardar_producto\(uuid, uuid, text, uuid, jsonb\) to service_role/);
  assert.doesNotMatch(sql, /@limaretail\.com|jorgeluis/i, 'ningún dato de la cuenta en un archivo público');
  const ver = leer('../supabase/sql/340-verificacion.sql');
  assert.equal((ver.match(/'OK'/g) || []).length, 4);
});

test('el catálogo del agente sigue leyéndose si el SQL 340 todavía no se corrió', () => {
  const ts = leer('../supabase/functions/_shared/comercio.ts');
  assert.match(ts, /\/stock_cantidad\/\.test\(error\.message\)/);
  assert.match(ts, /uso: entrada\.uso, pisada: entrada\.pisada, tonalidad: entrada\.tonalidad/);
  const app = leer('../app.js');
  assert.match(app, /\/stock_cantidad\/\.test\(error\.message/);
});

test('el revisor: «último par» solo con la marca y nunca cuántos quedan', () => {
  const ts = leer('../supabase/functions/_shared/asistente.ts');
  assert.match(ts, /ultimo par\/\.test\(dicho\)/);
  assert.match(ts, /p\.ultimo_par === true/);
  assert.match(ts, /Dice cuántos pares quedan/);
  assert.match(ts, /Nunca digas cuántos pares o unidades hay/);
  assert.doesNotMatch(ts, /No prometas unidades por talla ni stock/);
  assert.match(ts, /enum: \["neutra", "pronador", "supinador"\]/);
});

test('panel: campos de pares, uso, pisada y tonalidad con listas cerradas; «Último par» en la tabla', () => {
  const app = leer('../app.js');
  assert.match(app, /clave: "stock", etiqueta: "Pares disponibles"/);
  assert.match(app, /\["uso", "Uso", \[\["deportiva", "Deportiva"\]/);
  assert.match(app, /\["pisada", "Pisada"/);
  assert.match(app, /\["tonalidad", "Tonalidad"/);
  assert.match(app, /function estadoDeProducto\(p\)/);
  assert.match(app, /clase: "ultimo", texto: "Último par"/);
  assert.match(leer('../estilos.css'), /\.prod-estado\.ultimo/);
  assert.match(leer('../index.html'), /app\.js\?v=\d+/);
  assert.match(leer('../index.html'), /estilos\.css\?v=\d+/);
});
