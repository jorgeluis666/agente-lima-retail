// El paso 3 del Home: el asistente de personalidad. Se comprueba que no tiene guardado propio, que
// cubre los campos de «Mejora tu Agente» y que el paso se da por hecho con el nombre del negocio.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const leer = (r) => readFileSync(new URL("../" + r, import.meta.url), "utf8");
const app = leer("app.js");
const html = leer("index.html");
const sinComentarios = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

test("el Home tiene tres pasos y el tercero es el asistente", () => {
  assert.match(html, /id="pasoPlan"/);
  assert.match(html, /id="pasoNumero"/);
  assert.match(html, /id="pasoPersonalidad"/);
  assert.match(html, /<span class="act-numero">3<\/span>/);
  assert.equal((html.match(/class="asist-pantalla[ "]/g) || []).length, 8);
});

test("cada campo de «Mejora tu Agente» tiene su pregunta en el asistente", () => {
  const pares = {
    cfgNegocioNombre: "asNegocio", cfgNegocioServicios: "asServicios", cfgAsesorNombre: "asAsesor",
    cfgTono: "asTono", cfgSaludo: "asSaludo", cfgCitaNombre: "asCitaNombre", cfgMotivoReunion: "asMotivo",
    cfgDuracion: "asDuracion", cfgAnticipacion: "asAnticipacion", cfgTopeDia: "asTope",
    cfgFeriados: "asFeriados", cfgSiempre: "asSiempre", cfgNunca: "asNunca", cfgDerivarSi: "asDerivar",
    cfgRespuestaSegura: "asSegura", cfgBotActivo: "asActivo",
  };
  for (const [mejora, asistente] of Object.entries(pares)) {
    assert.ok(html.includes(`id="${mejora}"`), mejora);
    assert.ok(html.includes(`id="${asistente}"`), asistente);
    assert.ok(app.includes(`$("${mejora}")`) && app.includes(`$("${asistente}")`), `${mejora} ↔ ${asistente}`);
  }
  assert.match(html, /id="asDias"/);   // el horario
  assert.match(app, /asCriterios/);    // las preguntas frecuentes
});

test("el asistente no escribe en la base por su cuenta: usa el guardado de Mejora", () => {
  const trozo = app.slice(app.indexOf("async function terminarAsistente"),
    app.indexOf("$(\"asSiguiente\").addEventListener"));
  assert.match(trozo, /copiarDelAsistente\(\)/);
  assert.match(trozo, /guardarConfigCompleta\(\)/);
  const asistente = sinComentarios(app.slice(app.indexOf("const ASIST_TOTAL"), app.indexOf("// ── Agenda: la cuenta de Google")));
  assert.doesNotMatch(asistente, /\.(insert|update|delete|upsert)\(/, "el asistente no escribe: lo hace guardarConfigCompleta");
  // y el botón Guardar de Mejora usa la misma función
  assert.match(app, /await guardarConfigCompleta\(\);\s*notaConfig\("Guardado\."/);
});

test("el paso 3 se da por hecho con el nombre del negocio y se habilita con el plan", () => {
  assert.match(app, /select\("negocio_nombre"\)/);
  assert.match(app, /\$\("activacion"\)\.hidden = planActivo && conNumero && personalidadHecha/);
  assert.match(app, /\$\("asistente"\)\.inert = !planActivo/);
});

test("el asistente no usa innerHTML y la primera pantalla exige el nombre", () => {
  assert.doesNotMatch(sinComentarios(app), /innerHTML/);
  assert.match(app, /asistPaso === 1 && !\$\("asNegocio"\)\.value\.trim\(\)/);
});

test("las opciones de tono salen de lr-config.js", () => {
  const config = leer("lr-config.js");
  assert.match(config, /window\.LR_AGENTE_ASISTENTE\s*=\s*\{\s*tonos:/);
  assert.match(app, /window\.LR_AGENTE_ASISTENTE/);
});

test("los tres pasos van en una fila y solo se ve el que toca", () => {
  assert.match(html, /<ol class="act-pasos" id="actPasos">/);
  for (const k of ["plan", "numero", "personalidad"]) assert.ok(html.includes(`data-act="${k}"`), k);
  assert.match(app, /function ponerPasosActivacion\(planActivo, conNumero\)/);
  assert.match(app, /\$\(paso\[k\]\.seccion\)\.hidden = k !== ahora/);
  // un paso hecho no se vuelve a abrir, y los que dependen del plan no se abren sin él
  assert.match(app, /b\.disabled = paso\[k\]\.hecho \|\| paso\[k\]\.bloqueado/);
  assert.match(app, /bloqueado: !planActivo/);
});

test("la franja de aviso no deja la página más alta que la ventana", () => {
  const css = leer("estilos.css");
  assert.match(app, /setProperty\("--franja"/);
  assert.match(css, /\.disposicion \{ min-height: calc\(100vh - var\(--franja, 0px\)\); \}/);
});

test("la sesión se guarda con una clave propia y con sessionStorage de respaldo", () => {
  assert.match(app, /const CLAVE_SESION = "lr_agente_s"/);
  assert.match(app, /storageKey: CLAVE_SESION/);
  assert.doesNotMatch(CLAVE_DE(app), /auth|token|sb-/, "la clave no se parece a lo que bloquean las extensiones");
  // la franja solo sale tras fallar localStorage Y sessionStorage
  const set = app.slice(app.indexOf("setItem(k, v) {"), app.indexOf("removeItem(k) {"));
  assert.ok(set.indexOf("window.localStorage") < set.indexOf("window.sessionStorage"));
  assert.ok(set.indexOf("window.sessionStorage") < set.indexOf("avisarAlmacenBloqueado"));
});
function CLAVE_DE(src) { return src.match(/const CLAVE_SESION = "([^"]+)"/)?.[1] ?? ""; }
