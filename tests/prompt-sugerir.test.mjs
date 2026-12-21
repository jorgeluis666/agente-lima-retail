// «Sugerir mejora» del Prompt Maestro (Super Admin): la IA propone, nunca guarda.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  validarSugerenciaPrompt, MODELO_SUGERIR, MAX_INDICACION, TOPE_SUGERENCIAS_HORA, LARGO_PROMPT,
} from '../supabase/functions/_compartido/asistente-config.js';

const leer = (r) => readFileSync(new URL(r, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const fn = leer('../supabase/functions/admin-acciones/index.ts');
const app = leer('../app.js');
const html = leer('../index.html');

const ACTUAL = 'Eres el asistente. '.repeat(30);
const MODELO = 'claude-sonnet-5-5';
const buena = { prompt: 'Eres el asistente, claro y breve. '.repeat(18), cambios: ['Más claro', 'Más breve'] };

test('validar: acepta una propuesta buena y la limpia', () => {
  const r = validarSugerenciaPrompt({ ...buena, cambios: ['  Más claro  ', '', 'Más breve'] }, ACTUAL, MODELO);
  assert.equal(r.ok, true);
  assert.deepEqual(r.cambios, ['Más claro', 'Más breve']);
  assert.ok(r.prompt.length >= LARGO_PROMPT.min);
});

test('validar: rechaza lo que el guardado también rechazaría', () => {
  assert.equal(validarSugerenciaPrompt({ prompt: 'corto', cambios: ['x'] }, ACTUAL, MODELO).ok, false);
  assert.equal(validarSugerenciaPrompt({ prompt: 'a'.repeat(LARGO_PROMPT.max + 1), cambios: ['x'] }, ACTUAL, MODELO).ok, false);
  assert.equal(validarSugerenciaPrompt({ prompt: buena.prompt + '\u0000', cambios: ['x'] }, ACTUAL, MODELO).ok, false);
  assert.equal(validarSugerenciaPrompt({ prompt: buena.prompt, cambios: ['x'] }, ACTUAL, 'modelo-inventado').ok, false);
  assert.equal(validarSugerenciaPrompt(null, ACTUAL, MODELO).ok, false);
  assert.equal(validarSugerenciaPrompt({ prompt: 5, cambios: ['x'] }, ACTUAL, MODELO).ok, false);
});

test('validar: sin cambios reales o sin explicación no hay propuesta', () => {
  assert.match(validarSugerenciaPrompt({ prompt: ACTUAL, cambios: ['x'] }, ACTUAL, MODELO).error, /nada que mejorar/);
  assert.match(validarSugerenciaPrompt({ prompt: buena.prompt, cambios: [] }, ACTUAL, MODELO).error, /no explica/);
});

test('validar: avisa si la propuesta es mucho más corta o más larga', () => {
  const larga = 'Texto de reglas muy largo para probar. '.repeat(150);
  const corta = validarSugerenciaPrompt({ prompt: 'Eres un asistente muy breve. '.repeat(10), cambios: ['x'] }, larga, MODELO);
  assert.equal(corta.ok, true);
  assert.match(corta.avisos.join(' '), /más corta/);
  const inflada = validarSugerenciaPrompt({ prompt: larga, cambios: ['x'] }, ACTUAL, MODELO);
  assert.match(inflada.avisos.join(' '), /más larga/);
});

test('servidor: Super Admin primero, validación, tope por hora y nada se guarda', () => {
  const i = fn.indexOf('if (accion === "prompt_sugerir")');
  assert.ok(i > fn.indexOf('super_admins') && i > 0);
  const bloque = fn.slice(i, fn.indexOf('// ── Los cupones de cortesía'));
  assert.match(bloque, /claveDePromptValida\(clavePrompt\)/);
  assert.match(bloque, /validarPromptConfig\(actual, modeloGuardado, null\)/);
  assert.match(bloque, /TOPE_SUGERENCIAS_HORA/);
  assert.match(bloque, /status|429/);
  assert.match(bloque, /model: MODELO_SUGERIR/);
  assert.match(bloque, /tool_choice: \{ type: "tool", name: "proponer_prompt" \}/);
  assert.match(bloque, /validarSugerenciaPrompt\(llamada\?\.input, actual, modeloGuardado\)/);
  // Solo lee el texto y la indicación: ningún dato de negocios entra a la petición.
  assert.doesNotMatch(bloque, /tenant|lr_agente_tenants|lr_agente_mensajes|lr_suite_/);
  // No escribe versiones: ni guardar ni activar.
  assert.doesNotMatch(bloque, /lr_agente_guardar_prompt|lr_agente_activar_prompt|lr_agente_prompt_versiones/);
  assert.match(bloque, /accion: "prompt_sugerir"/);
  assert.match(bloque, /costo_usd/);
  assert.ok(MAX_INDICACION > 0 && TOPE_SUGERENCIAS_HORA > 0 && MODELO_SUGERIR.startsWith('claude-haiku'));
});

test('bitácora: la migración 400 admite las acciones del prompt', () => {
  const sql = leer('../supabase/sql/400-bitacora-prompt.sql');
  for (const a of ['prompt_sugerir', 'prompt_config_guardar', 'prompt_config_activar', 'conectar_numero', 'eliminar_cuenta']) {
    assert.ok(sql.includes(`'${a}'`), a);
  }
  assert.match(sql, /drop constraint if exists lr_agente_admin_logs_accion_valida/);
  assert.match(leer('../supabase/sql/400-verificacion.sql'), /prompt_sugerir/);
});

test('panel: chip IA, botón, indicación y propuesta que solo pasa al editor', () => {
  assert.match(html, /admin-prompt-titulo[^>]*>[^<]*Prompt Maestro[\s\S]{0,80}chip-ia/);
  for (const id of ['promptSugerir', 'promptIndicacion', 'promptSugerencia']) assert.ok(html.includes(`id="${id}"`), id);
  assert.match(app, /llamarAdmin\("prompt_sugerir"/);
  const i = app.indexOf('function pintarSugerenciaPrompt');
  const bloque = app.slice(i, app.indexOf('async function cargarCupones'));
  assert.match(bloque, /Usar esta propuesta/);
  assert.match(bloque, /\$\("promptTexto"\)\.value = r\.prompt/);
  assert.doesNotMatch(bloque, /prompt_config_guardar|prompt_config_activar/, 'sugerir nunca guarda');
  assert.doesNotMatch(bloque, /\.innerHTML\s*=/);
});

test('despliegue: admin-acciones sigue en el flujo y la versión sube junta', () => {
  const h = html.match(/app\.js\?v=(\d+)/)[1];
  assert.equal(h, html.match(/estilos\.css\?v=(\d+)/)[1]);
  assert.match(leer('../.github/workflows/desplegar-funciones.yml'), /admin-acciones\/index\.ts/);
});
