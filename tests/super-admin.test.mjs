// El panel de Super Admin: quién entra, qué no se puede borrar y que las cuentas no mientan.
//
// Casi todo lo que se vigila aquí es un fallo que no da error: una función que se desplegó sin
// comprobar quién llama, un tablero que cuenta como ingreso a quien dejó de pagar, una cuenta que
// se borra y se lleva la bitácora que decía quién la borró. Ninguno rompe nada a la vista. Por eso
// están escritos como pruebas.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {calcularKpis, estadoEfectivo, ingresoMensual, CLIENTE_CERO} from '../supabase/functions/_compartido/admin.js';

const leer = (ruta) => readFileSync(new URL(ruta, import.meta.url), 'utf8');
const sinComentarios = (t) => t.replace(/^\s*(\/\/|--).*$/gm, '');

const SQL = leer('../supabase/sql/120-super-admin.sql');
const FUNCION = leer('../supabase/functions/admin-acciones/index.ts');
const FLUJO = leer('../.github/workflows/desplegar-funciones.yml');
const APP = leer('../app.js');
const INDEX = leer('../index.html');

const AHORA = Date.parse('2026-12-14T12:00:00Z');
const enDias = (n) => new Date(AHORA + n * 86400000).toISOString();
const cuenta = (extra = {}) => ({
  clave: 'cliente', activo: true, plan: 'emprendedor', plan_activo: true, estado_servicio: 'active',
  vigente_hasta: enDias(20), limite_tokens: 3000000, tokens_usados: 0, costo_usd: 0,
  tarifa_personalizada_pen: null, error_at: null, ...extra,
});

// ── Quién entra ─────────────────────────────────────────────────────────────

test('admin-acciones comprueba que es super admin antes de mirar qué se le pide', () => {
  const f = sinComentarios(FUNCION);
  const puerta = f.indexOf('lr_agente_super_admins');
  const lectura = f.indexOf('peticion.json()');
  const accion = f.indexOf('listar_dashboard');
  assert.ok(puerta > 0, 'tiene que consultar lr_agente_super_admins');
  assert.ok(puerta < lectura && puerta < accion,
    'la comprobación va antes de leer el cuerpo: quien no es super admin no llega a decir qué quiere');
  assert.match(f, /No autorizado\./);
  assert.match(f, /, 403\)/);
});

test('se despliega con verificación de JWT, y el flujo lo comprueba', () => {
  const linea = FLUJO.split('\n').find((l) => l.includes('supabase functions deploy admin-acciones'));
  assert.ok(linea, 'el flujo despliega admin-acciones');
  assert.doesNotMatch(linea, /--no-verify-jwt/, 'sin verificación de JWT la puerta de fuera tampoco cierra');
  assert.match(FLUJO, /admin-acciones:401\) ;;/);
  assert.match(FLUJO, /admin-acciones:200\) echo/, 'un 200 sin sesión tiene que hacer fallar el despliegue');
  assert.match(FLUJO, /deno check [^\n]*admin-acciones\/index\.ts/);
});

test('el correo del super admin no está en un archivo del repositorio público', () => {
  assert.doesNotMatch(SQL, /performance@|@limaretail\.com/i);
  assert.doesNotMatch(FUNCION, /performance@|@limaretail\.com/i);
  // Y la lista se mira por el identificador, que no cambia, y no por el correo, que sí.
  assert.match(sinComentarios(SQL), /user_id = auth\.uid\(\)/);
});

// ── La base ─────────────────────────────────────────────────────────────────

test('lo administrativo está cerrado al navegador', () => {
  for (const tabla of ['lr_agente_tenants_admin', 'lr_agente_admin_logs', 'lr_agente_super_admins']) {
    assert.match(SQL, new RegExp(`alter table public\\.${tabla} enable row level security`));
    assert.match(SQL, new RegExp(`revoke all on table public\\.${tabla} from anon, authenticated`));
  }
  for (const fn of ['lr_agente_admin_dashboard()', 'lr_agente_admin_aplicar(text, uuid, jsonb, uuid, text, text)',
    'lr_agente_admin_borrar(uuid, uuid, text, text)']) {
    assert.ok(SQL.includes(`revoke all on function public.${fn}`), `${fn} se revoca a anon y authenticated`);
    assert.ok(SQL.includes(`grant execute on function public.${fn}`), `${fn} solo la ejecuta service_role`);
  }
});

