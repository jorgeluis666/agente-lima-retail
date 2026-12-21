// Bloque «Dicta o escribe tus criterios» de Afinación de criterio: voz o texto → propuesta → «Aplicar cambios».
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  HERRAMIENTA_CRITERIOS, REGLAS_CRITERIOS, contextoCriterios, soloCriterios, tipoDeAudioDictado, MAX_AUDIO_BYTES,
  validarCambios, planDeAplicacion, vistaDeCambios,
} from '../supabase/functions/_compartido/config-asistente.js';

const leer = (r) => readFileSync(new URL(r, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const CTX = () => ({
  criterios: [{ id: 7, pregunta: '¿A qué hora atienden?', respuesta_pulida: 'Hasta las 6 pm', orden: 1 }],
  criteriosDisponible: true,
});

test('la herramienta solo sabe de criterios y el contexto no trae nada más', () => {
  const props = HERRAMIENTA_CRITERIOS.input_schema.properties.cambios.items.properties;
  assert.deepEqual(props.campo.enum, ['criterio']);
  assert.deepEqual(props.accion.enum, ['agregar', 'cambiar', 'quitar']);
  assert.deepEqual(Object.keys(props).sort(), ['accion', 'campo', 'nueva_pregunta', 'pregunta', 'respuesta']);
  assert.match(REGLAS_CRITERIOS, /No inventes precios/);
  assert.match(REGLAS_CRITERIOS, /explícit/);
  assert.match(REGLAS_CRITERIOS, /DATOS/);
  assert.doesNotMatch(REGLAS_CRITERIOS, /`/);
  const c = contextoCriterios(CTX().criterios);
  assert.match(c, /¿A qué hora atienden\?/);
  assert.doesNotMatch(c, /Yape|saludo|horario:/i);
  assert.match(contextoCriterios([], true), /\(ninguno\)/);
});

test('al aplicar solo entran criterios: nada de temas, ajustes ni listas vacías o enormes', () => {
  assert.equal(soloCriterios([{ campo: 'criterio', accion: 'quitar', pregunta: 'x' }]), true);
  assert.equal(soloCriterios([{ campo: 'criterio' }, { campo: 'tema', accion: 'quitar', nombre: 'abc' }]), false);
  assert.equal(soloCriterios([{ campo: 'cobro', valores: { yape: '999' } }]), false);
  assert.equal(soloCriterios([]), false);
  assert.equal(soloCriterios('criterio'), false);
  assert.equal(soloCriterios(Array.from({ length: 11 }, () => ({ campo: 'criterio' }))), false);
});

test('dictado de ejemplo: agrega, cambia y quita, con vista previa y reintento seguro', () => {
  const ctx = CTX();
  const r = validarCambios([
    { campo: 'criterio', accion: 'agregar', pregunta: '¿Envían a provincia?', respuesta: 'Sí, salen por Shalom y el envío se paga al recoger.' },
    { campo: 'criterio', accion: 'cambiar', pregunta: '¿a qué hora atienden', respuesta: 'Ahora atendemos hasta las 8 pm.' },
  ], null, ctx);
  assert.equal(r.ok, true);
  const vista = vistaDeCambios(r.cambios, {}, ctx);
  assert.match(vista[0].etiqueta, /Agregar/);
  assert.match(vista[1].despues, /8 pm/);
  const plan = planDeAplicacion(r.cambios, ctx);
  assert.equal(plan.criterios.insertar.length, 1);
  assert.deepEqual(plan.criterios.actualizar, [{ id: 7, datos: { respuesta_pulida: 'Ahora atendemos hasta las 8 pm.' } }]);
  // Aplicar de nuevo después de un corte: lo ya agregado idéntico no se duplica.
  const despues = { ...ctx, modoAplicar: true, criterios: [...ctx.criterios, { id: 8, pregunta: '¿Envían a provincia?', respuesta_pulida: 'Sí, salen por Shalom y el envío se paga al recoger.', orden: 2 }] };
  const otra = validarCambios([r.cambios[0]], null, despues);
  assert.equal(otra.ok, true);
  assert.equal(planDeAplicacion(otra.cambios, despues).criterios.insertar.length, 0);
});

test('audio dictado: ogg opus, mp3, m4a y wav sí; texto o ogg vorbis no', () => {
  const con = (txt, relleno = 20) => new Uint8Array([...Buffer.from(txt, 'latin1'), ...new Array(relleno).fill(0)]);
  const wav = new Uint8Array([...Buffer.from('RIFF'), 0, 0, 0, 0, ...Buffer.from('WAVE'), 1, 2, 3]);
  assert.equal(tipoDeAudioDictado(wav), 'audio/wav');
  assert.equal(tipoDeAudioDictado(con('OggS\0\0\0\0\0\0\0\0\0\0\0\0OpusHead')), 'audio/ogg');
  assert.equal(tipoDeAudioDictado(con('ID3\x03\0\0\0\0')), 'audio/mpeg');
  assert.equal(tipoDeAudioDictado(con('\0\0\0\x18ftypM4A ')), 'audio/mp4');
  assert.equal(tipoDeAudioDictado(con('hola esto no es un audio')), null);
  assert.equal(tipoDeAudioDictado(con('OggS\0\0\0\0\0\0\0\0\0\0\0\0vorbis')), null);
  assert.equal(MAX_AUDIO_BYTES, 4 * 1024 * 1024);
});

test('función: el audio solo vive en memoria, se cobra una vez y se reserva saldo antes', () => {
  const f = leer('../supabase/functions/asistente-configuracion/index.ts');
  const t = f.slice(f.indexOf('if (accion === "transcribir_criterios")'), f.indexOf('if (accion === "proponer_criterios")'));
  assert.ok(t.length > 300);
  assert.match(t, /hayTranscripcion\(\)/);
  assert.match(t, /reservar\(RESERVA_TRANSCRIPCION\)/);
  assert.match(t, /tipoDeAudioDictado\(bytes\)/);
  assert.match(t, /transcribir\(bytes, mime, tenant, "", true, `voz:\$\{op\}`\)/);
  assert.doesNotMatch(f, /storage\.from\("audios-agente"\)\.upload/, 'el audio no se guarda en Storage');
  assert.doesNotMatch(t, /\.insert\(|\.upsert\(|\.upload\(/, 'transcribir no escribe nada');
  assert.match(f, /operacion: `criterios:\$\{op\}`/);
  assert.match(f, /tools: \[HERRAMIENTA_CRITERIOS\]/);
  assert.match(f, /soloCriterios\(entrada\.cambios\)/, 'lo que devuelva el modelo también debe ser solo de criterios');
  // las dos vías de aplicar usan el mismo escritor, con la sesión del dueño
  assert.equal((f.match(/escribirCriterios\(delDueno, tenant,/g) || []).length, 2);
  assert.match(f, /ctx\.modoAplicar = true;\n      const r: any = validarCambios\(cuerpo\.cambios/);
  const v = leer('../supabase/functions/_shared/voz.ts');
  assert.match(v, /operacion\?: string/);
  assert.match(v, /\.\.\.\(operacion \? \{ operacion \} : \{\}\)/);
});

test('panel: tarjeta con el formato del chat, se lo pasa al Asistente, nada de innerHTML y micrófono solo al pulsar', () => {
  const html = leer('../index.html');
  const iBloque = html.indexOf('id="bloqueCriterioVoz"');
  const iCriterios = html.indexOf('<h2>Afinación de criterio · preguntas y respuestas</h2>');
  assert.ok(iBloque > 0 && iBloque < iCriterios, 'va encima de «Criterios»');
  assert.match(html, /data-paso="criterio" id="bloqueCriterioVoz"/);
  // Mismo formato que el chat de Instrucciones: caja con micrófono, clip y enviar, y ejemplos debajo.
  for (const id of ['cvForm', 'cvTexto', 'cvSubir', 'cvGrabar', 'cvProcesar', 'cvEnviar', 'cvSugLista']) assert.ok(html.includes('id="' + id + '"'), id);
  assert.match(html, /<div id="cvForm" class="ac-form">/, 'dentro de formConfig no puede haber otro <form>');
  assert.match(html, /accept="\.ogg,\.opus,\.mp3,\.m4a,\.wav,audio\/\*"/);
  assert.match(html, /id="cvTexto"[^>]*maxlength="1500"/);
  assert.ok(html.includes('Aplicar cambios'));
  const app = leer('../app.js');
  assert.ok(!/\.innerHTML\s*=/.test(app));
  assert.match(app, /accion: "transcribir_criterios"/);
  assert.match(app, /"Grabando… " \+ Math\.floor/);
  // Lo escrito o dictado lo recibe el Asistente de arriba: propone y solo se aplica con «Aplicar cambios».
  assert.match(app, /\$\("acTexto"\)\.value = previo \? previo \+ "\\n\\n" \+ texto : texto;/);
  assert.match(app, /\$\("acForm"\)\.requestSubmit\(\);\n  }/);
  // El audio grabado o elegido no se sube a Storage desde este bloque.
  const bloque = app.slice(app.indexOf('// ── Afinación de criterio: «cuéntame qué te preguntan»'), app.indexOf('// ── Buscar en mis conversaciones'));
  assert.doesNotMatch(bloque, /storage/);
  assert.match(bloque, /el audio no\s+\/\/\s+se guarda en ninguna parte/);
  // el panel y el servidor comparten el mismo tope de 4 MB
  assert.match(bloque, /blob\.size > TOPE_AUDIO/);
});

test('panel: buscar en mis conversaciones propone, no guarda, y se pinta con textContent', () => {
  const html = leer('../index.html');
  const app = leer('../app.js');
  for (const id of ['botonBuscarConversaciones', 'botonReglasConversaciones', 'cvPreguntasHallazgo', 'cvReglasHallazgo']) assert.ok(html.includes('id="' + id + '"'), id);
  assert.ok(html.includes('Sugerencias de Reglas por tema con IA'));
  const bloque = app.slice(app.indexOf('// ── Buscar en mis conversaciones'), app.indexOf('$("acForm").addEventListener("submit"'));
  assert.match(bloque, /accion: "analizar_conversaciones", op: crypto\.randomUUID\(\)/);
  // Añadir un hallazgo solo toca la pantalla: ninguna escritura a la base desde este bloque.
  assert.doesNotMatch(bloque, /\.(insert|update|upsert|delete)\(|\.from\(/);
  assert.match(bloque, /nodo\("blockquote", "cv-extracto"/);
});

test('función: analizar_conversaciones lee con la sesión del dueño, reserva saldo, cobra una vez y solo propone', () => {
  const f = leer('../supabase/functions/asistente-configuracion/index.ts');
  const a = f.slice(f.indexOf('if (accion === "analizar_conversaciones")'), f.indexOf('// ── criterios por voz o texto'));
  assert.ok(a.length > 800);
  assert.match(a, /delDueno\.from\("lr_suite_agenda_mensajes"\)/);
  assert.match(a, /\.eq\("tenant_id", tenant\)/);
  assert.match(a, /armarMuestra\(/);
  assert.match(a, /p_monto: RESERVA_CONVERSACIONES/);
  assert.match(a, /operacion: `conversaciones:\$\{op\}`/);
  assert.match(a, /tool_choice: \{ type: "tool", name: HERRAMIENTA_HALLAZGOS\.name \}/);
  assert.match(a, /limpiarHallazgos\(/);
  assert.doesNotMatch(a, /\.insert\(|\.upsert\(|\.update\(|\.delete\(/, 'solo propone: no escribe nada');
});

test('despliegue: no hay función nueva (solo asistente-configuracion cambia)', () => {
  const wf = leer('../.github/workflows/desplegar-funciones.yml');
  assert.doesNotMatch(wf, /criterios-voz|asistente-criterios/);
  const html = leer('../index.html');
  const [, vApp] = html.match(/app\.js\?v=(\d+)/); const [, vCss] = html.match(/estilos\.css\?v=(\d+)/);
  assert.equal(vApp, vCss, 'app.js y estilos.css suben juntos');
  assert.ok(Number(vApp) >= 93);
});
