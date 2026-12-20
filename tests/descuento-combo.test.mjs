// Etapa 3b del playbook: descuento por llevar varios modelos (monto fijo sobre el total).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { comboActivo, descuentoCombo, textoOferta } from '../supabase/functions/_compartido/combo.js';

const leer = (r) => readFileSync(new URL(r, import.meta.url), 'utf8');

test('comboActivo: monto > 0 y sin cobro por link de Mercado Pago', () => {
  assert.equal(comboActivo({ descuento_combo_pen: 20 }, false), true);
  assert.equal(comboActivo({ descuento_combo_pen: 20 }, undefined), true);
  assert.equal(comboActivo({ descuento_combo_pen: 0 }, false), false);
  assert.equal(comboActivo({}, false), false);
  assert.equal(comboActivo(undefined, false), false);
  assert.equal(comboActivo({ descuento_combo_pen: 20 }, true), false, 'con link de Mercado Pago no se ofrece (3c)');
});

test('descuentoCombo: fijo sobre el total, desde el mínimo, nunca más que el subtotal', () => {
  assert.equal(descuentoCombo(1, 550, 20, 2), 0, 'un solo modelo: sin descuento');
  assert.equal(descuentoCombo(2, 1100, 20, 2), 20);
  assert.equal(descuentoCombo(3, 1650, 20, 2), 20, 'con 3 modelos sigue siendo el mismo monto fijo');
  assert.equal(descuentoCombo(2, 1100, 20, 3), 0, 'mínimo de 3: con 2 no aplica');
  assert.equal(descuentoCombo(3, 1650, 20, 3), 20);
  assert.equal(descuentoCombo(2, 15, 20, 2), 15, 'nunca deja el total en negativo');
  assert.equal(descuentoCombo(2, 1100, 0, 2), 0, 'monto 0 = apagado');
  assert.equal(descuentoCombo(2, 1100, 19.999, 2), 20);
});

test('textoOferta dice el monto y el mínimo', () => {
  assert.equal(textoOferta({ descuento_combo_pen: 20, descuento_combo_min: 2 }),
    'S/ 20.00 de descuento en el total al llevar 2 o más modelos distintos');
  assert.match(textoOferta({ descuento_combo_pen: 15.5, descuento_combo_min: 3 }), /S\/ 15\.50.*3 o más/);
});

test('SQL 360: columnas con topes, cálculo en la base, stock 0 fuera y sin descuento con link de Mercado Pago', () => {
  const sql = leer('../supabase/sql/360-descuento-combo.sql');
  assert.match(sql, /add column if not exists descuento_combo_pen numeric\(10,2\) not null default 0/);
  assert.match(sql, /add column if not exists descuento_combo_min integer not null default 2/);
  assert.match(sql, /descuento_combo_min between 2 and 10/);
  assert.match(sql, /least\(v_monto, greatest\(p_sub, 0\)\)/, 'nunca más que el subtotal');
  // Con cuenta de Mercado Pago activa, el descuento no se aplica ni se guarda en el pedido.
  assert.equal((sql.match(/from public\.lr_agente_mp_cuentas where tenant_id = p_tenant and activo/g) || []).length >= 3, true);
  assert.match(sql, /coalesce\(p\.stock_cantidad, 1\) > 0/);
  assert.equal((sql.match(/coalesce\(p\.stock_cantidad, 1\) > 0/g) || []).length, 2, 'en el cálculo y en la intención');
  assert.match(sql, /update public\.lr_agente_pedidos set descuento_pen = v_desc/);
  assert.match(sql, /estado = 'pendiente'/);
  for (const f of ['lr_agente_descuento_combo(uuid, integer, numeric)', 'lr_agente_calcular_total(uuid, jsonb)', 'lr_agente_registrar_intencion(uuid, text, jsonb)']) {
    assert.ok(sql.includes(`revoke all on function public.${f} from public, anon, authenticated`), f);
    assert.ok(sql.includes(`grant execute on function public.${f} to service_role`), f);
  }
  assert.doesNotMatch(sql, /@limaretail\.com|jorgeluis/i);
  const ver = leer('../supabase/sql/360-verificacion.sql');
  for (const c of ['columna_monto', 'columna_minimo', 'topes', 'calcula_total', 'intencion_con_descuento', 'cerradas_al_publico']) {
    assert.match(ver, new RegExp('as ' + c));
  }
});

test('el agente: calcular_total solo con la oferta activa; el revisor acepta el descuento solo si lo calculó el sistema', () => {
  const t = leer('../supabase/functions/_shared/asistente.ts');
  assert.match(t, /h\.name !== "calcular_total" \|\| comboActivo\(ctx\.config, ctx\.cobroMP\)/);
  assert.match(t, /if \(!comboActivo\(ctx\.config, ctx\.cobroMP\)\) return \{ ok: false, motivo: "no_disponible_en_este_negocio" \}/, 'segunda llave al ejecutar');
  assert.match(t, /const comboValido = comboActivo\(ctx\.config, ctx\.cobroMP\) && \(ctx\.comboTurno\?\.descuento \?\? 0\) > 0/);
  assert.match(t, /prometeAlgo && !descuentoMax && !comboValido/);
  assert.match(t, /Habla de descuento sin haber calculado el total con calcular_total/);
  assert.match(t, /textoOferta\(ctx\.config\)/, 'el revisor de lenguaje conoce la oferta vigente');
  assert.match(t, /comboTurno\?: \{ subtotal: number; descuento: number; total: number \}/);
});

test('calcular_total y registrar_interes: las cifras vienen de la base y entran a los precios válidos', () => {
  const c = leer('../supabase/functions/_shared/comercio.ts');
  assert.match(c, /rpc\("lr_agente_calcular_total", \{ p_tenant: ctx\.cliente\.tenantId, p_items: items \}\)/);
  assert.match(c, /if \(descuento > 0\) ctx\.comboTurno = \{ subtotal, descuento, total \}/);
  assert.match(c, /ctx\.preciosTurno\.add\(enteroDe\(descuento\.toFixed\(2\)\)\)/);
  assert.match(c, /total_estimado_con_descuento/);
  assert.match(c, /Si decide llevar solo uno, se mantiene el precio normal/);
  assert.doesNotMatch(c.slice(c.indexOf('export async function calcularTotal'), c.indexOf('// ── buscar_productos')), /\* 0\.|\* \(1 -/, 'el código no hace porcentajes: el monto sale de la base');
});

test('panel: tarjeta de la oferta con validación, aviso con link de Mercado Pago y columna opcional', () => {
  const app = leer('../app.js');
  assert.match(app, /Object\.hasOwn\(configFila, "descuento_combo_pen"\)/);
  assert.match(app, /campos\.descuento_combo_pen = Math\.round\(monto \* 100\) \/ 100/);
  assert.match(app, /Escribe cuántos soles se descuentan por llevar varios modelos/);
  assert.match(app, /cobroPorLink = activo/);
  const html = leer('../index.html');
  for (const id of ['bloqueCombo', 'cfgComboActivo', 'cfgComboMonto', 'cfgComboMin', 'cfgComboAviso']) assert.match(html, new RegExp(`id="${id}"`));
  assert.match(html, /el agente no ofrece\s+esta oferta/);
});
