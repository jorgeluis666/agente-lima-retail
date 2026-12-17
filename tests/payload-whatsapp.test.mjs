import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildWhatsAppPayload as armar, LIMITES } from '../supabase/functions/_compartido/payloadwa.js';

const leer = (r) => readFileSync(new URL('../' + r, import.meta.url), 'utf8');
const ops = (n, largo = 'x'.repeat(60)) => Array.from({ length: n }, (_, i) => ({
  id: `foto_p${i}`, titulo: `Ver Hoka Clifton modelo ${i} ${largo}`, descripcion: `S/ 480.00 ${largo} ${largo}`,
}));

test('sin opciones, con botones apagados o con tipo «texto»: sale texto plano', () => {
  assert.equal(armar('5', { mensaje: 'Hola' }, {}).payload.type, 'text');
  assert.equal(armar('5', { mensaje: 'Hola', opciones: ops(2) }, { botones_automaticos: false }).payload.type, 'text');
  assert.equal(armar('5', { mensaje: 'Hola', opciones: ops(2), tipo_sugerido: 'texto' }, {}).payload.type, 'text');
  assert.equal(armar('5', null, {}).tipo, 'texto');
});

test('1 a 3 opciones: botones; con dos y «Ver ambos» encendido, un tercer botón foto_ambos', () => {
  const uno = armar('5', { mensaje: 'x', opciones: ops(1) }, {});
  assert.equal(uno.payload.interactive.type, 'button');
  assert.equal(uno.payload.interactive.action.buttons.length, 1);
  const dos = armar('5', { mensaje: 'x', opciones: ops(2) }, {});
  const botones = dos.payload.interactive.action.buttons;
  assert.equal(botones.length, 3);
  assert.deepEqual(botones[2].reply, { id: 'foto_ambos', title: 'Ver ambos' });
  assert.equal(armar('5', { mensaje: 'x', opciones: ops(2) }, { boton_ver_ambos: false }).payload.interactive.action.buttons.length, 2);
  assert.equal(armar('5', { mensaje: 'x', opciones: ops(3) }, {}).payload.interactive.action.buttons.length, 3);
  // «Ver ambos» solo tiene sentido con opciones de foto.
  const otras = [{ id: 'talla_38', titulo: '38' }, { id: 'talla_39', titulo: '39' }];
  assert.equal(armar('5', { mensaje: 'x', opciones: otras }, {}).payload.interactive.action.buttons.length, 2);
});

test('límites de Meta: títulos de 20 en botones, 24 y 72 en listas, máximo 3 botones y 10 filas', () => {
  for (const n of [1, 2, 3]) {
    for (const b of armar('5', { mensaje: 'x', opciones: ops(n) }, {}).payload.interactive.action.buttons) {
      assert.ok(b.reply.title.length <= LIMITES.tituloBoton, b.reply.title);
    }
  }
  const lista = armar('5', { mensaje: 'x', opciones: ops(4) }, {});
  assert.equal(lista.tipo, 'lista');
  const filas = lista.payload.interactive.action.sections[0].rows;
  assert.equal(filas.length, 4);
  for (const f of filas) { assert.ok(f.title.length <= 24); assert.ok(f.description.length <= 72); }
  assert.equal(lista.payload.interactive.action.button, 'Ver opciones');
  assert.equal(armar('5', { mensaje: 'x', opciones: ops(15) }, {}).payload.interactive.action.sections[0].rows.length, 10);
});

test('ids únicos y títulos únicos aunque se repitan o se recorten igual', () => {
  const repetidas = [
    { id: 'foto_a', titulo: 'Ver Hoka Clifton 10 Azul Marino' }, { id: 'foto_a', titulo: 'otra' },
    { id: 'foto_b', titulo: 'Ver Hoka Clifton 10 Azul Rojo' }, { id: 'foto_c', titulo: '' },
  ];
  const r = armar('5', { mensaje: 'x', opciones: repetidas }, {});
  const ids = r.payload.interactive.action.buttons.map((b) => b.reply.id);
  const titulos = r.payload.interactive.action.buttons.map((b) => b.reply.title.toLowerCase());
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(new Set(titulos).size, titulos.length);
  assert.ok(!ids.includes('foto_c'));
});

test('el umbral de lista se respeta: con umbral 2, dos opciones van en lista', () => {
  assert.equal(armar('5', { mensaje: 'x', opciones: ops(2) }, { umbral_lista: 2 }).tipo, 'lista');
  assert.equal(armar('5', { mensaje: 'x', opciones: ops(3) }, { umbral_lista: 6 }).tipo, 'botones');
  assert.equal(armar('5', { mensaje: 'x', opciones: ops(5) }, { umbral_lista: 8 }).tipo, 'lista'); // más de 3 nunca son botones
});

