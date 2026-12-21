// Entrega 1 del chat «Asistente de Configuración»: lista cerrada, validación, propuesta y aplicar.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  CAMPOS_CONFIG, HERRAMIENTA_PROPONER, REGLAS_FIJAS, MAX_CAMBIOS, camposDisponibles, campoConfigValido, leerActual,
  planDeAplicacion, textoDelDueno, aplicarLista, textoDeValor, textoHorario, validarCambio, validarCambios, vistaDeCambios,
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
  assert.deepEqual(HERRAMIENTA_PROPONER.input_schema.properties.cambios.items.properties.campo.enum,
    [...Object.keys(CAMPOS_CONFIG), 'siempre', 'nunca', 'derivar_si', 'cobro', 'reglas_momento']);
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
  assert.deepEqual(Object.keys(planDeAplicacion(v.cambios).config), ['horario']);
  assert.deepEqual(Object.keys(planDeAplicacion(v.cambios).estandares), ['saludo']);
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
  assert.match(f, /planDeAplicacion\(r\.cambios, ctx\)/);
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

// ── Publicación 2a: listas, cobro y reglas de momento ──────────────────────────────────────────────
const CTX = () => ({
  listas: { siempre: ['Saluda con el nombre'], nunca: ['No prometas fechas de reposición'], derivar_si: [] },
  cobro: { yape: '987654321' },
  cobroDisponible: true,
  reglas: { catalogo: { siempre: ['Ofrece primero lo que hay en stock'], nunca: [] }, cobro: { siempre: [], nunca: [] } },
  reglasDisponible: true,
  textoDueno: '',
});

test('tu ejemplo: «nunca digas gratis» agrega una línea sin tocar las que ya hay', () => {
  const ctx = CTX();
  const r = validarCambios([{ campo: 'nunca', agregar: ['No digas la palabra gratis'] }], null, ctx);
  assert.equal(r.ok, true);
  const plan = planDeAplicacion(r.cambios, ctx);
  assert.deepEqual(plan.estandares.nunca, ['No prometas fechas de reposición', 'No digas la palabra gratis']);
  assert.deepEqual(vistaDeCambios(r.cambios, {}, ctx)[0], {
    campo: 'nunca', etiqueta: 'Lo que nunca debe hacer', antes: '1 línea', despues: 'Agrega: «No digas la palabra gratis»',
  });
});

test('listas: no repite (sin mayúsculas ni tildes), quita solo lo que existe y respeta el tope', () => {
  const ctx = CTX();
  assert.deepEqual(aplicarLista(['Hola'], ['hola', 'Adiós'], []), ['Hola', 'Adiós']);
  assert.equal(validarCambios([{ campo: 'nunca', quitar: ['No existe esta línea'] }], null, ctx).ok, false);
  assert.equal(validarCambios([{ campo: 'nunca', quitar: ['no prometas FECHAS de reposicion'] }], null, ctx).ok, true);
  assert.equal(validarCambios([{ campo: 'nunca', agregar: ['x'] }], null, ctx).ok, false);
  assert.equal(validarCambios([{ campo: 'nunca', agregar: ['Línea nueva'], quitar: ['Línea nueva'] }], null, ctx).ok, false);
  assert.equal(validarCambios([{ campo: 'nunca' }], null, ctx).ok, false);
  assert.equal(validarCambios([{ campo: 'nunca', agregar: ['Agrego [NOMBRE] aquí'] }], null, ctx).ok, false);
  const llena = { ...ctx, listas: { ...ctx.listas, siempre: Array.from({ length: 20 }, (_, i) => 'Línea número ' + i) } };
  assert.equal(validarCambios([{ campo: 'siempre', agregar: ['Una más'] }], null, llena).ok, false);
  assert.equal(validarCambios([{ campo: 'siempre', agregar: ['Una más'] }], null, { ...ctx, listas: {} }).ok, false);
});

test('cobro: tu ejemplo — el Yape debe estar tal cual en lo que escribió el dueño', () => {
  const ctx = { ...CTX(), cobro: {}, textoDueno: 'Cobro solo por Yape adelantado. Mi Yape es 999 888 777' };
  const bien = validarCambios([{ campo: 'cobro', valores: { yape: '999888777', abono: 'Pago adelantado por Yape' } }], null, ctx);
  assert.equal(bien.ok, true);
  assert.deepEqual(planDeAplicacion(bien.cambios, ctx).config.datos_cobro, { yape: '999888777', abono: 'Pago adelantado por Yape' });
  const inventado = validarCambios([{ campo: 'cobro', valores: { yape: '999888770' } }], null, ctx);
  assert.equal(inventado.ok, false);
  assert.match(inventado.errores[0], /no coincide con lo que escribiste/);
  assert.equal(validarCambios([{ campo: 'cobro', valores: { link: 'https://pagos.ejemplo.pe/abc' } }], null, ctx).ok, false);
  const conLink = { ...ctx, textoDueno: 'mi link https://pagos.ejemplo.pe/abc' };
  assert.equal(validarCambios([{ campo: 'cobro', valores: { link: 'https://pagos.ejemplo.pe/abc' } }], null, conLink).ok, true);
  assert.equal(validarCambios([{ campo: 'cobro', valores: { link: 'http://x.pe/a' } }], null, conLink).ok, false);
});

