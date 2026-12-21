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
    [...Object.keys(CAMPOS_CONFIG), 'siempre', 'nunca', 'derivar_si', 'cobro', 'reglas_momento', 'tema', 'criterio']);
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
  // El chat nunca toma cambios del navegador. La única excepción es «aplicar_criterios» (bloque de voz), que además
  // exige que TODO sea de criterios y lo vuelve a validar contra lo que hay ahora.
  const sinCriterios = f.split('// aplicar_criterios:')[0];
  assert.doesNotMatch(sinCriterios, /cuerpo\.cambios/);
  assert.equal((f.match(/cuerpo\.cambios/g) || []).length, 2, 'solo en aplicar_criterios: soloCriterios y validar');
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

test('panel: el Asistente vive dentro de «Instrucciones», la primera opción del menú; chat con textContent, Aplicar, Descartar y Reiniciar', () => {
  const html = leer('../index.html');
  assert.ok(html.indexOf('data-ir-paso="instrucciones"') < html.indexOf('data-ir-paso="identidad"'));
  assert.ok(!html.includes('data-ir-paso="asistente"') && !html.includes('data-ir-paso="criterio"') && !html.includes('data-ir-paso="momentos"'), 'ya no son pasos sueltos');
  assert.ok(html.indexOf('id="bloqueAsistenteConfig"') < html.indexOf('id="formConfig"'), 'el chat va encima del formulario');
  for (const id of ['acHilo', 'acPropuesta', 'acNota', 'acForm', 'acTexto', 'acEnviar', 'acReiniciar']) assert.ok(html.includes(`id="${id}"`), id);
  const app = leer('../app.js');
  assert.match(app, /functions\/v1\/asistente-configuracion/);
  for (const a of ['"estado"', '"turno"', '"aplicar"', '"descartar"', '"reiniciar"']) assert.ok(app.includes(a), a);
  assert.doesNotMatch(app, /\.innerHTML\s*=/);
  assert.match(app, /"Aplicar cambios"/);
  assert.match(app, /"Descartar"/);
  assert.match(app, /Tienes cambios sin guardar en las otras pestañas/);
  assert.match(app, /BLOQUES_DEL_PASO = \{instrucciones: \["asistente", "instrucciones", "momentos", "criterio"\]\}/);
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
  assert.match(leer('../app.js'), /c\.sensible\) caja\.appendChild\(nodo\("div", "ac-aviso", "Revisa bien este dato antes de aplicar\."\)/);
});

// ── Publicación 2b: temas propios y criterios ──────────────────────────────────────────────────────
const CTX2 = () => ({
  ...CTX(),
  temasDisponible: true,
  criteriosDisponible: true,
  temas: [{ id: 1, nombre: 'Garantía y cambios', palabras: ['garantia', 'cambio'], siempre: ['Explica que son 30 días'], nunca: ['No prometas devolución'], audio_ruta: 'neg/temas/a.ogg' }],
  criterios: [{ id: 7, pregunta: '¿Hacen envíos?', respuesta_pulida: 'Sí, a todo Lima', orden: 2 }],
});

test('tema: crear valida nombre, palabras y reglas; no duplica ni pasa de 5', () => {
  const ctx = CTX2();
  const ok = validarCambios([{ campo: 'tema', accion: 'crear', nombre: 'Envíos', palabras: ['envio', 'delivery'], agregar_siempre: ['Pregunta el distrito'] }], null, ctx);
  assert.equal(ok.ok, true);
  const plan = planDeAplicacion(ok.cambios, ctx);
  assert.deepEqual(plan.temas.crear, [{ nombre: 'Envíos', palabras: ['envio', 'delivery'], siempre: ['Pregunta el distrito'], nunca: [], orden: 1 }]);
  const mal = (c) => validarCambios([{ campo: 'tema', accion: 'crear', ...c }], null, ctx);
  assert.equal(mal({ nombre: 'Ab', palabras: ['envio'], agregar_siempre: ['Regla válida'] }).ok, false);
  assert.equal(mal({ nombre: 'Envíos', palabras: [], agregar_siempre: ['Regla válida'] }).ok, false);
  assert.equal(mal({ nombre: 'Envíos', palabras: ['ab'], agregar_siempre: ['Regla válida'] }).ok, false);
  assert.equal(mal({ nombre: 'Envíos', palabras: Array.from({ length: 11 }, (_, i) => 'palabra' + i), agregar_siempre: ['Regla válida'] }).ok, false);
  assert.equal(mal({ nombre: 'Envíos', palabras: ['envio'] }).ok, false, 'sin reglas');
  assert.equal(mal({ nombre: 'Envíos', palabras: ['envio'], agregar_siempre: Array.from({ length: 11 }, (_, i) => 'Regla número ' + i) }).ok, false);
  assert.equal(mal({ nombre: 'garantia y CAMBIOS', palabras: ['envio'], agregar_siempre: ['Regla válida'] }).ok, false, 'ya existe');
  const cinco = { ...ctx, temas: Array.from({ length: 5 }, (_, i) => ({ id: i, nombre: 'Tema ' + i, palabras: ['aaa'], siempre: ['Regla ' + i], nunca: [] })) };
  assert.match(validarCambios([{ campo: 'tema', accion: 'crear', nombre: 'Sexto', palabras: ['envio'], agregar_siempre: ['Regla válida'] }], null, cinco).errores[0], /máximo/);
  assert.equal(validarCambios([{ campo: 'tema', accion: 'crear', nombre: 'Envíos', palabras: ['envio'], agregar_siempre: ['Regla válida'] }], null, { ...ctx, temasDisponible: false }).ok, false);
});

