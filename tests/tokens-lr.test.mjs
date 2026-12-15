// Tokens LR ponderados y botón de soporte. Lo que se comprueba es el texto de los archivos reales:
// la fórmula vive en el SQL, las funciones solo mandan tokens en crudo, y el botón no se dibuja sin
// un número.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const leer = (r) => readFileSync(new URL("../" + r, import.meta.url), "utf8");
const sql = leer("supabase/sql/130-tokens-lr.sql");
const uso = leer("supabase/functions/_shared/uso.ts");
const app = leer("app.js");
const html = leer("index.html");
const config = leer("lr-config.js");

test("la fórmula es entrada + caché escrita + 4 × salida, y vive en la base", () => {
  assert.match(sql, /select 4 \$peso\$/);
  assert.match(sql, /p_entrada[\s\S]*?\+[\s\S]*?p_cache_escribe[\s\S]*?\+[\s\S]*?lr_agente_peso_salida\(\)\s*\*[\s\S]*?p_salida/);
  assert.doesNotMatch(sql, /p_cache_lee|cache_read/, "la lectura de caché no cuenta");
});

test("el descuento es un solo UPDATE incremental y solo lo ejecuta el servidor", () => {
  assert.match(sql, /set tokens = tokens \+ v_tokens_lr/);
  assert.match(sql, /revoke all on function public\.lr_agente_descontar_tokens[\s\S]*?from public, anon, authenticated/);
  assert.match(sql, /grant execute on function public\.lr_agente_descontar_tokens[\s\S]*?to service_role/);
  assert.match(sql, /add column if not exists tokens_lr/);
});

test("uso.ts manda los tokens en crudo y no repite la fórmula", () => {
  assert.match(uso, /lr_agente_descontar_tokens/);
  assert.match(uso, /p_salida: entero\(usage\.output_tokens\)/);
  assert.doesNotMatch(uso.replace(/\/\/.*$/gm, ""), /\*\s*4|4\s*\*/, "el 4 solo está en el SQL");
  assert.doesNotMatch(uso, /lr_agente_anotar_consumo/, "ya no llama a la función vieja");
  assert.match(uso, /tokens_lr: tokensLr/);
});

test("el medidor del cliente habla de Tokens LR", () => {
  assert.match(html, /Capacidad de atención del mes/);
});

test("el botón de soporte solo se dibuja con un número, y sin innerHTML", () => {
  assert.match(config, /soporte:\s*\{\s*[\s\S]*?whatsapp:\s*"\d{8,15}"/, "el número va con código de país y solo dígitos");
  assert.match(html, /id="botonSoporte"[^>]*\bhidden\b/);
  assert.match(html, /id="botonSoporte"[^>]*rel="noopener noreferrer"/);
  assert.match(app, /numero\.length < 8 \|\| numero\.length > 15/);
  assert.match(app, /"https:\/\/wa\.me\/" \+ numero \+ "\?text=" \+ encodeURIComponent\(texto\)/);
  const sinComentarios = app.replace(/\/\/.*$/gm, "");
  assert.doesNotMatch(sinComentarios, /botonSoporte[^;]*innerHTML/);
});