test('CTA: link de pago como botón «Pagar ahora»; apagado o con URL no válida, el link va en el texto o no va', () => {
  const r = armar('5', { mensaje: 'Total S/ 480', url_cta: { texto: 'Pagar ahora y más', url: 'https://mpago.la/abc' } }, {});
  assert.equal(r.tipo, 'cta');
  assert.equal(r.payload.interactive.type, 'cta_url');
  assert.ok(r.payload.interactive.action.parameters.display_text.length <= 20);
  const apagado = armar('5', { mensaje: 'Total', url_cta: { url: 'https://mpago.la/abc' } }, { botones_automaticos: false });
  assert.equal(apagado.tipo, 'texto');
  assert.match(apagado.payload.text.body, /https:\/\/mpago\.la\/abc/);
  assert.equal(armar('5', { mensaje: 'x', url_cta: { url: 'http://inseguro.com' } }, {}).tipo, 'texto');
});

test('un cuerpo de más de 1024 caracteres sale como texto, sin recortarlo', () => {
  const largo = 'a'.repeat(1100);
  const r = armar('5', { mensaje: largo, opciones: ops(2) }, {});
  assert.equal(r.tipo, 'texto');
  assert.equal(r.payload.text.body.length, 1100);
});

test('el webhook lee el id del botón y el atajo lo atiende antes del modelo', () => {
  const w = leer('supabase/functions/_shared/whatsapp.ts');
  assert.match(w, /button_reply\?\.id \|\| m\.interactive\?\.list_reply\?\.id/);
  assert.match(w, /export async function enviarPayload/);
  const a = leer('supabase/functions/_shared/atajo.ts');
  assert.match(a, /botonId === "foto_ambos"/);
  assert.match(a, /botonId\.slice\(5\)/);
  const i = leer('supabase/functions/webhook-whatsapp/index.ts');
  assert.ok(i.indexOf('atajoDeFotos(') < i.indexOf('await responder(ctx'));
  assert.match(i, /url_cta: \{ texto: "Pagar ahora"/);
});

test('SQL 280: umbral de lista y botón «Ver ambos»', () => {
  const sql = leer('supabase/sql/280-botones-listas.sql');
  assert.ok(sql.includes('umbral_lista integer not null default 4'));
  assert.ok(sql.includes('boton_ver_ambos boolean not null default true'));
  const d = leer('supabase/functions/_shared/datos.ts');
  assert.match(d, /boton_ver_ambos: fila\.boton_ver_ambos !== false/);
});

test('Mejora tu Agente: pasos de velocidad y diagnóstico, controles guardados y diagnóstico sin contenido de mensajes', () => {
  const h = leer('index.html');
  for (const id of ['cfgUsarBotones', 'cfgUmbralLista', 'cfgVerAmbos', 'cfgVentana', 'cfgAccionSi', 'diagFiltros', 'diagLista']) {
    assert.ok(h.includes(`id="${id}"`), id);
  }
  assert.match(h, /min="4" max="12"/);
  assert.match(h, /data-diag="repeticion"[^>]*>Loop \/ Repetición/);
  assert.match(h, /data-diag="lenta"[^>]*>Respuesta lenta/);
  for (const v of ['fotos', 'botones', 'preguntar']) assert.ok(h.includes(`<option value="${v}"`), v);
  const a = leer('app.js');
  assert.match(a, /if \(velocidadDisponible\(\)\) Object\.assign\(campos, leerVelocidad\(\)\)/);
  assert.match(a, /db\.rpc\("lr_agente_mis_respuestas"/);
  assert.match(a, /ventana_historial: Math\.min\(12, Math\.max\(4,/);
  const sql = leer('supabase/sql/290-diagnostico-respuestas.sql');
  assert.match(sql, /security definer/);
  assert.match(sql, /m\.user_id = auth\.uid\(\) and m\.tenant_id = p_tenant/);
  assert.ok(!/texto|contenido/.test(sql.split('jsonb_build_object')[1].split(') as f')[0]), 'no devuelve mensajes');
});

test('reglas duras: el envío, el abono y el «gratis» que el dueño escribió en el producto no frenan el cierre', () => {
  const a = leer('supabase/functions/_shared/asistente.ts');
  assert.match(a, /p\.condiciones_entrega, p\.descripcion, p\.datos_registrados/);
  assert.match(a, /for \(const n of datosDeProductos\.match\(\/\\d\[\\d\.,\]\*\/g\) \?\? \[\]\) permitidos\.add\(enteroDe\(n\)\)/);
  assert.match(a, /const gratisEnDatos = \/gratis\/\.test\(base \+ " " \+ datosDeProductos\)/);
});

test('Mis Productos: la zona del asistente de carga se pliega con productos y se abre con la barra', () => {
  const h = leer('index.html');
  assert.match(h, /id="prodCargaBarra" hidden/);
  assert.match(h, /id="prodCargaToggle"[^>]*aria-expanded="false"[^>]*aria-controls="prodArriba"/);
  assert.match(h, /class="prod-arriba" id="prodArriba"/);
  const a = leer('app.js');
  assert.match(a, /const abierta = !hayProductos \|\| \(cargaAbierta \?\? enCurso\)/);
  assert.match(a, /\$\("prodArriba"\)\.hidden = !abierta/);
  assert.ok(a.indexOf('ponerZonaCarga();\n    if (!cola.length)') > 0 || /ponerZonaCarga\(\);\r?\n\s+if \(!cola\.length\)/.test(a));
  assert.match(leer('estilos.css'), /\.prod-arriba\[hidden\] \{ display: none; \}/);
});