test('tema: cambiar conserva el audio, resuelve por nombre y respeta 1 a 10 reglas', () => {
  const ctx = CTX2();
  const r = validarCambios([{ campo: 'tema', accion: 'cambiar', nombre: 'garantía y cambios', agregar_nunca: ['No digas gratis'], quitar_nunca: ['No prometas devolución'], palabras: ['garantia', 'devolucion'] }], null, ctx);
  assert.equal(r.ok, true);
  const plan = planDeAplicacion(r.cambios, ctx);
  assert.deepEqual(plan.temas.actualizar, [{ id: 1, datos: { palabras: ['garantia', 'devolucion'], nunca: ['No digas gratis'] } }]);
  assert.ok(!('audio_ruta' in plan.temas.actualizar[0].datos), 'no toca el audio');
  assert.equal(validarCambios([{ campo: 'tema', accion: 'cambiar', nombre: 'No existe' }], null, ctx).ok, false);
  assert.equal(validarCambios([{ campo: 'tema', accion: 'cambiar', nombre: 'Garantía y cambios' }], null, ctx).ok, false, 'sin cambios');
  const sinReglas = validarCambios([{ campo: 'tema', accion: 'cambiar', nombre: 'Garantía y cambios', quitar_siempre: ['Explica que son 30 días'], quitar_nunca: ['No prometas devolución'] }], null, ctx);
  assert.equal(sinReglas.ok, false);
  assert.match(sinReglas.errores[0], /de 1 a 10 reglas/);
  const renombra = validarCambios([{ campo: 'tema', accion: 'cambiar', nombre: 'Garantía y cambios', nuevo_nombre: 'Garantía' }], null, ctx);
  assert.deepEqual(planDeAplicacion(renombra.cambios, ctx).temas.actualizar, [{ id: 1, datos: { nombre: 'Garantía' } }]);
});

test('tema: quitar avisa que se borra la nota de voz y entrega la ruta para borrarla', () => {
  const ctx = CTX2();
  const r = validarCambios([{ campo: 'tema', accion: 'quitar', nombre: 'Garantía y cambios' }], null, ctx);
  assert.equal(r.ok, true);
  assert.equal(vistaDeCambios(r.cambios, {}, ctx)[0].aviso, 'También se borra su nota de voz.');
  assert.deepEqual(planDeAplicacion(r.cambios, ctx).temas.quitar, [{ id: 1, nombre: 'Garantía y cambios', audio_ruta: 'neg/temas/a.ogg' }]);
  const sinAudio = { ...ctx, temas: [{ ...ctx.temas[0], audio_ruta: null }] };
  assert.equal(vistaDeCambios(r.cambios, {}, sinAudio)[0].aviso, undefined);
});