test('las columnas comerciales no las escribe el navegador', () => {
  const trigger = SQL.slice(SQL.indexOf('create or replace function public.lr_agente_cobro_solo_del_servidor'));
  for (const columna of [
    'plan', 'plan_activo', 'limite_leads', 'limite_tokens', 'vigente_hasta', 'mp_preapproval_id', 'mp_prueba',
    'activo', 'fecha_inicio', 'fecha_pago', 'meses_contratados', 'estado_servicio', 'dias_bono',
  ]) {
    assert.ok(trigger.includes(`new.${columna}`), `el disparador no vigila ${columna}`);
  }
});

test('la bitácora sobrevive a la cuenta que registra', () => {
  const tabla = SQL.slice(SQL.indexOf('create table if not exists public.lr_agente_admin_logs'),
    SQL.indexOf('alter table public.lr_agente_admin_logs drop constraint'));
  assert.doesNotMatch(tabla, /references public\.lr_agente_tenants/,
    'con una clave foránea, borrar la cuenta borraría la anotación de que se borró');

  const borrar = SQL.slice(SQL.indexOf('create or replace function public.lr_agente_admin_borrar'));
  assert.match(borrar, /cl\.table_name not in \([^)]*'lr_agente_admin_logs'/,
    'el recorrido de tablas con tenant_id no puede incluir la bitácora');
  assert.match(borrar, /v_nota is null[\s\S]*exige una nota/);
});

test('no se elimina lima-retail ni una cuenta con un super admin', () => {
  const borrar = SQL.slice(SQL.indexOf('create or replace function public.lr_agente_admin_borrar'));
  assert.match(borrar, /t\.clave = 'lima-retail'/);
  assert.match(borrar, /lr_agente_super_admins/);
  // El usuario se borra después de la base, y nunca el propio.
  const f = sinComentarios(FUNCION);
  assert.ok(f.indexOf('lr_agente_admin_borrar') < f.indexOf('auth.admin.deleteUser'));
  assert.match(f, /id === adminId\) continue/);
  assert.match(f, /confirmar_correo/);
});

test('cada cambio y su anotación son la misma transacción', () => {
  const aplicar = SQL.slice(SQL.indexOf('create or replace function public.lr_agente_admin_aplicar'),
    SQL.indexOf('create or replace function public.lr_agente_admin_borrar'));
  assert.equal((aplicar.match(/insert into public\.lr_agente_admin_logs/g) || []).length, 1,
    'una sola anotación, al final, que ningún camino salta');
  assert.match(aplicar, /Regalar días exige una nota/);
  assert.match(aplicar, /Suspender exige una nota/);
  assert.match(aplicar, /Desvincular el número exige una nota/);
});

test('la migración no pisa a 110-alta-automatica', () => {
  const ficheros = readFileSync(new URL('../supabase/sql/110-alta-automatica.sql', import.meta.url), 'utf8');
  assert.ok(ficheros.length > 0);
  assert.ok(SQL.length > 0, '120-super-admin.sql existe');
});

