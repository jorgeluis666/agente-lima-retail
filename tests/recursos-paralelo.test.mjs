import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const web = readFileSync(new URL("../supabase/functions/webhook-whatsapp/index.ts", import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("el material de apoyo se pide a la vez que las lecturas del negocio, no en fila antes del modelo", () => {
  assert.match(web, /import \{ contextoDe \} from "\.\.\/_shared\/recursos\.ts";/);
  const lecturas = web.indexOf("const lecturasP = atiende");
  const arranque = web.indexOf('const contextoWaP = atiende ? contextoDe("whatsapp") : null;');
  const permiso = web.indexOf("abrirAtencion(cliente, entrante.waId)");
  assert.ok(lecturas > 0 && arranque > lecturas, "arranca junto a las lecturas");
  assert.ok(arranque < permiso, "arranca antes de esperar el permiso del plan");
});

test("se espera ya resuelto justo antes de responder, y el asistente conserva su respaldo", () => {
  const espera = web.indexOf("if (contextoWaP) ctx.contextoWa = await contextoWaP;");
  const responder = web.indexOf("const resultado = await responder(ctx, previos);");
  assert.ok(espera > 0 && espera < responder);
  const asistente = readFileSync(new URL("../supabase/functions/_shared/asistente.ts", import.meta.url), "utf8");
  assert.match(asistente, /ctx\.contextoWa \?\?= await contextoDe\("whatsapp"\)/);
});