test('criterios: agregar, cambiar y quitar por la pregunta, con tope y sin duplicar', () => {
  const ctx = CTX2();
  const nuevo = validarCambios([{ campo: 'criterio', accion: 'agregar', pregunta: '¿Aceptan Yape?', respuesta: 'Sí, aceptamos Yape y Plin.' }], null, ctx);
  assert.equal(nuevo.ok, true);
  assert.deepEqual(planDeAplicacion(nuevo.cambios, ctx).criterios.insertar, [{ pregunta: '¿Aceptan Yape?', respuesta_pulida: 'Sí, aceptamos Yape y Plin.', orden: 3 }]);
  const cambia = validarCambios([{ campo: 'criterio', accion: 'cambiar', pregunta: 'hacen envios', respuesta: 'Sí, a todo el Perú' }], null, ctx);
  assert.deepEqual(planDeAplicacion(cambia.cambios, ctx).criterios.actualizar, [{ id: 7, datos: { respuesta_pulida: 'Sí, a todo el Perú' } }]);
  const quita = validarCambios([{ campo: 'criterio', accion: 'quitar', pregunta: '¿Hacen envíos?' }], null, ctx);
  assert.deepEqual(planDeAplicacion(quita.cambios, ctx).criterios.borrar, [7]);
  assert.equal(validarCambios([{ campo: 'criterio', accion: 'agregar', pregunta: '¿Hacen envíos?', respuesta: 'Otra respuesta' }], null, ctx).ok, false, 'ya existe');
  assert.equal(validarCambios([{ campo: 'criterio', accion: 'quitar', pregunta: '¿Algo que no existe?' }], null, ctx).ok, false);
  assert.equal(validarCambios([{ campo: 'criterio', accion: 'agregar', pregunta: 'Hola', respuesta: 'x' }], null, ctx).ok, false);
  assert.equal(validarCambios([{ campo: 'criterio', accion: 'cambiar', pregunta: '¿Hacen envíos?' }], null, ctx).ok, false, 'sin nada que cambiar');
  const lleno = { ...ctx, criterios: Array.from({ length: 30 }, (_, i) => ({ id: i, pregunta: 'Pregunta número ' + i, respuesta_pulida: 'Respuesta ' + i, orden: i })) };
  assert.match(validarCambios([{ campo: 'criterio', accion: 'agregar', pregunta: '¿Una más?', respuesta: 'Respuesta nueva' }], null, lleno).errores[0], /máximo/);
  assert.equal(validarCambios([{ campo: 'criterio', accion: 'agregar', pregunta: '¿Una más?', respuesta: 'Respuesta nueva' }], null, { ...ctx, criteriosDisponible: false }).ok, false);
});

test('reintento tras un fallo a medias: lo ya hecho no es un error al aplicar, pero sí al proponer', () => {
  const ctx = { ...CTX2(), temas: [], criterios: [] };
  const apl = { ...ctx, modoAplicar: true };
  assert.equal(validarCambios([{ campo: 'tema', accion: 'quitar', nombre: 'Garantía y cambios' }], null, ctx).ok, false);
  assert.equal(validarCambios([{ campo: 'tema', accion: 'quitar', nombre: 'Garantía y cambios' }], null, apl).ok, true);
  assert.equal(validarCambios([{ campo: 'criterio', accion: 'quitar', pregunta: '¿Hacen envíos?' }], null, ctx).ok, false);
  const quitado = validarCambios([{ campo: 'criterio', accion: 'quitar', pregunta: '¿Hacen envíos?' }], null, apl);
  assert.deepEqual(planDeAplicacion(quitado.cambios, apl).criterios.borrar, []);
  // una línea de lista que un intento anterior ya quitó
  assert.equal(validarCambios([{ campo: 'nunca', quitar: ['No prometas fechas de reposición'] }], null, { ...CTX2(), listas: { nunca: [] } }).ok, false);
  assert.equal(validarCambios([{ campo: 'nunca', quitar: ['No prometas fechas de reposición'] }], null, { ...CTX2(), listas: { nunca: [] }, modoAplicar: true }).ok, true);
  // un tema que ya se creó en el intento anterior, idéntico
  const creado = { ...CTX2(), modoAplicar: true, temas: [{ id: 9, nombre: 'Envíos', palabras: ['envio'], siempre: ['Pregunta el distrito'], nunca: [] }] };
  const again = validarCambios([{ campo: 'tema', accion: 'crear', nombre: 'Envíos', palabras: ['envio'], agregar_siempre: ['Pregunta el distrito'] }], null, creado);
  assert.equal(again.ok, true);
  assert.deepEqual(planDeAplicacion(again.cambios, creado).temas.crear, []);
});

