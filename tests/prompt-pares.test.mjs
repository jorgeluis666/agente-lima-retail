import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const fuente = readFileSync(new URL("../supabase/functions/_shared/asistente.ts", import.meta.url), "utf8");

test("el prompt de comercio no deja que el agente corrija cantidades dichas antes", () => {
  assert.match(fuente, /no los repitas, no los corrijas ni te disculpes por ellos/);
  assert.match(fuente, /sigue la conversación sin mencionar cantidades/);
});

test("sigue prohibido decir cuántos pares hay", () => {
  assert.match(fuente, /Nunca digas cuántos pares o unidades hay/);
});