test('cobro: lo que no cambia no se re-comprueba, vacío borra, y los demás datos se conservan', () => {
  const ctx = { ...CTX(), cobro: { yape: '987654321', plin: '911222333' }, textoDueno: '' };
  assert.equal(validarCambios([{ campo: 'cobro', valores: { yape: '987654321' } }], null, ctx).ok, true);
  const borra = validarCambios([{ campo: 'cobro', valores: { plin: '' } }], null, ctx);
  assert.deepEqual(planDeAplicacion(borra.cambios, ctx).config.datos_cobro, { yape: '987654321' });
  assert.equal(validarCambios([{ campo: 'cobro', valores: { inventado: 'x' } }], null, ctx).ok, false);
  assert.equal(validarCambios([{ campo: 'cobro', valores: {} }], null, ctx).ok, false);
  assert.equal(validarCambios([{ campo: 'cobro', valores: { otros: 'Envía la captura al chat' } }], null, { ...ctx, cobroDisponible: false }).ok, false);
  const vista = vistaDeCambios([{ campo: 'cobro', valores: { yape: '999888777' } }], {}, ctx);
  assert.equal(vista[0].sensible, true);
  assert.equal(textoDelDueno([{ rol: 'asistente', texto: '999' }, { rol: 'usuario', texto: 'hola' }]), 'hola');
});

test('reglas de momento: módulos y tipos válidos, tope de 10 entre siempre y nunca, y plan de borrar/insertar', () => {
  const ctx = CTX();
  const r = validarCambios([{ campo: 'reglas_momento', modulo: 'cobro', regla: 'siempre', agregar: ['Recuerda el plazo de pago'] }], null, ctx);
  assert.equal(r.ok, true);
  const plan = planDeAplicacion(r.cambios, ctx);
  assert.deepEqual(plan.reglas.insertar, [{ modulo: 'cobro', tipo: 'siempre', texto: 'Recuerda el plazo de pago', orden: 0 }]);
  const quita = validarCambios([{ campo: 'reglas_momento', modulo: 'catalogo', regla: 'siempre', quitar: ['ofrece primero lo que hay en stock'] }], null, ctx);
  assert.deepEqual(planDeAplicacion(quita.cambios, ctx).reglas.borrar, [{ modulo: 'catalogo', tipo: 'siempre', texto: 'Ofrece primero lo que hay en stock' }]);
  assert.equal(validarCambios([{ campo: 'reglas_momento', modulo: 'pedido', regla: 'siempre', agregar: ['Regla válida'] }], null, ctx).ok, false);
  assert.equal(validarCambios([{ campo: 'reglas_momento', modulo: 'cobro', regla: 'quizá', agregar: ['Regla válida'] }], null, ctx).ok, false);
  assert.equal(validarCambios([{ campo: 'reglas_momento', modulo: 'cobro', regla: 'siempre', agregar: ['Regla válida'] }], null, { ...ctx, reglasDisponible: false }).ok, false);
  const casiLleno = { ...ctx, reglas: { ...ctx.reglas, cobro: { siempre: Array.from({ length: 6 }, (_, i) => 'Regla siempre ' + i), nunca: Array.from({ length: 4 }, (_, i) => 'Regla nunca ' + i) } } };
  assert.equal(validarCambios([{ campo: 'reglas_momento', modulo: 'cobro', regla: 'siempre', agregar: ['Una más aquí'] }], null, casiLleno).ok, false);
  assert.equal(validarCambios([
    { campo: 'reglas_momento', modulo: 'cobro', regla: 'siempre', agregar: ['Regla aquí uno'] },
    { campo: 'reglas_momento', modulo: 'cobro', regla: 'siempre', agregar: ['Regla aquí dos'] },
  ], null, ctx).ok, false, 'el mismo grupo repetido se rechaza');
});

test('función 2a: contexto ampliado, plan único de aplicación y datos de pago contra el chat', () => {
  const f = leer('../supabase/functions/asistente-configuracion/index.ts');
  assert.match(f, /leerContexto\(delDueno, tenant, config, estandares\)/);
  assert.match(f, /ctx\.textoDueno = textoDelDueno\(chat\.turnos\)/);
  assert.equal((f.match(/ctx\.textoDueno = textoDelDueno\(chat\.turnos\)/g) || []).length, 2, 'al proponer y al aplicar');
  assert.match(f, /vistaDeCambios\(v\.cambios, actual, ctx\)/);
  assert.match(f, /delDueno\.from\("lr_agente_modulos_reglas"\)\.delete\(\)/);
  assert.match(f, /\.eq\("tenant_id", tenant\)\.eq\("modulo", g\.modulo\)/);
  assert.doesNotMatch(f, /\bdb\.from\("lr_agente_modulos_reglas"\)/, 'las reglas se escriben con la sesión del dueño');
  assert.match(REGLAS_FIJAS, /Datos de pago/);
  assert.match(REGLAS_FIJAS, /no reescribas toda la lista/);
  assert.match(leer('../app.js'), /c\.sensible\) fila\.appendChild\(nodo\("div", "ac-aviso", "Revisa bien este dato antes de aplicar\."\)/);
});
