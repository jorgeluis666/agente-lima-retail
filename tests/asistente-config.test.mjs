// Etapa 1 del Asistente de Configuración: Prompt Maestro editable desde Super Admin.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  CLAVE_PROMPT, LARGO_PROMPT, MODELOS_CONFIG, MODELO_POR_DEFECTO, PROMPT_DE_FABRICA, promptVigente, validarPromptConfig,
} from '../supabase/functions/_compartido/asistente-config.js';

const leer = (r) => readFileSync(new URL(r, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('el prompt de fábrica es válido, sin comillas invertidas y dice lo esencial', () => {
  assert.equal(validarPromptConfig(PROMPT_DE_FABRICA, MODELO_POR_DEFECTO, ''), null);
  assert.ok(!PROMPT_DE_FABRICA.includes('`'));
  assert.match(PROMPT_DE_FABRICA, /UNA sola pregunta corta por turno/);
  assert.match(PROMPT_DE_FABRICA, /solo se aplica cuando el dueño pulsa el botón/);
  assert.match(PROMPT_DE_FABRICA, /No inventes precios/);
});

test('validarPromptConfig: largo, carácter nulo, modelo permitido y nota', () => {
  assert.match(validarPromptConfig('corto', MODELO_POR_DEFECTO, ''), /muy corto/);
  assert.match(validarPromptConfig('x'.repeat(LARGO_PROMPT.max + 1), MODELO_POR_DEFECTO, ''), /muy largo/);
  assert.match(validarPromptConfig('x'.repeat(300) + '\u0000', MODELO_POR_DEFECTO, ''), /no válido/);
  assert.match(validarPromptConfig('x'.repeat(300), 'claude-inventado-9', ''), /modelo no está permitido/);
  assert.match(validarPromptConfig('x'.repeat(300), MODELO_POR_DEFECTO, 'n'.repeat(301)), /nota admite/);
  assert.equal(validarPromptConfig('x'.repeat(300), 'claude-haiku-5-5', 'ok'), null);
  assert.deepEqual(MODELOS_CONFIG.map((m) => m.id), ['claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-5-5']);
});

test('promptVigente: la activa si sirve; si no, la de fábrica', () => {
  const buena = { prompt: 'p'.repeat(400), modelo: 'claude-haiku-5-5', version: 3 };
  assert.deepEqual(promptVigente(buena), { prompt: buena.prompt, modelo: 'claude-haiku-5-5', version: 3, defabrica: false });
  assert.equal(promptVigente(null).defabrica, true);
  assert.equal(promptVigente({ prompt: 'corto', modelo: MODELO_POR_DEFECTO, version: 1 }).defabrica, true);
  assert.equal(promptVigente({ prompt: 'p'.repeat(400), modelo: 'claude-raro', version: 1 }).modelo, MODELO_POR_DEFECTO);
});

test('SQL 380: versiones cerradas al navegador, una sola activa, funciones solo para el servidor, chat propio', () => {
  const sql = leer('../supabase/sql/380-asistente-configuracion.sql');
  assert.match(sql, /char_length\(btrim\(prompt\)\) between 200 and 12000/);
  assert.match(sql, /modelo ~ '\^claude-\[a-z0-9-\]\{3,60\}\$'/);
  assert.match(sql, /create unique index if not exists lr_agente_prompt_versiones_activa_ux\s+on public\.lr_agente_prompt_versiones \(clave\) where activa/);
  assert.match(sql, /revoke all on public\.lr_agente_prompt_versiones from anon, authenticated/);
  assert.doesNotMatch(sql, /grant [a-z, ]*(select|insert|update|delete)[a-z, ]* on public\.lr_agente_prompt_versiones to authenticated/);
  assert.equal((sql.match(/pg_advisory_xact_lock\(hashtextextended\('prompt\/'/g) || []).length, 2, 'las dos funciones toman el cerrojo');
  assert.equal((sql.match(/security definer set search_path = ''/g) || []).length, 2);
  for (const f of ['lr_agente_guardar_prompt(text, text, text, text, uuid)', 'lr_agente_activar_prompt(text, integer)']) {
    assert.ok(sql.includes(`revoke all on function public.${f} from public, anon, authenticated`), f);
    assert.ok(sql.includes(`grant execute on function public.${f} to service_role`), f);
  }
  assert.match(sql, /using \(user_id = auth\.uid\(\) and tenant_id in \(select public\.lr_agente_mis_tenants\(\)\)\)/);
  assert.doesNotMatch(sql, /grant (insert|update|delete)[^;]*lr_agente_config_chats[^;]*authenticated/);
  assert.doesNotMatch(sql, /@limaretail\.com|jorgeluis/i);
  const ver = leer('../supabase/sql/380-verificacion.sql');
  for (const c of ['tabla_versiones', 'tabla_chats', 'una_sola_activa', 'versiones_cerradas', 'funciones_cerradas', 'chat_propio']) {
    assert.match(ver, new RegExp('as ' + c));
  }
});

test('admin-acciones: el prompt se lee, guarda y activa solo tras comprobar Super Admin, validando y dejando bitácora', () => {
  const f = leer('../supabase/functions/admin-acciones/index.ts');
  const iAdmin = f.indexOf('return responder({ error: "No autorizado." }, 403)');
  const iPrompt = f.indexOf('accion === "prompt_config_leer"');
  assert.ok(iAdmin > 0 && iPrompt > iAdmin, 'el chequeo de Super Admin va antes de cualquier acción del prompt');
  for (const a of ['prompt_config_leer', 'prompt_config_ver', 'prompt_config_guardar', 'prompt_config_activar']) {
    assert.ok(f.includes(`accion === "${a}"`), a);
  }
  assert.match(f, /validarPromptConfig\(prompt, modelo, notaVersion\)/);
  assert.match(f, /rpc\("lr_agente_guardar_prompt"/);
  assert.match(f, /rpc\("lr_agente_activar_prompt"/);
  assert.equal((f.match(/accion: "prompt_config_(guardar|activar)"/g) || []).length, 2, 'cada cambio queda en la bitácora');
  assert.match(f, /prompt_config_guardar[\s\S]{0,400}detalle: \{ clave: clavePrompt, version, modelo, largo: prompt\.length \}/, 'la bitácora no guarda el texto entero');
});

test('panel: sección en Super Admin, con textContent y las cuatro acciones; nada de innerHTML', () => {
  const html = leer('../index.html');
  const sec = html.slice(html.indexOf('<section class="admin-prompt"'), html.indexOf('</section>', html.indexOf('<section class="admin-prompt"')));
  for (const id of ['promptEstado', 'promptModelo', 'promptTexto', 'promptNota', 'promptGuardar', 'promptFabrica', 'promptVersiones']) {
    assert.ok(sec.includes(`id="${id}"`), id);
  }
  assert.ok(html.indexOf('id="adminPrompt"') > html.indexOf('id="vistaSuperAdmin"'), 'dentro de la vista Super Admin');
  const app = leer('../app.js');
  for (const a of ['prompt_config_leer', 'prompt_config_ver', 'prompt_config_guardar', 'prompt_config_activar']) {
    assert.ok(app.includes(`"${a}"`), a);
  }
  assert.doesNotMatch(app, /\.innerHTML\s*=/);
  assert.match(app, /cargarCupones\(\);\s*cargarPrompt\(\);/);
});
