import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ubicacionDe, documentosDe, rutaDeDocumentoValida, esPdf, nombreDeArchivo, MAX_DOCUMENTOS } from '../supabase/functions/_compartido/ubidoc.js';
import { bloqueDeFormato, resolverFormato, FORMATOS } from '../supabase/functions/_compartido/formato.js';

const leer = (r) => readFileSync(new URL(r, import.meta.url), 'utf8');
const T = '11111111-2222-3333-4444-555555555555';

test('ubicacionDe: exige coordenadas válidas; nombre y dirección son opcionales', () => {
  assert.equal(ubicacionDe(null), null);
  assert.equal(ubicacionDe({ ubicacion_lat: null, ubicacion_lng: null }), null);
  assert.equal(ubicacionDe({ ubicacion_lat: 95, ubicacion_lng: -77 }), null);
  assert.equal(ubicacionDe({ ubicacion_lat: 'x', ubicacion_lng: -77 }), null);
  assert.deepEqual(ubicacionDe({ ubicacion_lat: '-12.046400', ubicacion_lng: -77.0428, ubicacion_nombre: ' Tienda  centro ', ubicacion_direccion: '' }),
    { nombre: 'Tienda centro', direccion: '', lat: -12.0464, lng: -77.0428 });
});

test('rutas de documento: solo las del negocio, en su carpeta docs y en PDF', () => {
  assert.ok(rutaDeDocumentoValida(`${T}/docs/a.pdf`, T));
  assert.ok(!rutaDeDocumentoValida(`otro/docs/a.pdf`, T));
  assert.ok(!rutaDeDocumentoValida(`${T}/temas/a.pdf`, T));
  assert.ok(!rutaDeDocumentoValida(`${T}/docs/../a.pdf`, T));
  assert.ok(!rutaDeDocumentoValida(`${T}/docs/a.exe`, T));
  assert.ok(!rutaDeDocumentoValida(`${T}/docs/a.pdf`, ''));
});

test('documentosDe: limpia, sin repetidos ni rutas ajenas, máximo 5', () => {
  const buenos = Array.from({ length: 8 }, (_, i) => ({ nombre: 'Doc ' + i, cuando: 'cuando pregunten ' + i, ruta: `${T}/docs/${i}.pdf`, archivo: i + '.pdf' }));
  assert.equal(documentosDe(buenos, T).length, MAX_DOCUMENTOS);
  const r = documentosDe([
    { nombre: 'Tallas', ruta: `${T}/docs/t.pdf` },
    { nombre: 'TALLAS', ruta: `${T}/docs/t2.pdf` },
    { nombre: 'Ajeno', ruta: `otro/docs/x.pdf` },
    { nombre: '', ruta: `${T}/docs/y.pdf` },
  ], T);
  assert.deepEqual(r.map((d) => d.nombre), ['Tallas']);
  assert.deepEqual(documentosDe('x', T), []);
});

test('esPdf y nombre de archivo', () => {
  assert.ok(esPdf(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a])));
  assert.ok(!esPdf(new Uint8Array([1, 2, 3])));
  assert.equal(nombreDeArchivo('Tabla de tallas'), 'Tabla-de-tallas.pdf');
  assert.equal(nombreDeArchivo('Garantía y cambios!'), 'Garantia-y-cambios.pdf');
});

test('formato: ubicación y documento solo si hay dato; el link de pago sigue ganando', () => {
  assert.ok(FORMATOS.includes('ubicacion') && FORMATOS.includes('documento'));
  assert.deepEqual(resolverFormato('ubicacion', { ubicacion: true }), { formato: 'ubicacion', cambio: false, motivo: 'ok' });
  assert.deepEqual(resolverFormato('ubicacion', {}), { formato: 'texto', cambio: true, motivo: 'sin_ubicacion' });
  const hay = { documentos: ['Tabla de tallas', 'Garantía'], documento: ' tabla DE tallas ' };
  assert.deepEqual(resolverFormato('documento', hay), { formato: 'documento', cambio: false, motivo: 'ok', documento: 'Tabla de tallas' });
  assert.deepEqual(resolverFormato('documento', { ...hay, documento: 'Inventado' }), { formato: 'texto', cambio: true, motivo: 'documento_no_existe' });
  assert.equal(resolverFormato('documento', { ...hay, linkDePago: true }).formato, null);
  // no dependen de botones ni de modelos nombrados
  assert.equal(resolverFormato('ubicacion', { ubicacion: true, usarBotones: false, modelos: 0 }).formato, 'ubicacion');
});

