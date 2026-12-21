// Catálogo en carrusel de WhatsApp y búsqueda que no deja al cliente sin ver lo que hay.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { armarCarrusel } from '../supabase/functions/_compartido/payloadwa.js';

const leer = (r) => readFileSync(new URL(r, import.meta.url), 'utf8');
const t = (n, extra = {}) => ({ id: `id-${n}`, nombre: `Modelo ${n}`, precio: 'S/ 399.00', url: `https://ejemplo.test/${n}.jpg`, ...extra });

test('armarCarrusel: de 2 a 10 tarjetas con foto por enlace, texto y botón «Me interesa»', () => {
  const p = armarCarrusel('51999999999', 'Mira lo que tenemos', [t(1), t(2), t(3)]);
  assert.equal(p.interactive.type, 'carousel');
  assert.equal(p.interactive.body.text, 'Mira lo que tenemos');
  const c = p.interactive.action.cards;
  assert.equal(c.length, 3);
  assert.deepEqual(c.map((x) => x.card_index), [0, 1, 2]);
  assert.equal(c[0].header.type, 'image');
  assert.equal(c[0].header.image.link, 'https://ejemplo.test/1.jpg');
  assert.equal(c[0].body.text, 'Modelo 1\nS/ 399.00');
  assert.deepEqual(c[0].action.buttons[0], { type: 'quick_reply', quick_reply: { id: 'elijo_id-1', title: 'Me interesa' } });
});

test('armarCarrusel: límites de Meta (máximo 10, cuerpo de 1024, tarjeta de 160) y casos sin carrusel', () => {
  const doce = Array.from({ length: 12 }, (_, i) => t(i));
  assert.equal(armarCarrusel('5', 'ok', doce).interactive.action.cards.length, 10);
  assert.equal(armarCarrusel('5', 'ok', [t(1)]), null, 'con una sola tarjeta no hay carrusel');
  assert.equal(armarCarrusel('5', 'x'.repeat(1025), [t(1), t(2)]), null, 'cuerpo demasiado largo');
  assert.equal(armarCarrusel('5', '', [t(1), t(2)]), null);
  assert.equal(armarCarrusel('5', 'ok', [t(1), t(2, { url: 'http://sin-https.test/a.jpg' })]), null, 'sin foto válida de la segunda queda una sola');
  const largo = armarCarrusel('5', 'ok', [t(1, { nombre: 'N'.repeat(300) }), t(2)]);
  assert.ok(largo.interactive.action.cards[0].body.text.length <= 160);
});

test('el webhook manda el carrusel cuando la respuesta nombra 2 o más modelos, y cae a lo de siempre si falla', () => {
  const w = leer('../supabase/functions/webhook-whatsapp/index.ts');
  assert.match(w, /modelosOfrecidos\(resultado\.texto, vistosTurno, 10\)/);
  assert.match(w, /nombrados\.length >= 2/);
  assert.match(w, /!ctx\.fotosEnviadas && config\.usar_botones/);
  assert.match(w, /\} else if \(armado\.tipo !== "texto"\) \{/, 'el respaldo sigue siendo la lista o el texto');
  assert.match(w, /\/\^elijo_\/\.test\(entrante\.botonId\)/);
  const c = leer('../supabase/functions/_shared/carrusel.ts');
  assert.match(c, /createSignedUrl\(ruta, SEGUNDOS_DEL_ENLACE\)/);
  assert.match(c, /startsWith\(cliente\.tenantId \+ "\/"\)/, 'solo fotos del propio negocio');
});

test('buscar_productos: ver el catálogo, «zapatillas» y «para correr» ya no terminan en «no hay coincidencias»', () => {
  const c = leer('../supabase/functions/_shared/comercio.ts');
  assert.match(c, /entrada\.ver_catalogo === true/);
  assert.match(c, /PIDE_CORRER\.test\(normalizar\(consulta\)\)/);
  assert.match(c, /filtros\.uso = "deportiva"/);
  assert.match(c, /"zapatillas"/);
  assert.match(c, /const limite = verTodo \? 10 : ctx\.config\.catalogo_limite/);
  const a = leer('../supabase/functions/_shared/asistente.ts');
  assert.match(a, /ver_catalogo: \{ type: "boolean"/);
});
