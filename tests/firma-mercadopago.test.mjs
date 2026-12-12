// Lo que no se puede probar contra Mercado Pago se prueba aquí: que el manifest se arma como lo
// arma su SDK oficial, que una firma manipulada no pasa, y que cada plan lleva a sus topes.
//
// Importa el MISMO archivo que corre en producción —supabase/functions/webhook-mercadopago/firma.js—,
// no una copia. Una prueba contra una copia dice que la copia está bien.
//
// Lo que esto NO prueba, y conviene tenerlo claro: no hay aquí una firma real de Mercado Pago. Si
// su plantilla fuera distinta de la del SDK, estas pruebas pasarían igual y el webhook rechazaría
// todo. Eso solo lo dice el primer pago de verdad, y por eso el motivo del rechazo se registra.

import test from "node:test";
import assert from "node:assert/strict";
import {createHmac} from "node:crypto";

import {
  armarManifest,
  leerCabeceraFirma,
  firmaValida,
} from "../supabase/functions/webhook-mercadopago/firma.js";
import {
  planDe,
  activaSegunEstado,
  vigenteHasta,
  PLANES,
  PLANES_VIEJOS_DE_MERCADOPAGO,
} from "../supabase/functions/_compartido/planes.js";

const SECRETO = "un-secreto-de-prueba";
const firmar = (mensaje) => createHmac("sha256", SECRETO).update(mensaje).digest("hex");

test("el manifest se arma como en el SDK oficial de Mercado Pago", () => {
  assert.equal(
    armarManifest({dataId: "123", requestId: "abc", ts: "1704908010"}),
    "id:123;request-id:abc;ts:1704908010;",
  );

  // El detalle que uno inventaría mal: el trozo vacío se omite entero, no queda `request-id:;`.
  assert.equal(
    armarManifest({dataId: "123", requestId: "", ts: "1704908010"}),
    "id:123;ts:1704908010;",
  );
  assert.equal(armarManifest({dataId: "", requestId: "", ts: "17"}), "ts:17;");

  // Y termina en punto y coma. Sin él, el hash no coincide con ninguno.
  assert.ok(armarManifest({dataId: "x", requestId: "y", ts: "1"}).endsWith(";"));
});

test("la cabecera x-signature se lee con espacios, en mayúsculas y en cualquier orden", () => {
  assert.deepEqual(leerCabeceraFirma("ts=1704908010,v1=abc"), {ts: "1704908010", v1: "abc"});
  assert.deepEqual(leerCabeceraFirma(" TS = 1704908010 , V1 = abc "), {ts: "1704908010", v1: "abc"});
  assert.deepEqual(leerCabeceraFirma("v1=abc,ts=1704908010"), {ts: "1704908010", v1: "abc"});

  // Lo que no se entiende se rechaza en vez de medio aceptarse.
  assert.equal(leerCabeceraFirma(""), null);
  assert.equal(leerCabeceraFirma(null), null);
  assert.equal(leerCabeceraFirma("ts=1704908010"), null, "sin v1 no hay firma que comprobar");
  assert.equal(leerCabeceraFirma("v1=abc"), null, "sin ts tampoco");
  assert.equal(leerCabeceraFirma("ts=ayer,v1=abc"), null, "un ts que no es número no es un ts");
});

test("una firma correcta pasa", async () => {
  const ts = String(Math.floor(Date.now() / 1000));
  const v1 = firmar(armarManifest({dataId: "999", requestId: "pedido-1", ts}));
  const r = await firmaValida({
    cabeceraFirma: `ts=${ts},v1=${v1}`,
    requestId: "pedido-1",
    dataId: "999",
    secreto: SECRETO,
  });
  assert.equal(r.ok, true, r.porque);
});

test("no pasa nada que se le parezca", async () => {
  const ts = String(Math.floor(Date.now() / 1000));
  const manifest = armarManifest({dataId: "999", requestId: "pedido-1", ts});
  const v1 = firmar(manifest);
  const base = {cabeceraFirma: `ts=${ts},v1=${v1}`, requestId: "pedido-1", dataId: "999", secreto: SECRETO};

  const casos = [
    ["otro secreto", {...base, secreto: "otro"}],
    // Este es el que importa: cambiar el id y dejar la firma buena activaría la suscripción de otro.
    ["otro data.id con la misma firma", {...base, dataId: "1000"}],
    ["otro request-id", {...base, requestId: "pedido-2"}],
    ["un hash cambiado", {...base, cabeceraFirma: `ts=${ts},v1=${"0".repeat(64)}`}],
    ["sin cabecera", {...base, cabeceraFirma: null}],
    ["sin secreto configurado", {...base, secreto: ""}],
  ];

  for (const [nombre, entrada] of casos) {
    const r = await firmaValida(entrada);
    assert.equal(r.ok, false, `debería rechazar: ${nombre}`);
    assert.ok(r.porque, `y decir por qué: ${nombre}`);
  }
});