test('el aviso a la IA ofrece ubicación y documentos solo si existen', () => {
  const sin = bloqueDeFormato({});
  assert.doesNotMatch(sin, /ubicacion|documento/);
  const con = bloqueDeFormato({ ubicacion: true, documentos: [{ nombre: 'Tabla de tallas', cuando: 'si preguntan por tallas' }] });
  assert.match(con, /- ubicacion:/);
  assert.match(con, /«Tabla de tallas» — si preguntan por tallas/);
});

test('webhook: la ubicación y el documento salen después del texto, con el dato del negocio y sin romper el turno', () => {
  const w = leer('../supabase/functions/webhook-whatsapp/index.ts');
  const iTexto = w.indexOf('await guardarMensajePropio(cliente, entrante.waId, resultado.texto, "asistente", waMessageId);');
  const iExtra = w.indexOf('enviarUbicacionDeTienda(cliente, entrante.waId, config)');
  assert.ok(iTexto > 0 && iExtra > iTexto, 'el pin sale después del texto');
  assert.match(w, /enviarDocumentoDelNegocio\(cliente, entrante\.waId, config, decidido\.documento\)/);
  const u = leer('../supabase/functions/_shared/ubidoc.ts');
  assert.match(u, /rutaDeDocumentoValida\(doc\.ruta, cliente\.tenantId\)/);
  assert.match(u, /if \(!esPdf\(bytes\)\)/);
  assert.match(u, /catch \(e\)/);
  const a = leer('../supabase/functions/_shared/asistente.ts');
  assert.match(a, /documento: \{ type: "string"/);
});

test('SQL 440: columnas, máximo 5 documentos y bucket privado de PDF con políticas por negocio', () => {
  const s = leer('../supabase/sql/440-ubicacion-y-documentos.sql');
  for (const c of ['ubicacion_nombre', 'ubicacion_direccion', 'ubicacion_lat', 'ubicacion_lng', 'documentos_ia']) assert.match(s, new RegExp(c));
  assert.match(s, /jsonb_array_length\(documentos_ia\) <= 5/);
  assert.match(s, /'documentos-agente', 'documentos-agente', false, 5242880, array\['application\/pdf'\]/);
  for (const p of ['documentos lee', 'documentos sube', 'documentos borra']) assert.match(s, new RegExp(p));
  assert.match(leer('../supabase/sql/440-verificacion.sql'), /cinco_columnas/);
});

test('panel: bloque de ubicación y documentos, sin innerHTML, y los PDF viejos se borran solo al guardar', () => {
  const html = leer('../index.html');
  for (const id of ['bloqueUbiDocs', 'cfgUbiNombre', 'cfgUbiDireccion', 'cfgUbiCoords', 'cfgDocs', 'botonAnadirDoc']) assert.ok(html.includes('id="' + id + '"'), id);
  const app = leer('../app.js');
  assert.ok(!/\.innerHTML\s*=/.test(app));
  assert.match(app, /BUCKET_DOCUMENTOS = "documentos-agente"/);
  assert.match(app, /contentType: "application\/pdf"/);
  assert.match(app, /campos\.documentos_ia = docsNuevos;/);
  assert.match(app, /campos\.ubicacion_lat = lat;/);
  // gating por modalidad y por el SQL 440
  assert.match(app, /Object\.hasOwn\(configFila, "documentos_ia"\)/);
  // lo guardado se borra del almacenamiento después de que la configuración quedó escrita
  const iGuardar = app.indexOf('const r = await db.from("lr_suite_agenda_config").update(campos)');
  const iBorrar = app.indexOf('if (sobran.length) await db.storage.from(BUCKET_DOCUMENTOS).remove(sobran);');
  assert.ok(iGuardar > 0 && iBorrar > iGuardar);
});
