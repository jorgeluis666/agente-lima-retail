// Grabar la nota de voz desde el panel (nota-de-voz.js): el navegador graba WebM y WhatsApp solo acepta
// Ogg con Opus, así que se reempaqueta sin recodificar. Aquí se arma un WebM a mano, como lo escribe
// Chrome (Segment y Cluster de tamaño desconocido), y se comprueba que el Ogg que sale es válido.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { webmAOgg, crcOgg, muestrasDePaquete } = createRequire(import.meta.url)('../nota-de-voz.js');
const leer = (r) => readFileSync(new URL('../' + r, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

// ── un WebM mínimo ──────────────────────────────────────────────────────────
const el = (id, cuerpo, desconocido = false) => {
  const idb = []; let v = id; while (v > 0) { idb.unshift(v & 255); v = Math.floor(v / 256); }
  const tam = desconocido ? [0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]
    : cuerpo.length < 127 ? [0x80 | cuerpo.length] : [0x40 | (cuerpo.length >> 8), cuerpo.length & 255];
  return [...idb, ...tam, ...cuerpo];
};
const cabezaOpus = [0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64, 1, 1, 0x38, 0x01, 0x80, 0xbb, 0, 0, 0, 0, 0];
const paquete = (n, largo) => Uint8Array.from([0x78, ...Array.from({ length: largo }, (_, i) => (n * 7 + i) & 255)]); // TOC 0x78: 20 ms
const bloque = (p, t) => el(0xa3, [0x81, t >> 8, t & 255, 0x80, ...p]);

function webm(paquetes, conCodecPrivate = true) {
  const pista = el(0xae, [...el(0xd7, [1]), ...(conCodecPrivate ? el(0x63a2, cabezaOpus) : [])]);
  const cluster = el(0x1f43b675, [...el(0xe7, [0]), ...paquetes.flatMap((p, i) => bloque(p, i * 20))], true);
  return Uint8Array.from([
    ...el(0x1a45dfa3, el(0x4282, [0x77, 0x65, 0x62, 0x6d])),
    ...el(0x18538067, [...el(0x1654ae6b, pista), ...cluster], true),
  ]);
}

// Lee un Ogg y devuelve sus páginas ya comprobadas.
function paginas(b) {
  const salida = []; let i = 0;
  while (i < b.length) {
    assert.equal(String.fromCharCode(...b.slice(i, i + 4)), 'OggS', 'cada página empieza por OggS');
    const v = new DataView(b.buffer, b.byteOffset + i);
    const nseg = b[i + 26]; const segs = [...b.slice(i + 27, i + 27 + nseg)];
    const cuerpo = segs.reduce((a, x) => a + x, 0);
    const largo = 27 + nseg + cuerpo;
    const copia = b.slice(i, i + largo);
    const crc = new DataView(copia.buffer).getUint32(22, true);
    new DataView(copia.buffer).setUint32(22, 0, true);
    assert.equal(crcOgg(copia), crc, 'el CRC de la página coincide');
    // se reparten los paquetes según el lacing
    const paq = []; let pos = i + 27 + nseg; let acum = 0;
    for (const s of segs) { acum += s; if (s < 255) { paq.push(b.slice(pos, pos + acum)); pos += acum; acum = 0; } }
    salida.push({ banderas: b[i + 5], granule: v.getUint32(6, true) + v.getUint32(10, true) * 4294967296, secuencia: v.getUint32(18, true), paq });
    i += largo;
  }
  return salida;
}

test('el Ogg que sale es válido y lleva los mismos paquetes, sin tocarlos', () => {
  const originales = Array.from({ length: 60 }, (_, n) => paquete(n, 20 + (n % 5) * 70)); // algunos pasan de 255
  const { bytes, muestras, paquetes } = webmAOgg(webm(originales));
  assert.equal(paquetes, 60);
  assert.equal(muestras, 60 * 960);
  const ps = paginas(bytes);
  assert.equal(ps[0].banderas, 0x02, 'la primera página es BOS');
  assert.equal(String.fromCharCode(...ps[0].paq[0].slice(0, 8)), 'OpusHead');
  assert.equal(String.fromCharCode(...ps[1].paq[0].slice(0, 8)), 'OpusTags');
  assert.equal(ps.at(-1).banderas & 0x04, 0x04, 'la última es EOS');
  ps.forEach((p, k) => assert.equal(p.secuencia, k, 'secuencia seguida'));
  const audio = ps.slice(2).flatMap((p) => p.paq);
  assert.equal(audio.length, 60);
  audio.forEach((p, k) => assert.deepEqual([...p], [...originales[k]], 'paquete ' + k + ' intacto'));
  assert.equal(ps.at(-1).granule, 60 * 960, 'la posición final suma la duración de todos');
  assert.ok(ps.slice(2).every((p, k, a) => k === 0 || p.granule > a[k - 1].granule), 'las posiciones crecen');
});

test('reconoce el OpusHead aunque la pista no lo traiga, y WhatsApp lo ve como Ogg con Opus', () => {
  const { bytes } = webmAOgg(webm([paquete(1, 30), paquete(2, 30)], false));
  const cabeza = String.fromCharCode(...bytes.slice(0, 128));
  assert.ok(cabeza.startsWith('OggS') && cabeza.includes('OpusHead'));
  assert.equal(bytes[28 + 9], 1, 'un canal por defecto');
});

test('un WebM sin audio o con lacing se rechaza con un motivo, no se manda a medias', () => {
  assert.throws(() => webmAOgg(webm([])), /no tiene audio/);
  const conLacing = Uint8Array.from([...el(0x18538067, el(0x1f43b675, el(0xa3, [0x81, 0, 0, 0x02, 1, 2, 3])), true)]);
  assert.throws(() => webmAOgg(conLacing), /lacing/);
});

test('la duración de un paquete sale de su primer byte', () => {
  assert.equal(muestrasDePaquete(Uint8Array.of(0x78, 1)), 960);   // híbrido 20 ms, una trama
  assert.equal(muestrasDePaquete(Uint8Array.of(0xfc, 1)), 960);   // CELT 20 ms
  assert.equal(muestrasDePaquete(Uint8Array.of(0x79, 1, 2)), 1920); // dos tramas iguales
  assert.equal(muestrasDePaquete(Uint8Array.of(0x7b, 3)), 2880);  // código 3: tres tramas
});

test('el panel graba, convierte y sube con textContent, y el micrófono solo se pide al pulsar', () => {
  const app = leer('app.js'); const html = leer('index.html');
  assert.match(html, /<script src="nota-de-voz\.js\?v=\d+"><\/script>\s*<script src="app\.js\?v=\d+"><\/script>/, 'el conversor carga antes que app.js');
  const i = app.indexOf('function formatoDeGrabacion()');
  assert.ok(i > 0);
  assert.match(app, /\["audio\/ogg;codecs=opus", "audio\/webm;codecs=opus", "audio\/mp4"\]/);
  assert.match(app, /window\.NotaDeVoz\.webmAOgg\(crudo\)/);
  assert.match(app, /async function subirAudio\(caja, nota, cuerpo, mime, extension, nombre\)/);
  assert.match(app, /!navigator\.mediaDevices\?\.getUserMedia\) return null/, 'el soporte se pregunta sin abrir el micrófono');
  assert.equal((app.match(/getUserMedia\(/g) || []).length, 1, 'el micrófono se abre en una sola parte: al pulsar «Grabar»');
  assert.ok(app.indexOf('grabar.addEventListener("click"') < app.lastIndexOf('getUserMedia({audio: true})'), 'solo dentro del clic');
  assert.match(app, /const TOPE_GRABACION_S = 120/);
  assert.ok(!/\.innerHTML\s*=/.test(app));
  // el tope de 4 MB y la ruta del negocio siguen siendo los de siempre, también para lo grabado
  const s = app.indexOf('async function subirAudio'); const cuerpo = app.slice(s, app.indexOf('\n  }\n', s));
  assert.match(cuerpo, /cuerpo\.size > TOPE_AUDIO/);
  assert.match(cuerpo, /cuenta\.tenant_id \+ "\/" \+ \(caja\.dataset\.carpeta \|\| "temas"\) \+ "\//);
});