test("una firma auténtica pero vieja no sirve para reenviarla", async () => {
  const hace = String(Math.floor(Date.now() / 1000) - 3600);
  const v1 = firmar(armarManifest({dataId: "999", requestId: "p", ts: hace}));
  const entrada = {cabeceraFirma: `ts=${hace},v1=${v1}`, requestId: "p", dataId: "999", secreto: SECRETO};

  const r = await firmaValida(entrada);
  assert.equal(r.ok, false, "una notificación de hace una hora no debería valer");

  // Y la razón del rechazo es la fecha, no el hash: si fuera el hash, el manifest estaría mal.
  assert.match(r.porque, /tiempo/);

  // La misma firma, mirada a su hora, sí vale. Esto separa «caducada» de «mal construida».
  const aSuHora = await firmaValida({...entrada, ahoraMs: Number(hace) * 1000});
  assert.equal(aSuHora.ok, true, aSuHora.porque);
});

test("cada identificador de Mercado Pago lleva a su plan y a sus topes", () => {
  // Los tres enlaces `mpago.la` viejos siguen vivos y sus suscripciones son las únicas que traen
  // `preapproval_plan_id`. Mientras alguien pueda tener uno guardado, esto tiene que seguir
  // traduciéndolos.
  assert.deepEqual(planDe("8aa493e559154fc4a3d1fb8f7d81a801"),
    {clave: "emprendedor", precio: 139, moneda: "PEN", limite_leads: 150, limite_tokens: 3000000});
  assert.deepEqual(planDe("ebe244dcf7c3473782ddd8fe4d59d28c"),
    {clave: "negocio", precio: 249, moneda: "PEN", limite_leads: 500, limite_tokens: 10000000});
  assert.deepEqual(planDe("cb545f547cec4fba805875d87cbc2a01"),
    {clave: "escala", precio: 499, moneda: "PEN", limite_leads: 1500, limite_tokens: 30000000});

  // Un plan que no conocemos devuelve null y NO un plan por defecto: activar el más barato «por si
  // acaso» le daría servicio a quien pagó otra cosa, y al revés sería regalar el caro.
  assert.equal(planDe("no-existe"), null);
  assert.equal(planDe(""), null);
  assert.equal(planDe(undefined), null);
});

test("los tres identificadores son distintos entre sí", () => {
  // Un copiar y pegar mal haría que dos planes apunten al mismo sitio, y el cliente pagaría 499
  // para recibir los topes de 139 sin que nada diera error.
  const ids = Object.keys(PLANES_VIEJOS_DE_MERCADOPAGO);
  assert.equal(new Set(ids).size, 3);
  assert.equal(new Set(Object.values(PLANES_VIEJOS_DE_MERCADOPAGO)).size, 3);
  assert.equal(new Set(Object.values(PLANES).map((p) => p.clave)).size, 3);

  // Y cada uno apunta a un plan que existe. Un identificador que lleve a una clave mal escrita
  // devolvería null, o sea «plan desconocido», o sea un cobro que no activa nada.
  for (const clave of Object.values(PLANES_VIEJOS_DE_MERCADOPAGO)) {
    assert.ok(PLANES[clave], `el plan viejo apunta a «${clave}», que no está en PLANES`);
  }
});

test("solo 'authorized' activa un plan", () => {
  assert.equal(activaSegunEstado("authorized"), true);
  // `pending` es una suscripción creada y todavía no pagada. Si activara, bastaría con empezar a
  // suscribirse y abandonar para tener el producto gratis.
  for (const estado of ["pending", "paused", "cancelled", "", undefined, "AUTHORIZED"]) {
    assert.equal(activaSegunEstado(estado), false, `${estado} no debería activar`);
  }
});

test("la vigencia son treinta días desde el cobro", () => {
  const desde = Date.UTC(2026, 0, 1, 12, 0, 0);
  assert.equal(vigenteHasta(desde), "2026-01-31T12:00:00.000Z");

  // Y siempre cae en el futuro. Una vigencia en el pasado deja al cliente sin servicio en el
  // mismo momento en que paga, y la app lo trataría como plan vencido sin que nada diera error.
  assert.ok(new Date(vigenteHasta()).getTime() > Date.now());
});
