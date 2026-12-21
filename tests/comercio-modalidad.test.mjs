// Comercio por WhatsApp, entrega 1: la modalidad (servicios / ecommerce), su aislamiento y su pantalla.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const leer = (r) => readFileSync(new URL(r, import.meta.url), 'utf8');
const sqlCompleto = leer('../supabase/sql/180-ecommerce.sql');
// Sin comentarios: la reversión escrita como comentario no cuenta como código que se ejecuta.
const sql = sqlCompleto.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
const modo = leer('../supabase/functions/cambiar-modo/index.ts');
const asistente = leer('../supabase/functions/_shared/asistente.ts');
const datos = leer('../supabase/functions/_shared/datos.ts');
const webhook = leer('../supabase/functions/webhook-whatsapp/index.ts');
const seguimientos = leer('../supabase/functions/enviar-seguimientos/index.ts');
const config = leer('../supabase/config.toml');
const flujo = leer('../.github/workflows/desplegar-funciones.yml');
const app = leer('../app.js');
const html = leer('../index.html');
const css = leer('../estilos.css');

test('el SQL no pisa la migración 130 y deja todas las cuentas en servicios', () => {
  assert.match(sql, /add column if not exists modo_negocio text not null default 'servicios'/);
  assert.match(sql, /check \(modo_negocio in \('servicios', 'ecommerce'\)\)/);
  assert.doesNotMatch(sql, /drop table|delete from|truncate/i);
});

test('las tablas nuevas: RLS, solo lectura por pertenencia y nada de escritura desde el navegador', () => {
  for (const t of ['lr_agente_productos', 'lr_agente_eventos_venta', 'lr_agente_pedidos', 'lr_agente_pedido_lineas', 'lr_agente_pedidos_log']) {
    assert.ok(sql.includes(`'${t}'`), t);
  }
  assert.match(sql, /enable row level security/);
  assert.match(sql, /revoke all on public\.%I from anon, authenticated/);
  assert.match(sql, /grant select on public\.%I to authenticated/);
  assert.doesNotMatch(sql, /grant (insert|update|delete)[^;]*to authenticated/i);
  assert.match(sql, /tenant_id in \(select public\.lr_agente_mis_tenants\(\)\)/);
});

test('no se pueden cruzar negocios: llaves compuestas con el tenant', () => {
  assert.match(sql, /unique \(id, tenant_id\)/);
  assert.match(sql, /foreign key \(producto_id, tenant_id\) references public\.lr_agente_productos \(id, tenant_id\)/);
  assert.match(sql, /foreign key \(pedido_id, tenant_id\) references public\.lr_agente_pedidos \(id, tenant_id\)/);
});

test('el precio de oferta es positivo y menor que el regular', () => {
  assert.match(sql, /precio_oferta_pen > 0 and precio_oferta_pen < precio_pen/);
  assert.match(sql, /precio_pen numeric\(10,2\) not null check \(precio_pen > 0\)/);
});

test('las operaciones privilegiadas son solo del servidor y comprueban el rol', () => {
  for (const f of ['lr_agente_cambiar_modo', 'lr_agente_confirmar_pedido', 'lr_agente_anular_pedido', 'lr_agente_descontar_tokens_op']) {
    const rx = new RegExp(`revoke all on function public\\.${f}\\([^)]*\\) from public, anon, authenticated`);
    assert.match(sql, rx, f);
  }
  assert.match(sql, /rol in \('admin', 'agencia'\)/);
  assert.match(sql, /Sin permiso para confirmar ventas/);
});

test('el cobro por operación es idempotente: la misma clave no cobra dos veces', () => {
  assert.match(sql, /primary key \(tenant_id, operacion\)/);
  assert.match(sql, /on conflict do nothing/);
  assert.match(sql, /if not found then/);
  assert.match(sql, /lr_agente_descontar_tokens\(p_tenant, p_entrada, p_salida/);
});

test('Resultados de Venta: medianoche local y límite superior excluido', () => {
  assert.match(sql, /creado_at < v_hasta/);
  assert.match(sql, /confirmado_at < v_hasta/);
  assert.match(sql, /\(v_hoy - 6\)/);
  assert.match(sql, /America\/Lima/);
  assert.doesNotMatch(sql, /<= v_hasta/);
});

test('cambiar-modo: sesión obligatoria, la cuenta sale del JWT y no se cancela nada', () => {
  assert.match(config, /\[functions\.cambiar-modo\]\s*verify_jwt = true/);
  assert.match(modo, /auth\.getUser\(jwt\)/);
  assert.doesNotMatch(modo, /cuerpo\.tenant/);
  assert.match(modo, /\.in\("rol", \["admin", "agencia"\]\)/);
  assert.match(modo, /p_confirmar: confirmar/);
  assert.doesNotMatch(sql.slice(sql.indexOf('lr_agente_cambiar_modo'), sql.indexOf('create table if not exists public.lr_agente_productos')), /update public\.lr_suite_agenda_citas|delete from/);
});

test('el workflow despliega cambiar-modo y exige 401 sin sesión', () => {
  assert.match(flujo, /- cambiar-modo/);
  assert.match(flujo, /cambiar-modo:401\) ;;/);
  assert.match(flujo, /cambiar-modo:200\) echo/);
  assert.match(flujo, /cambiar-modo\/index\.ts/);
});

