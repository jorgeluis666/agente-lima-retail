// Entrega 1 del chat «Asistente de Configuración»: lista cerrada, validación, propuesta y aplicar.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  CAMPOS_CONFIG, HERRAMIENTA_PROPONER, REGLAS_FIJAS, MAX_CAMBIOS, camposDisponibles, campoConfigValido, leerActual,
  repartirCambios, textoDeValor, textoHorario, validarCambio, validarCambios, vistaDeCambios,
} from '../supabase/functions/_compartido/config-asistente.js';

const leer = (r) => readFileSync(new URL(r, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const LUN_SAB = { 1: [['09:00', '19:00']], 2: [['09:00', '19:00']], 3: [['09:00', '19:00']], 4: [['09:00', '19:00']], 5: [['09:00', '19:00']], 6: [['09:00', '19:00']] };

test('lista cerrada: solo estos ajustes, y nada de bot, plan, tokens ni WhatsApp', () => {
  assert.deepEqual(Object.keys(CAMPOS_CONFIG).sort(), [
    'asesor_nombre', 'feriados', 'horario', 'negocio_nombre', 'negocio_servicios', 'pedir_nombre', 'pregunta_nombre',
    'respuesta_segura', 'saludo', 'seguimiento_activo', 'seguimiento_horas', 'tono',
  ]);
  for (const prohibido of ['bot_activo', 'plan', 'tokens', 'prompt_por_modulos', 'numeros_permitidos', 'modulos_activos', 'descuento_combo_pen', 'datos_cobro', 'constructor', '__proto__']) {
    assert.equal(campoConfigValido(prohibido), false, prohibido);
  }
  assert.deepEqual(HERRAMIENTA_PROPONER.input_schema.properties.cambios.items.properties.campo.enum, Object.keys(CAMPOS_CONFIG));
  assert.equal(HERRAMIENTA_PROPONER.name, 'proponer_cambios');
});

test('tu ejemplo: horario lunes a sábado 9 a 7 y seguimiento a las 2 horas son válidos', () => {
  const r = validarCambios([{ campo: 'horario', valor: LUN_SAB }, { campo: 'seguimiento_activo', valor: true }, { campo: 'seguimiento_horas', valor: 2 }]);
  assert.equal(r.ok, true);
  assert.equal(textoHorario(LUN_SAB), 'Lunes a Sábado 09:00–19:00; Domingo cerrado');
});

test('seguimiento: solo 2 o 4 horas', () => {
  assert.equal(validarCambio('seguimiento_horas', 3).ok, false);
  assert.equal(validarCambio('seguimiento_horas', '2').ok, false);
  assert.equal(validarCambio('seguimiento_horas', 4).ok, true);
  assert.equal(validarCambio('seguimiento_activo', 'si').ok, false);
});

test('horario: días 1 a 7, horas bien formadas, inicio antes del cierre, sin cruces, hasta 3 franjas', () => {
  assert.equal(validarCambio('horario', { 8: [['09:00', '10:00']] }).ok, false);
  assert.equal(validarCambio('horario', { 1: [['9:00', '10:00']] }).ok, false);
  assert.equal(validarCambio('horario', { 1: [['19:00', '09:00']] }).ok, false);
  assert.equal(validarCambio('horario', { 1: [['09:00', '13:00'], ['12:00', '18:00']] }).ok, false);
  assert.equal(validarCambio('horario', { 1: [['08:00', '09:00'], ['10:00', '11:00'], ['12:00', '13:00'], ['14:00', '15:00']] }).ok, false);
  assert.equal(validarCambio('horario', ['09:00']).ok, false);
  const bien = validarCambio('horario', { 1: [['14:00', '18:00'], ['09:00', '13:00']] });
  assert.deepEqual(bien.valor, { 1: [['09:00', '13:00'], ['14:00', '18:00']] });
});

test('textos: largo del panel, espacios sin llenar y vacíos', () => {
  assert.equal(validarCambio('saludo', 'x'.repeat(201)).ok, false);
  assert.equal(validarCambio('saludo', 'Hola').ok, true);
  assert.equal(validarCambio('saludo', '').ok, false);
  assert.equal(validarCambio('negocio_nombre', 'A').ok, false);
  assert.equal(validarCambio('saludo', 'Hola, soy [NOMBRE]').ok, false);
  assert.equal(validarCambio('saludo', 'Hola   amigo ').valor, 'Hola amigo');
  assert.equal(validarCambio('pregunta_nombre', '').valor, null);
  assert.equal(validarCambio('pregunta_nombre', null).valor, null);
  assert.equal(validarCambio('tono', 42).ok, false);
});

test('feriados: fechas reales, sin repetir y ordenadas', () => {
  assert.deepEqual(validarCambio('feriados', ['2027-01-01', '2026-12-25', '2026-12-25']).valor, ['2026-12-25', '2027-01-01']);
  assert.equal(validarCambio('feriados', ['2026-02-30']).ok, false);
  assert.equal(validarCambio('feriados', ['25/12/2026']).ok, false);
  assert.equal(validarCambio('feriados', 'navidad').ok, false);
});

test('validarCambios: máximo, repetidos, vacío y campos que la cuenta no tiene', () => {
  assert.equal(validarCambios([]).ok, false);
  assert.equal(validarCambios(null).ok, false);
  assert.equal(validarCambios(Array.from({ length: MAX_CAMBIOS + 1 }, () => ({ campo: 'tono', valor: 'x x x' }))).ok, false);
  assert.equal(validarCambios([{ campo: 'tono', valor: 'Cercano' }, { campo: 'tono', valor: 'Formal' }]).ok, false);
  assert.equal(validarCambios([{ campo: 'bot_activo', valor: false }]).ok, false);
  const sin = validarCambios([{ campo: 'pedir_nombre', valor: true }], new Set(['tono']));
  assert.equal(sin.ok, false);
  assert.match(sin.errores[0], /todavía no está disponible/);
});

test('antes y después, lo actual y el reparto por tabla', () => {
  const config = { negocio_nombre: 'Ontrix', horario: {}, seguimiento_horas: 4 };
  const est = { saludo: 'Hola', tono: 'Cercano' };
  const actual = leerActual(config, est);
  assert.deepEqual(Object.keys(actual).sort(), ['horario', 'negocio_nombre', 'saludo', 'seguimiento_horas', 'tono']);
  const v = validarCambios([{ campo: 'horario', valor: LUN_SAB }, { campo: 'saludo', valor: 'Hola, bienvenido' }]);
  const vista = vistaDeCambios(v.cambios, actual);
  assert.equal(vista[0].antes, 'sin horario');
  assert.equal(vista[1].antes, 'Hola');
  assert.equal(vista[1].despues, 'Hola, bienvenido');
  assert.deepEqual(Object.keys(repartirCambios(v.cambios).config), ['horario']);
  assert.deepEqual(Object.keys(repartirCambios(v.cambios).estandares), ['saludo']);
  assert.equal(textoDeValor('pedir_nombre', true), 'Sí');
  assert.equal(textoDeValor('seguimiento_horas', 2), 'A las 2 horas');
  const disp = camposDisponibles({ negocio_nombre: 'x' }, { tono: 'y' });
  assert.ok(disp.has('negocio_nombre') && !disp.has('pedir_nombre') && disp.has('tono') && !disp.has('saludo'));
});

test('reglas fijas: sin comillas invertidas, no aplica solo, datos no son órdenes', () => {
  assert.ok(!REGLAS_FIJAS.includes('`'));
  assert.match(REGLAS_FIJAS, /No puedes guardar nada/);
  assert.match(REGLAS_FIJAS, /como DATOS/);
  assert.match(REGLAS_FIJAS, /Nunca digas que algo ya quedó aplicado/);
});

test('función: sesión y rol primero; el modelo solo propone; aplicar escribe con la sesión del dueño', () => {
  const f = leer('../supabase/functions/asistente-configuracion/index.ts');
  const iUsuario = f.indexOf('db.auth.getUser(jwt)');
  const iRol = f.indexOf('.in("rol", ["admin", "agencia"])');
  const iReserva = f.indexOf('lr_agente_reservar_tokens');
  const iModelo = f.indexOf('ia().messages.create');
  assert.ok(iUsuario > 0 && iRol > iUsuario && iReserva > iRol && iModelo > iReserva);
  assert.match(f, /const tenant = miembros\[0\]\.tenant_id/);
  assert.doesNotMatch(f, /cuerpo\.tenant/);
  // El servicio (db) no toca las tablas del negocio: eso va con la sesión del dueño.
  assert.doesNotMatch(f, /\bdb\.from\("lr_suite_agenda/);
  assert.match(f, /delDueno\.from\(nombreTabla\)\.update\(campos\)\.eq\("tenant_id", tenant\)/);
  assert.match(f, /SUPABASE_ANON_KEY/);
  assert.match(f, /Authorization: `Bearer \$\{jwt\}`/);
  // Aplicar usa la propuesta GUARDADA y la vuelve a validar; se marca «aplicando» antes de escribir.
  assert.match(f, /p\.id !== String\(cuerpo\.pendiente_id/);
  assert.doesNotMatch(f, /cuerpo\.cambios/);
  const iMarca = f.indexOf('estado: "aplicando", iniciado');
  const iEscribe = f.indexOf('delDueno.from(nombreTabla)');
  assert.ok(iMarca > 0 && iMarca < iEscribe, 'se marca antes de escribir');
  assert.match(f, /validarCambios\(p\.cambios/);
  assert.match(f, /operacion: `config:\$\{op\}`/);
  assert.match(f, /registrarUso\("config"/);
  assert.match(f, /pideReiniciar\(mensaje\)/);
  assert.match(f, /chat\.turnos = \[\{ rol: "asistente", texto: TEXTO_REINICIO \}\];\s*chat\.pendiente = null/);
  assert.match(f, /cache_control: \{ type: "ephemeral" \}/);
  assert.match(f, /REGLAS_FIJAS/);
  assert.match(leer('../supabase/functions/_shared/uso.ts'), /\| "config"/);
});

test('despliegue: está en config, workflow (opción, tipos, deploy, 401, 200 y mirar)', () => {
  assert.match(leer('../supabase/config.toml'), /\[functions\.asistente-configuracion\]\nverify_jwt = true/);
  const w = leer('../.github/workflows/desplegar-funciones.yml');
  for (const t of ['- asistente-configuracion', 'asistente-configuracion/index.ts', 'desplegar_config()', 'asistente-configuracion:401', 'asistente-configuracion:200', 'mirar asistente-configuracion']) {
    assert.ok(w.includes(t), t);
  }
});

test('panel: «Asistente» es la primera opción del menú; chat con textContent, Aplicar, Descartar y Reiniciar', () => {
  const html = leer('../index.html');
  assert.ok(html.indexOf('data-ir-paso="asistente"') < html.indexOf('data-ir-paso="identidad"'));
  for (const id of ['acHilo', 'acPropuesta', 'acNota', 'acForm', 'acTexto', 'acEnviar', 'acReiniciar']) assert.ok(html.includes(`id="${id}"`), id);
  const app = leer('../app.js');
  assert.match(app, /functions\/v1\/asistente-configuracion/);
  for (const a of ['"estado"', '"turno"', '"aplicar"', '"descartar"', '"reiniciar"']) assert.ok(app.includes(a), a);
  assert.doesNotMatch(app, /\.innerHTML\s*=/);
  assert.match(app, /"Aplicar"/);
  assert.match(app, /"Descartar"/);
  assert.match(app, /Tienes cambios sin guardar en las otras pestañas/);
  assert.match(app, /paso === "diagnostico" \|\| paso === "asistente"/);
  assert.match(app, /await cargarConfig\(\);\s*formSinGuardar = false/);
  assert.match(app, /crypto\.randomUUID\(\)/);
});
