// Cupones de cortesía: el SQL, la función de canje, la gestión del Super Admin y la interfaz.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {normalizarCodigo, generarCodigo, CODIGO_VALIDO, MAX_INTENTOS_POR_HORA} from '../supabase/functions/_compartido/cupones.js';

const leer = (r) => readFileSync(new URL(r, import.meta.url), 'utf8');
const sql = leer('../supabase/sql/160-cupones.sql');
const canje = leer('../supabase/functions/canjear-cupon/index.ts');
const admin = leer('../supabase/functions/admin-acciones/index.ts');
const app = leer('../app.js');
const html = leer('../index.html');
const flujo = leer('../.github/workflows/desplegar-funciones.yml');

test('el código se normaliza a mayúsculas y sin espacios', () => {
  assert.equal(normalizarCodigo('  piloto-clinica '), 'PILOTO-CLINICA');
  assert.equal(normalizarCodigo(undefined), '');
  assert.equal(normalizarCodigo(null), '');
});

test('los códigos generados cumplen el formato y no llevan caracteres ambiguos', () => {
  for (let i = 0; i < 200; i++) {
    const c = generarCodigo();
    assert.match(c, /^LR-[A-Z2-9]{4}$/);
    assert.ok(CODIGO_VALIDO.test(c));
    assert.doesNotMatch(c.slice(3), /[01OIL]/);
  }
  assert.equal(generarCodigo(() => [0, 1, 2, 3]), 'LR-ABCD');
});

test('el formato válido rechaza lo que la base también rechaza', () => {
  assert.ok(CODIGO_VALIDO.test('PILOTO-CLINICA'));
  for (const malo of ['AB', '-ABC', 'ABC DEF', 'ABC;DROP', 'a'.repeat(41), 'abc', '']) {
    assert.ok(!CODIGO_VALIDO.test(malo), malo);
  }
});

test('el SQL cierra las tres tablas al navegador y las deja a service_role', () => {
  for (const t of ['lr_agente_cupones', 'lr_agente_cupones_canjes', 'lr_agente_cupones_intentos']) {
    assert.match(sql, new RegExp(`alter table public\\.${t}\\s+enable row level security`));
    assert.match(sql, new RegExp(`revoke all on table public\\.${t}\\s+from anon, authenticated`));
    assert.match(sql, new RegExp(`grant all privileges on table public\\.${t}\\s+to service_role`));
  }
  assert.match(sql, /unique \(cupon_id, tenant_id\)/);
  assert.match(sql, /check \(codigo = upper\(btrim\(codigo\)\)/);
});

test('el canje es atómico: candado del cupón y de la cuenta, y solo lo llama el servidor', () => {
  assert.match(sql, /from public\.lr_agente_cupones\s+where codigo = upper\(btrim\(p_codigo\)\)\s+for update/);
  assert.match(sql, /from public\.lr_agente_tenants where id = p_tenant for update/);
  assert.ok(sql.indexOf('lr_agente_cupones\n   where codigo') < sql.indexOf('lr_agente_tenants where id = p_tenant for update'));
  assert.match(sql, /activo = \(usos_actuales \+ 1\) < max_usos/);
  assert.match(sql, /revoke all on function public\.lr_agente_canjear_cupon\(text, uuid, text, jsonb\)\s+from public, anon, authenticated/);
  assert.match(sql, /grant execute on function public\.lr_agente_canjear_cupon\(text, uuid, text, jsonb\) to service_role/);
});

test('el canje no escribe mp_preapproval_id ni apila sobre un plan pagado', () => {
  const cuerpo = sql.slice(sql.indexOf('create or replace function'));
  assert.doesNotMatch(cuerpo, /mp_preapproval_id\s*=/);
  assert.match(cuerpo, /v_t\.plan <> 'prueba'/);
  assert.match(cuerpo, /tarifa_personalizada_pen = 0/);
});

test('los topes por defecto salen de planes.js y no están repetidos en el SQL', () => {
  assert.doesNotMatch(sql, /5000000|16000000|48000000/);
  assert.match(canje, /planPorClave\(clave\)/);
  assert.match(canje, /p_topes: topes/);
});

test('canjear-cupon: sesión obligatoria, cuenta y correo del JWT, freno y alta automática', () => {
  assert.match(canje, /getUser\(jwt\)/);
  assert.match(canje, /lr_agente_crear_mi_cuenta/);
  assert.match(canje, /MAX_INTENTOS_POR_HORA/);
  assert.match(canje, /429/);
  assert.doesNotMatch(canje, /cuerpo\.(tenant|correo|email|plan)/);
  assert.ok(MAX_INTENTOS_POR_HORA >= 3 && MAX_INTENTOS_POR_HORA <= 30);
  assert.match(leer('../supabase/config.toml'), /\[functions\.canjear-cupon\]\s+verify_jwt = true/);
});

test('el freno anota el intento antes de mirar el código', () => {
  assert.ok(canje.indexOf('lr_agente_cupones_intentos').valueOf() < canje.indexOf('lr_agente_canjear_cupon'));
  assert.ok(canje.indexOf('.insert({ user_id: user.id })') < canje.indexOf('rpc("lr_agente_canjear_cupon"'));
});

test('admin-acciones gestiona cupones antes de pedir una cuenta y con validación', () => {
  const i = admin.indexOf('"listar_cupones"');
  assert.ok(i > 0 && i < admin.indexOf('Falta la cuenta'));
  for (const a of ['listar_cupones', 'crear_cupon', 'desactivar_cupon']) assert.match(admin, new RegExp(`"${a}"`));
  assert.match(admin, /planPorClave\(payload\.plan\)/);
  assert.match(admin, /creado_por: adminCorreo/);
  assert.match(admin, /23505/);
});

test('la interfaz: bloque de código, Super Admin y sin innerHTML', () => {
  assert.match(html, /¿Tienes un código de invitación o cortesía\?/);
  assert.match(html, /Aplicar código/);
  assert.match(html, /Cupones de cortesía/);
  assert.match(app, /functions\/v1\/canjear-cupon/);
  assert.doesNotMatch(app, /\.innerHTML\s*(=|\+=)/);
  // tras canjear se vuelve a leer la cuenta, que es lo que habilita el paso 2
  assert.match(app, /respuesta\.ok\) \{[\s\S]*?await enrutar\(\)/);
});

test('el workflow despliega y comprueba canjear-cupon con JWT', () => {
  assert.match(flujo, /- canjear-cupon/);
  assert.match(flujo, /functions deploy canjear-cupon --remote="\$REF" --yes;/);
  assert.doesNotMatch(flujo, /deploy canjear-cupon[^\n]*no-verify-jwt/);
  assert.match(flujo, /canjear-cupon:401\) ;;/);
  assert.match(flujo, /deno check [^\n]*canjear-cupon\/index\.ts/);
});

test('app.js y estilos.css llevan la misma versión', () => {
  assert.equal(html.match(/app\.js\?v=(\d+)/)[1], html.match(/estilos\.css\?v=(\d+)/)[1]);
});

test('el medidor dice «Vence» si la cuenta no tiene una suscripción cobrando', () => {
  assert.match(html, /id="medidaCorteNombre">Se renueva</);
  assert.match(app, /select\("mp_preapproval_id"\)/);
  assert.match(app, /renueva = !!r\.data\.mp_preapproval_id && cuenta\.plan !== "prueba"/);
  assert.match(app, /renueva \? "Se renueva" : "Vence"/);
  // si no se puede averiguar, no se cambia el texto de quien sí renueva
  assert.match(app, /let renueva = true;/);
});
