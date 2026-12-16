// «Mi negocio» con notas de voz (M0-C): se pasa a texto en memoria, el audio no se guarda, las cifras
// habladas se vuelven números y confirmar por voz no puede aplicar la propuesta equivocada.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {numerosHablados} from '../supabase/functions/_compartido/montos.js';
import {leerOrden} from '../supabase/functions/_compartido/negocio.js';

const leer = (r) => readFileSync(new URL('../' + r, import.meta.url), 'utf8');
const sinComentarios = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

test('las cifras habladas se vuelven números', () => {
  const casos = {
    'confirmar cuarenta y dos': 'confirmar 42',
    'pon los polos a treinta y nueve soles': 'pon los polos a 39 soles',
    'mil doscientos cincuenta soles': '1250 soles',
    'dos mil quinientos soles': '2500 soles',
    'cien soles': '100 soles',
    'veintiún soles': '21 soles',
    'confirmar siete': 'confirmar 7',
    'cancelar la propuesta cuatro': 'cancelar la propuesta 4',
    'a treinta y nueve con cincuenta soles': 'a 39.50 soles',
    'treinta y nueve soles con cincuenta': '39.50 soles',
  };
  for (const [dicho, esperado] of Object.entries(casos)) assert.equal(numerosHablados(dicho), esperado, dicho);
});

test('lo que no es una cifra o no hace falta convertir se queda como está', () => {
  for (const t of ['dos polos azules', 'un polo', 'vendí tres gorras por yape', 'hola, ¿cómo estás?', 'con tarjeta', 'y también uno']) {
    assert.equal(numerosHablados(t), t, t);
  }
});

test('«y» solo une decena y unidad: no se pega a cualquier palabra', () => {
  assert.equal(numerosHablados('treinta y polos'), '30 y polos');
  assert.equal(numerosHablados('treinta y cuarenta'), '30 y 40');
});

test('una orden de confirmar dicha en voz llega al lector de órdenes como número', () => {
  assert.deepEqual(leerOrden(numerosHablados('Confirmar cuarenta y dos.')), {tipo: 'confirmar', numero: 42});
  assert.deepEqual(leerOrden(numerosHablados('cancelar propuesta siete')), {tipo: 'cancelar', numero: 7});
  // una frase con más cosas dentro NO es una orden, ni hablada ni escrita
  assert.equal(leerOrden(numerosHablados('confirmar cuarenta y dos y borra todo')), null);
  assert.equal(leerOrden(numerosHablados('sí dale')), null);
});

// ── Servidor ──
const adm = sinComentarios(leer('supabase/functions/_shared/admin-wa.ts'));
test('el audio del dueño nunca se guarda: se baja a memoria, se transcribe y queda solo el texto', () => {
  assert.match(adm, /descargarMediaBytes\(admin, entrante\.media\.id\)/);
  assert.doesNotMatch(adm, /guardarMedia|storage|\.upload\(|wa-media/);
  assert.match(adm, /transcribir\([^)]*,\s*true\)/);               // órdenes cortas permitidas
  assert.match(adm, /numerosHablados\(dicho\)/);
  assert.match(adm, /turnoNegocio\(q, texto, entrante\.waMessageId, voz\)/);
  assert.match(adm, /Entendí: «/);                                  // se le enseña lo que se entendió
});

test('sin transcriptor o sin entender, se dice y no se inventa nada', () => {
  assert.match(adm, /hayTranscripcion\(\)/);
  assert.match(adm, /TEXTOS\.sinVoz/);
  assert.match(adm, /TEXTOS\.noEntendi/);
  assert.match(adm, /else if \(entrante\.media \|\| !texto\)/);      // video, documento, imagen: solo texto y voz
});

test('transcribir admite mensajes cortos solo cuando se pide, y el comprador sigue como antes', () => {
  const voz = leer('supabase/functions/_shared/voz.ts');
  assert.match(voz, /sirveParaContestar\(texto: string, corto = false\)/);
  assert.match(voz, /corto \? limpio\.length < 3 : limpio\.length < 12/);
  assert.match(voz, /if \(!sirveParaContestar\(texto, corto\)\)/);
  // el webhook de compradores NO pasa `corto`
  const wh = leer('supabase/functions/webhook-whatsapp/index.ts');
  assert.match(wh, /transcribir\(bajada\.bytes, mime, cliente\.tenantId, entrante\.waId\)/);
});

test('confirmar por voz solo aplica la propuesta pendiente: un número mal oído no confirma otra', () => {
  const neg = sinComentarios(leer('supabase/functions/_shared/negocio.ts'));
  const turno = neg.slice(neg.indexOf('export async function turnoNegocio('));
  const iGuarda = turno.indexOf('if (voz && orden.tipo === "confirmar")');
  const iAplica = turno.indexOf('aplicarOrden(q, orden)');
  assert.ok(iGuarda > -1 && iGuarda < iAplica);
  assert.match(turno, /ult\.numero !== orden\.numero/);
  assert.match(turno, /No cambié nada/);
  assert.match(turno, /eq\("estado", "propuesta"\)\.gt\("expira_at"/);
});

test('el hilo marca lo dicho por voz y no guarda el audio', () => {
  const neg = leer('supabase/functions/_shared/negocio.ts');
  assert.match(neg, /origen_voz: voz/);
});
