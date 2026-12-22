import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");

test("el chat de instrucciones no se abre sin sesión ni deja un aviso pegado", () => {
  const i = app.indexOf("async function abrirAsistenteConfig()");
  const cuerpo = app.slice(i, app.indexOf("async function accionAsistenteConfig", i));
  assert.match(cuerpo, /db\.auth\.getSession\(\)/);
  assert.match(cuerpo, /if \(!sesionChat\?\.access_token\) return;/);
  assert.ok(cuerpo.indexOf("getSession") < cuerpo.indexOf("llamarConfigIA"), "primero se mira la sesión");
  assert.match(cuerpo, /acCargado = true;\s*notaAsistenteConfig\(""\);/);
});

test("al cargar la configuración se vuelve a abrir el paso de instrucciones", () => {
  assert.match(app, /if \(pasoActualConfig\(\) === "instrucciones"\) verPasoConfig\("instrucciones"\);/);
});
