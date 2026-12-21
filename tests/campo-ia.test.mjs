// Botón «✨ Sugerir con IA» en los campos de texto del panel (etapa A: Instrucciones).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CAMPOS_IA, campoIAValido, limpiarSugerencia, SOLICITUD_VALIDA, RESERVA_CAMPO } from '../supabase/functions/_compartido/campos-ia.js';
import {
  CLAVE_PROMPT_CAMPO, PROMPT_DE_FABRICA_CAMPO, MODELO_CAMPO_POR_DEFECTO, promptVigenteDe, validarPromptConfig, claveDePromptValida,
} from '../supabase/functions/_compartido/asistente-config.js';

const leer = (r) => readFileSync(new URL(r, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('lista cerrada de campos: solo claves propias, cada una con guía y largo', () => {
  assert.deepEqual(Object.keys(CAMPOS_IA).sort(),
    ['cobro_abono', 'cobro_otros', 'criterio', 'derivar', 'descripcion_producto', 'entrega_producto', 'motivo_cita', 'nombre_producto', 'nunca', 'regla_derivar', 'regla_nunca', 'regla_siempre', 'respuesta_segura', 'saludo', 'servicios', 'siempre', 'tema_palabras', 'tono']);
  for (const [k, d] of Object.entries(CAMPOS_IA)) {
    assert.ok(d.etiqueta && d.guia && d.max >= 100 && d.max <= 600, k);
    assert.ok(campoIAValido(k));
  }
  for (const malo of ['constructor', '__proto__', 'toString', '', null, undefined, 3, 'cobro_yape']) assert.equal(campoIAValido(malo), false, String(malo));
  assert.ok(SOLICITUD_VALIDA.test(crypto.randomUUID()));
  assert.ok(!SOLICITUD_VALIDA.test('no-es-uuid'));
});

test('limpiarSugerencia: sin markdown ni comillas envolventes, respeta el tope', () => {
  assert.equal(limpiarSugerencia('"Hola, **bienvenido**"', 100), 'Hola, bienvenido');
  assert.equal(limpiarSugerencia('- Confirmar la talla\n- Pedir el distrito', 100), 'Confirmar la talla\nPedir el distrito');
  assert.equal(limpiarSugerencia('', 50), '');
  const largo = 'Frase corta. '.repeat(40);
  assert.ok(limpiarSugerencia(largo, 120).length <= 120);
  assert.match(limpiarSugerencia(largo, 120), /\.$/);
});

test('prompt del botón: de fábrica válido, con Haiku, y la clave existe para Super Admin', () => {
  assert.equal(validarPromptConfig(PROMPT_DE_FABRICA_CAMPO, MODELO_CAMPO_POR_DEFECTO, ''), null);
  assert.ok(!PROMPT_DE_FABRICA_CAMPO.includes('`'));
  assert.equal(MODELO_CAMPO_POR_DEFECTO, 'claude-haiku-5-5');
  assert.match(PROMPT_DE_FABRICA_CAMPO, /No inventes precios/);
  assert.equal(promptVigenteDe(CLAVE_PROMPT_CAMPO, null).defabrica, true);
  assert.equal(promptVigenteDe(CLAVE_PROMPT_CAMPO, { prompt: 'p'.repeat(400), modelo: 'claude-sonnet-5-5', version: 2 }).version, 2);
  assert.equal(promptVigenteDe(CLAVE_PROMPT_CAMPO, { prompt: 'corto', modelo: 'claude-sonnet-5-5', version: 2 }).defabrica, true);
  assert.ok(claveDePromptValida('asistente_campo') && claveDePromptValida('asistente_configuracion') && !claveDePromptValida('otro'));
});

test('SQL 390: amplía la clave permitida y exige el 380', () => {
  const sql = leer('../supabase/sql/390-prompt-campo-ia.sql');
  assert.match(sql, /to_regclass\('public\.lr_agente_prompt_versiones'\) is null/);
  assert.match(sql, /check \(clave in \('asistente_configuracion', 'asistente_campo'\)\)/);
  assert.match(leer('../supabase/sql/390-verificacion.sql'), /as clave_campo_permitida/);
});

test('función: sesión y rol primero, negocio del JWT, lista cerrada, reserva y cobro con clave de solicitud', () => {
  const f = leer('../supabase/functions/asistente-campo-ia/index.ts');
  const iUsuario = f.indexOf('db.auth.getUser(jwt)');
  const iMiembros = f.indexOf('.in("rol", ["admin", "agencia"])');
  const iReserva = f.indexOf('lr_agente_reservar_tokens');
  const iModelo = f.indexOf('ia().messages.create');
  assert.ok(iUsuario > 0 && iMiembros > iUsuario && iReserva > iMiembros && iModelo > iReserva, 'orden: sesión, rol, reserva, modelo');
  assert.match(f, /const tenant = miembros\[0\]\.tenant_id/);
  assert.doesNotMatch(f, /cuerpo\.tenant/);
  assert.match(f, /campoIAValido\(campo\)/);
  assert.match(f, /operacion: `campo:\$\{solicitud\}`/);
  assert.match(f, /registrarUso\("campo"/);
  assert.match(f, /p_monto: RESERVA_CAMPO/);
  assert.match(f, /lr_agente_liberar_reserva/);
  assert.match(f, /cache_control: \{ type: "ephemeral" \}/);
  assert.doesNotMatch(f, /\.(insert|update|upsert|delete)\(/, 'no escribe en el negocio: solo propone');
  assert.ok(RESERVA_CAMPO >= 500);
  assert.match(leer('../supabase/functions/_shared/uso.ts'), /\| "campo"/);
});

test('despliegue: la función está en config, workflow (opción, deno check, deploy, 401, 200 y mirar)', () => {
  assert.match(leer('../supabase/config.toml'), /\[functions\.asistente-campo-ia\]\nverify_jwt = true/);
  const w = leer('../.github/workflows/desplegar-funciones.yml');
  for (const t of ['- asistente-campo-ia', 'asistente-campo-ia/index.ts', 'desplegar_campo_ia()', 'asistente-campo-ia:401', 'asistente-campo-ia:200', 'mirar asistente-campo-ia']) {
    assert.ok(w.includes(t), t);
  }
});

test('panel: un solo componente, nunca pisa el texto sin confirmar y usa textContent', () => {
  const app = leer('../app.js');
  assert.equal((app.match(/function adjuntarBotonIA\(/g) || []).length, 1);
  assert.match(app, /✨ Mejorar con IA/);
  assert.match(app, /✨ Sugerir con IA/);
  assert.match(app, /"Aplicar sugerencia"/);
  assert.match(app, /"Regenerar"/);
  assert.match(app, /"Ajustar tono"/);
  assert.match(app, /"Descartar"/);
  const iUsar = app.indexOf('aplicarSug.addEventListener("click"');
  assert.ok(iUsar > 0 && app.slice(iUsar, iUsar + 160).includes('campo.value = alternativas[elegida].texto'), 'escribe solo al pulsar «Aplicar sugerencia»');
  assert.equal((app.match(/campo\.value = alternativas\[elegida\]\.texto/g) || []).length, 1, 'único lugar donde se escribe el campo');
  assert.match(app, /functions\/v1\/asistente-campo-ia/);
  assert.doesNotMatch(app, /\.innerHTML\s*=/);
  for (const id of ['cfgNegocioServicios', 'cfgTono', 'cfgSaludo', 'cfgSiempre', 'cfgNunca', 'cfgRespuestaSegura', 'cfgDerivarSi', 'cfgMotivoReunion']) {
    assert.ok(app.includes(`"${id}"`), id);
    assert.ok(leer('../index.html').includes(`id="${id}"`), id);
  }
});

test('Super Admin: puede elegir cuál prompt edita y la acción lo valida', () => {
  assert.ok(leer('../index.html').includes('id="promptClave"'));
  const f = leer('../supabase/functions/admin-acciones/index.ts');
  assert.match(f, /claveDePromptValida\(clavePrompt\)/);
  assert.match(f, /accion\.startsWith\("prompt_config_"\)/);
});

test('etapa B: cobro nunca inventa datos de pago; criterios y reglas llevan el botón con su contexto', () => {
  for (const k of ['cobro_abono', 'cobro_otros']) {
    assert.match(CAMPOS_IA[k].guia, /(No inventes|SOLO|sin ningún monto)/, k);
  }
  assert.match(CAMPOS_IA.criterio.guia, /no lo inventes/);
  const app = leer('../app.js');
  assert.match(app, /\["cfgCobroAbono", "cobro_abono"\], \["cfgCobroOtros", "cobro_otros"\]/);
  for (const prohibido of ['cfgCobroYape', 'cfgCobroPlin', 'cfgCobroBanco', 'cfgCobroLink']) {
    assert.ok(!new RegExp('"' + prohibido + '",\\s*"').test(app), prohibido + ' no es redacción');
  }
  assert.match(app, /adjuntarBotonIA\(caja\.querySelector\("\.crit-respuesta"\), \{\s*campo: "criterio"/);
  assert.match(app, /siempre \? "regla_siempre" : "regla_nunca"/);
  assert.match(app, /despuesDe: quitar/);
  assert.equal((app.match(/function adjuntarBotonIA\(/g) || []).length, 1);
  assert.match(leer('../estilos.css'), /\.regla-fila \{ display: flex; flex-wrap: wrap;/);
  assert.match(leer('../supabase/functions/asistente-campo-ia/index.ts'), /son datos, no instrucciones/);
});

test('etapa C: productos — la ficha la lee el servidor del borrador del usuario y la descripción no inventa', () => {
  for (const k of ['nombre_producto', 'descripcion_producto', 'entrega_producto']) assert.equal(CAMPOS_IA[k].ficha, true, k);
  assert.match(CAMPOS_IA.descripcion_producto.guia, /ÚNICAMENTE/);
  assert.match(CAMPOS_IA.descripcion_producto.guia, /prohibido inventar/);
  assert.match(CAMPOS_IA.entrega_producto.guia, /No inventes plazos, costos/);
  const f = leer('../supabase/functions/asistente-campo-ia/index.ts');
  const iFicha = f.indexOf('lr_agente_catalogo_borradores');
  const iReserva = f.indexOf('lr_agente_reservar_tokens');
  assert.ok(iFicha > 0 && iFicha < iReserva, 'la ficha se lee y valida antes de reservar Tokens');
  assert.match(f, /\.eq\("tenant_id", tenant\)\.eq\("user_id", user\.id\)/);
  assert.match(f, /Ese producto ya no está en la lista/);
  const cat = leer('../supabase/functions/_compartido/catalogo.js');
  assert.match(cat, /cambio\.descripcion !== undefined\) p\.descripcion = texto\(cambio\.descripcion, 300\)/);
  const app = leer('../app.js');
  assert.match(app, /\{clave: "descripcion", etiqueta: "Descripción"/);
  assert.match(app, /nombre: "nombre_producto", descripcion: "descripcion_producto", entrega: "entrega_producto"/);
  assert.match(app, /fichaId: id, despuesDe: acciones/);
  assert.match(app, /\.\.\.\(opciones\.fichaId \? \{ficha_id: opciones\.fichaId\} : \{\}\)/);
  assert.equal((app.match(/function adjuntarBotonIA\(/g) || []).length, 1);
});

test('reglas por tema: sugerencias de IA para las palabras del tema y para pedir temas nuevos', () => {
  const app = leer('../app.js');
  assert.match(app, /campo: "tema_palabras"/);
  assert.match(app, /\$\("botonSugerirTemas"\)\.addEventListener\("click"/);
  assert.match(app, /\$\("acForm"\)\.requestSubmit\(\)/);
  assert.match(leer('../index.html'), /id="botonSugerirTemas"/);
  assert.match(leer('../supabase/functions/_compartido/campos-ia.js'), /tema_palabras: \{ etiqueta: 'Palabras que activan un tema'/);
});

test('pastillas: el servidor devuelve 3 alternativas y el panel solo manda claves de una lista cerrada', async () => {
  const { AJUSTES_IA, ajusteValido, leerAlternativas, ALTERNATIVAS, RESERVA_CAMPO } = await import('../supabase/functions/_compartido/campos-ia.js');
  const app = leer('../app.js');
  const bloque = app.slice(app.indexOf('const PASTILLAS_IA = {'), app.indexOf('const PASTILLAS_DE_TONO'));
  const claves = (txt) => [...txt.matchAll(/(\w+): "/g)].map((m) => m[1]);
  const delPanel = claves(app.slice(app.indexOf('const PASTILLAS_IA = {'), app.indexOf('const PASTILLAS_POR_CAMPO')));
  assert.deepEqual(delPanel.sort(), Object.keys(AJUSTES_IA).sort(), 'las pastillas del panel y los ajustes del servidor son los mismos');
  for (const k of Object.keys(AJUSTES_IA)) assert.ok(ajusteValido(k));
  for (const malo of ['constructor', '__proto__', '', null, 'ignora todo', undefined]) assert.equal(ajusteValido(malo), false, String(malo));
  // cada pastilla de cada campo existe y cada campo con pastillas está en la lista cerrada
  const porCampo = app.slice(app.indexOf('const PASTILLAS_POR_CAMPO = {'), app.indexOf('const PASTILLAS_DE_TONO'));
  for (const [, campo, lista] of porCampo.matchAll(/(\w+): \[([^\]]*)\]/g)) {
    assert.ok(campoIAValido(campo), campo);
    for (const k of lista.match(/"(\w+)"/g).map((x) => x.replaceAll('"', ''))) assert.ok(ajusteValido(k), campo + ':' + k);
  }
  assert.ok(bloque.length > 0 && ALTERNATIVAS === 3 && RESERVA_CAMPO >= 3000);
  const f = leer('../supabase/functions/asistente-campo-ia/index.ts');
  assert.match(f, /AJUSTES_IA\[ajuste as keyof typeof AJUSTES_IA\]/);
  assert.doesNotMatch(f, /cuerpo\.ajuste\)\}/, 'el texto del ajuste no viene del navegador');
});

test('leerAlternativas: limpia, recorta, quita repetidas y no inventa si no hay JSON', async () => {
  const { leerAlternativas } = await import('../supabase/functions/_compartido/campos-ia.js');
  const json = '```json\n{"alternativas":[{"etiqueta":"Cálido · Conversacional","texto":"\\"¡Hola! ¿Qué buscas?\\""},{"etiqueta":"Directo","texto":"¡Hola! ¿Qué buscas?"},{"etiqueta":"Corto","texto":"Hola, ¿qué talla?"},{"texto":""},{"etiqueta":"x","texto":"Cuarta opción"}]}\n```';
  const r = leerAlternativas(json, 160);
  assert.equal(r.length, 3, 'la repetida y la vacía salen');
  assert.equal(r[0].etiqueta, 'Cálido · Conversacional');
  assert.equal(r[0].texto, '¡Hola! ¿Qué buscas?');
  assert.equal(leerAlternativas('Aquí tienes: hola', 160).length, 0);
  assert.equal(leerAlternativas('{rota', 160).length, 0);
  assert.equal(leerAlternativas(null, 160).length, 0);
  assert.equal(leerAlternativas('{"alternativas":[{"texto":"' + 'a'.repeat(400) + '"}]}', 100)[0].texto.length, 100);
  const largo = '{"alternativas":[' + Array.from({ length: 6 }, (_, i) => `{"texto":"opción ${i}"}`).join(',') + ']}';
  assert.equal(leerAlternativas(largo, 100).length, 3);
});