test('el agente de comercio no recibe ni ejecuta herramientas de agenda', () => {
  assert.match(asistente, /HERRAMIENTAS_DE_AGENDA = \["ver_huecos", "reservar_cita"\]/);
  assert.match(asistente, /!\(esComercio\(ctx\) && HERRAMIENTAS_DE_AGENDA\.includes\(h\.name\)\)/);
  // La segunda llave: aunque el modelo la pidiera, no se ejecuta.
  const guarda = asistente.slice(asistente.indexOf('async function correrHerramienta'));
  assert.match(guarda.slice(0, 400), /esComercio\(ctx\) && HERRAMIENTAS_DE_AGENDA\.includes\(nombre\)/);
  assert.match(asistente, /no_disponible_en_este_negocio/);
});

test('el prompt de comercio no ofrece citas ni inventa datos', () => {
  const p = asistente.slice(asistente.indexOf('function promptComercio'), asistente.indexOf('function promptServicios'));
  assert.match(p, /no agendas citas/);
  assert.match(p, /No inventes composición, garantía/);
  assert.match(p, /NUNCA confirmes una venta ni un pago/);
});

test('la modalidad se lee en cada mensaje y nunca de un contexto anterior', () => {
  assert.match(datos, /export async function leerModo/);
  assert.match(datos, /return "servicios"/);
  assert.match(webhook, /leerConfig\(cliente\),[\s\S]*?leerModo\(cliente\)\),\s*\]\)/, 'se lee a la vez que la configuración, con la caché corta');
  assert.match(webhook, /modo: modoLeido,/);
});

test('el seguimiento automático se omite en negocios de comercio', () => {
  assert.match(seguimientos, /leerModo\(cliente\)\) === "ecommerce"\) return "omitido"/);
});

test('el panel esconde los módulos de la otra modalidad y bloquea la ruta escrita a mano', () => {
  assert.match(html, /href="#agenda" data-vista="agenda" data-solo="servicios"/);
  for (const v of ['productos', 'resultados', 'anuncios']) {
    assert.match(html, new RegExp(`data-vista="${v}" data-solo="ecommerce" hidden`));
  }
  assert.match(app, /MODULO_SOLO\[cual\] !== modoActual\(\)\) cual = "agente"/);
  assert.match(app, /cambiar-modo/);
  // Sin columna (SQL sin aplicar) la cuenta es de servicios.
  assert.match(app, /modo: t\.modo_negocio === "ecommerce" \? "ecommerce" : "servicios"/);
});

test('cambiar de modalidad: primero se explica, luego se confirma, y solo quien administra', () => {
  assert.match(app, /pedirCambioDeModo\(modo, false\)/);
  assert.match(app, /pedirCambioDeModo\(modoPendiente, true\)/);
  assert.match(app, /NO se cancelan ni se borran/);
  assert.match(app, /cuenta\.rol === "admin" \|\| cuenta\.rol === "agencia"/);
  assert.match(html, /Solo quien administra la cuenta puede cambiar esto/);
  assert.match(html, /¿Qué quieres hacer con tu WhatsApp\?/);
  assert.match(html, /Agendar citas/);
  assert.match(html, /Vender productos/);
});

test('accesibilidad de la pantalla: objetivos grandes, estado en texto y una columna en celular', () => {
  assert.match(css, /\.modo-opcion \{[^}]*min-height: 88px/s);
  assert.match(css, /\.modo-opcion\.elegido::after \{ content: "✓ " attr\(data-estado\)/);
  assert.match(css, /@media \(max-width: 720px\) \{\s*\.modo-opciones \{ grid-template-columns: 1fr; \}/);
});

test('la interfaz no usa innerHTML y las versiones coinciden', () => {
  assert.doesNotMatch(app, /\.innerHTML\s*(=|\+=)/);
  const a = html.match(/app\.js\?v=(\d+)/)[1];
  const b = html.match(/estilos\.css\?v=(\d+)/)[1];
  assert.equal(a, b);
});