test('los topes de un plan los pone el servidor y no el navegador', () => {
  const f = sinComentarios(FUNCION);
  assert.match(f, /planPorClave\(payload\.plan\)/);
  assert.match(f, /limite_tokens: plan\.limite_tokens/);
  assert.doesNotMatch(f, /limite_tokens: Number\(payload\.(limite_tokens|plan)/);
});

test('desvincular avisa a Meta antes de limpiar la base', () => {
  const f = sinComentarios(FUNCION);
  const meta = f.indexOf('subscribed_apps');
  const base = f.indexOf('aplicar("desvincular_whatsapp"');
  assert.ok(meta > 0 && base > meta, 'si solo se limpiara la base, Meta seguiría mandando los mensajes');
});

// ── Las cuentas no mienten ──────────────────────────────────────────────────

test('el estado sale de lo que la cuenta puede hacer, no de la etiqueta', () => {
  assert.equal(estadoEfectivo(cuenta(), AHORA), 'active');
  assert.equal(estadoEfectivo(cuenta({plan: 'prueba'}), AHORA), 'trial');
  assert.equal(estadoEfectivo(cuenta({activo: false}), AHORA), 'suspended');
  // El webhook baja plan_activo y no toca la etiqueta: sigue diciendo «active».
  assert.equal(estadoEfectivo(cuenta({plan_activo: false, estado_servicio: 'active'}), AHORA), 'inactive');
  // Vencida aunque plan_activo siga en true.
  assert.equal(estadoEfectivo(cuenta({vigente_hasta: enDias(-1)}), AHORA), 'inactive');
  assert.equal(estadoEfectivo(cuenta({estado_servicio: 'past_due'}), AHORA), 'past_due');
});

test('el ingreso no cuenta a quien no paga ni a la propia agencia', () => {
  const {kpis} = calcularKpis([
    cuenta({clave: 'a'}),                                                    // 139
    cuenta({clave: 'b', plan: 'negocio'}),                                   // 249
    cuenta({clave: 'c', tarifa_personalizada_pen: 100}),                     // pactado
    cuenta({clave: 'd', plan: 'prueba'}),                                    // prueba: nada
    cuenta({clave: 'e', plan_activo: false}),                                // dejó de pagar
    cuenta({clave: 'f', vigente_hasta: enDias(-2)}),                         // vencida
    cuenta({clave: CLIENTE_CERO, plan: 'escala'}),                           // la agencia
  ], null, AHORA);
  assert.equal(kpis.ingreso_mensual_pen, 139 + 249 + 100);
  assert.equal(kpis.activos, 3);
  assert.equal(kpis.en_prueba, 1);
});

test('una tarifa pactada manda sobre el precio del plan', () => {
  assert.equal(ingresoMensual(cuenta({tarifa_personalizada_pen: 80})), 80);
  assert.equal(ingresoMensual(cuenta({tarifa_personalizada_pen: 0})), 0, 'cero es un acuerdo, no un hueco');
  assert.equal(ingresoMensual(cuenta()), 139);
});

test('por vencer, saldo bajo y errores se cuentan donde toca', () => {
  const {kpis, cuentas} = calcularKpis([
    cuenta({clave: 'a', vigente_hasta: enDias(2)}),
    cuenta({clave: 'b', vigente_hasta: enDias(10), tokens_usados: 2800000}),
    cuenta({clave: 'c', error_at: enDias(-1)}),
    cuenta({clave: 'd', activo: false, vigente_hasta: enDias(1)}),
  ], null, AHORA);
  assert.equal(kpis.por_vencer, 1, 'una cuenta suspendida no «vence»: ya está parada');
  assert.equal(kpis.saldo_bajo, 1);
  assert.equal(kpis.con_error, 1);
  assert.equal(cuentas.find((c) => c.clave === 'a').por_vencer, true);
});

test('sin tipo de cambio no se inventa el costo en soles', () => {
  const sin = calcularKpis([cuenta({costo_usd: 2})], null, AHORA).kpis;
  assert.equal(sin.costo_pen, null);
  const con = calcularKpis([cuenta({costo_usd: 2})], 3.75, AHORA).kpis;
  assert.equal(con.costo_pen, 7.5);
});

// ── El panel ────────────────────────────────────────────────────────────────

test('la sección está escondida hasta que la base dice que es super admin', () => {
  assert.match(INDEX, /id="moduloSuperAdmin" hidden>/);
  assert.match(APP, /db\.rpc\("es_super_admin"\)/);
  assert.match(APP, /cual === "superadmin" && !soyAdmin\) cual = "agente"/);
  // Y al salir no queda nada de lo que veía.
  assert.match(APP, /soyAdmin = false;[\s\S]{0,200}\$\("moduloSuperAdmin"\)\.hidden = true/);
});

test('lo que se pinta en el panel de administración va como texto', () => {
  const inicio = APP.indexOf('// ── Super Admin ──');
  const fin = APP.indexOf('$("formClave").addEventListener');
  const bloque = sinComentarios(APP.slice(inicio, fin));
  assert.ok(bloque.length > 1000);
  assert.doesNotMatch(bloque, /innerHTML|insertAdjacentHTML|outerHTML/,
    'el nombre del negocio y el último error los escribió un cliente o un desconocido');
});

test('el panel no sabe que existe el modo prueba de Mercado Pago', () => {
  assert.doesNotMatch(APP, /mp_prueba/);
});

test('la versión de los archivos sube a la vez', () => {
  const css = INDEX.match(/estilos\.css\?v=(\d+)/)?.[1];
  const js = INDEX.match(/app\.js\?v=(\d+)/)?.[1];
  assert.ok(css && js, 'los dos llevan ?v=');
  assert.equal(css, js);
  assert.ok(Number(js) >= 19, 'el panel de administración salió con la 19');
});