test('función 2b: temas y criterios con la sesión del dueño; el audio se borra después de la fila', () => {
  const f = leer('../supabase/functions/asistente-configuracion/index.ts');
  assert.match(f, /ctx\.modoAplicar = true/);
  assert.match(f, /plan\.errores\.length\) return responder/);
  for (const t of ['lr_agente_temas', 'lr_suite_agenda_criterio']) {
    assert.ok(f.includes(`delDueno.from("${t}")`), t);
    assert.doesNotMatch(f, new RegExp('\\bdb\\.from\\("' + t + '"\\)'), t + ' no se escribe con la llave de servicio');
  }
  const iFila = f.indexOf('delDueno.from("lr_agente_temas").delete()');
  const iAudio = f.indexOf('storage.from("audios-agente").remove');
  assert.ok(iFila > 0 && iAudio > iFila, 'primero la fila, luego el archivo');
  assert.match(f, /\.eq\("tenant_id", tenant\)\.eq\("id", q\.id\)/);
  const iQuitar = f.indexOf('for (const q of T.quitar');
  const iCrear = f.indexOf('if (T.crear.length)');
  assert.ok(iQuitar > 0 && iCrear > iQuitar, 'primero quita (libera cupo), después crea');
  assert.match(f, /criterio: "", activo: true/);
  assert.match(f, /select\("id, nombre, palabras, siempre, nunca, orden"\)/, 'sin el SQL 370 sigue leyendo los temas');
  assert.doesNotMatch(f, /datos\.audio_ruta/, 'cambiar un tema no toca su audio');
  assert.match(leer('../app.js'), /if \(c\.aviso\) caja\.appendChild\(nodo\("div", "ac-aviso", c\.aviso\)\)/);
});

test('panel: el Asistente acepta dictado y audio subido, los pasa a texto y no los envía solo', () => {
  const html = leer('../index.html');
  for (const id of ['acMic', 'acClip', 'acArchivo']) assert.ok(html.includes(`id="${id}"`), id);
  const app = leer('../app.js');
  assert.match(app, /accion: "transcribir_criterios", audio: await cvABase64\(blob\)/);
  assert.match(app, /Revisa el texto y pulsa Enviar/);
  assert.equal(app.match(/getUserMedia\(\{audio: true\}\)/g).length, 1, 'un solo punto de acceso al micrófono');
});

test('panel: varios audios al Asistente, de uno en uno, y el servidor acepta mensajes de hasta 6000 caracteres', () => {
  const html = leer('../index.html');
  assert.match(html, /id="acArchivo" accept="[^"]*" multiple hidden/);
  assert.match(html, /id="acTexto" rows="2" maxlength="6000"/);
  const app = leer('../app.js');
  assert.match(app, /const MAX_AUDIOS_ASISTENTE = 6/);
  assert.match(app, /async function acDeAudios\(blobs\)/);
  assert.match(app, /"Audio " \+ \(i \+ 1\) \+ ": " \+ t/);
  assert.match(leer('../supabase/functions/_compartido/config-asistente.js'), /export const MAX_MENSAJE = 6000/);
});

test('asistente: con mensajes largos no se corta la propuesta y, si falla, dice por qué', () => {
  const ts = leer('../supabase/functions/asistente-configuracion/index.ts');
  assert.match(ts, /max_tokens: 4000, system: sistema, messages: mensajes, tools: \[HERRAMIENTA_PROPONER\]/);
  assert.match(ts, /if \(r\.stop_reason === "max_tokens"\) corteLargo = true/);
  assert.match(ts, /Mándamelos en partes/);
  assert.match(ts, /No pude dejar listos los cambios: /);
});

test('panel: la caja del Asistente se vacía al enviar y recupera el texto si falla', () => {
  const app = leer('../app.js');
  assert.match(app, /\$\("acTexto"\)\.value = "";\s+fijarOcupadoAsistente\(true\);\s+notaAsistenteConfig\("Pensando…"\)/);
  assert.match(app, /\$\("acTexto"\)\.value = texto;\s+notaAsistenteConfig\(mensajeDeError\(e\), true\)/);
});

test('panel: los errores de varios audios no terminan en «..»', () => {
  assert.match(leer('../app.js'), /fallos\.map\(\(f\) => f\.replace\(\/\[\.\\s\]\+\$\/, ""\)\)\.join\("; "\) \+ "\."/);
});

test('asistente: sabe dónde va cada cosa y las reglas por tema quedan en una sola lista', () => {
  const j = leer('../supabase/functions/_compartido/config-asistente.js');
  assert.match(j, /DÓNDE VA CADA COSA/);
  assert.match(j, /reparte cada instrucción donde corresponde/);
  const html = leer('../index.html');
  assert.ok(!html.includes('Tus temas'), 'sin el subtítulo «Tus temas»');
  assert.match(html, /<div id="cfgTemas"><\/div>\s+<p class="suave pequeno temas-ayuda">/);
  const app = leer('../app.js');
  assert.match(app, /chip\.classList\.add\("mom-chip-audio"\)/);
  assert.match(app, /querySelector\("\.tema-audio"\)\?\.scrollIntoView/);
});
