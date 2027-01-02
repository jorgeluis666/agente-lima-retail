// El motor no se puede olvidar de qué cliente está atendiendo.
//
// Esto no prueba lógica: lee los archivos del motor y comprueba que ciertas llamadas llevan su
// cliente. Parece poca cosa y es la prueba que más falta hacía, porque el fallo que vigila no se ve
// al probar: si una llamada se deja el `tenant_id`, la función no revienta ni devuelve nada raro.
// Simplemente guarda o lee en la cuenta equivocada, y eso en un producto multicliente es una fuga
// que nadie descubre hasta que un cliente ve la conversación de otro.
//
// Los tres casos de abajo no son hipótesis: los tres estaban así en LR Suite, donde son correctos
// porque solo hay un negocio, y los tres habrían llegado intactos al producto.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';

const aqui = (ruta) => new URL(ruta, import.meta.url);
const leer = (ruta) => readFileSync(aqui(ruta), 'utf8');

const COMPARTIDOS = readdirSync(aqui('../supabase/functions/_shared'))
  .filter((n) => n.endsWith('.ts'))
  .map((n) => [n, leer(`../supabase/functions/_shared/${n}`)]);
const MOTOR = leer('../supabase/functions/webhook-whatsapp/index.ts');
const TODO = [...COMPARTIDOS, ['whatsapp/index.ts', MOTOR]];

test('las RPC de la agenda llevan su cliente', () => {
  // `lr_suite_agenda_huecos`, `reservar` y `cancelar` resuelven el cliente con
  // `coalesce(p_tenant, lr_agente_tenant_cero())`. En el producto esa función revienta a propósito,
  // así que olvidarse de `p_tenant` deja al asistente sin poder ofrecer ni reservar una hora.
  const rpcs = ['lr_suite_agenda_huecos', 'lr_suite_agenda_reservar', 'lr_suite_agenda_cancelar'];
  let miradas = 0;
  for (const [nombre, texto] of TODO) {
    for (const rpc of rpcs) {
      const i = texto.indexOf(`rpc("${rpc}"`);
      if (i === -1) continue;
      miradas += 1;
      // El objeto de argumentos va justo detrás; con mirar los 400 caracteres siguientes basta.
      const argumentos = texto.slice(i, i + 400);
      assert.match(argumentos, /p_tenant:/,
        `${nombre} llama a ${rpc} sin p_tenant: las citas acabarían en la cuenta plantilla`);
    }
  }
  // Sin esto, la prueba pasaría igual el día que alguien renombre las RPC: no encontraría ninguna
  // llamada que mirar y se declararía satisfecha. Es la forma que tiene una prueba de este tipo de
  // dejar de probar nada sin avisar.
  assert.equal(miradas, 3, 'se miraron las tres llamadas, no menos');
});

test('el consumo se anota siempre con su dueño', () => {
  // `registrarUso(agente, tenantId, datos)`. Si alguien vuelve a la firma de LR Suite —que no
  // llevaba cliente— el gasto dejaría de contar contra ningún plan y el freno no frenaría nunca.
  for (const [nombre, texto] of TODO) {
    for (const trozo of texto.split('registrarUso(').slice(1)) {
      assert.doesNotMatch(trozo.slice(0, 40), /^\s*"[a-z]+",\s*\{/,
        `${nombre} llama a registrarUso sin tenantId: ese gasto no contaría contra ningún plan`);
    }
  }
});

test('el CRM de la agencia no viajó con el motor', () => {
  // El ACRM es el embudo de Lima Retail. Si una de sus tablas reaparece aquí, el motor escribiría
  // los leads de los clientes en la base del producto, donde ni existen esas tablas ni deberían.
  for (const [nombre, texto] of TODO) {
    assert.doesNotMatch(texto, /lr_acrm_/,
      `${nombre} toca el ACRM, que es de la agencia y no se porta`);
  }
});

test('aquí no hay cliente cero', () => {
  // El respaldo de LR Suite: «si no se sabe de quién es, es de Lima Retail». Portarlo sería
  // convertir cada mensaje de origen dudoso en datos mal atribuidos, sin un solo error.
  for (const [nombre, texto] of TODO) {
    assert.doesNotMatch(texto, /lr_agente_tenant_cero|clienteCero/,
      `${nombre} usa el cliente cero: en el producto eso es atender a ciegas`);
  }
});

test('el adjunto se guarda bajo su cliente', () => {
  const media = COMPARTIDOS.find(([n]) => n === 'media.ts')[1];
  assert.match(media, /const ruta = `\$\{tenantId\}\//,
    'la ruta del bucket empieza por el cliente: sin eso dos negocios comparten carpeta');
});

test('no se llama al modelo sin pasar por el freno', () => {
  // Lo que se comprueba es el ORDEN, que es donde está el dinero: la pregunta por el plan tiene
  // que venir antes de la primera llamada que cuesta. La primera es la transcripción de una nota de
  // voz, que ocurre dentro del bloque del adjunto, mucho antes de que el asistente redacte nada.
  const freno = MOTOR.indexOf('abrirAtencion(cliente');
  const transcribir = MOTOR.indexOf('await transcribir(');
  const responder = MOTOR.indexOf('await responder(');

  assert.ok(freno > 0, 'el motor pregunta por el plan');
  assert.ok(freno < transcribir,
    'el freno va antes de transcribir: una cuenta sin plan no puede gastar en Gemini');
  assert.ok(freno < responder,
    'y antes de redactar, que es lo caro');

  // Y que la transcripción esté además condicionada, no solo colocada después.
  assert.match(MOTOR, /puedeIA && hayTranscripcion\(\)/,
    'la nota de voz solo se transcribe si el plan lo permite');
});

test('el freno guarda el mensaje en vez de perderlo', () => {
  // La regla que más fácil se rompe al refactorizar: frenar la IA no es descartar el mensaje. Si
  // alguien convierte esto en un `return` temprano, el negocio deja de ver lo que le escribieron y
  // el tope del plan pasa de ser un límite de servicio a una pérdida de clientes.
  const i = MOTOR.indexOf('motivo: "freno_del_plan"');
  assert.ok(i > 0, 'el freno deja su motivo en la bitácora');
  const bloque = MOTOR.slice(MOTOR.lastIndexOf('if (!permiso.ok)', i), i);
  assert.match(bloque, /marcarConversacion\(cliente, entrante\.waId, \{ atencion: "solicitud" \}\)/,
    'y marca la conversación para que la atienda una persona');

  // El mensaje ya estaba guardado antes de llegar aquí: si no, no habría nada que atender.
  assert.ok(MOTOR.indexOf('await guardarMensajeCliente(') < i,
    'el mensaje se guarda antes de decidir si se contesta');
});

test('no se le cuenta al que escribe que el plan se acabó', () => {
  // Sería contarle a un desconocido las interioridades comerciales de nuestro cliente, y además
  // con un mensaje que Meta cobra. El tope lo ve el negocio en su panel.
  const i = MOTOR.indexOf('if (!permiso.ok)');
  const bloque = MOTOR.slice(i, MOTOR.indexOf('const [estandares', i));
  assert.doesNotMatch(bloque, /enviarTexto\(/,
    'el camino del freno no escribe por WhatsApp');
});

test('las solicitudes y las marcas de conversación llevan su cliente', () => {
  for (const [nombre, texto] of TODO) {
    const t = texto.replace(/\r\n/g, '\n');
    for (const [trozo] of t.matchAll(/from\("lr_suite_agenda_solicitudes"\)\.insert\(\{[^}]*/g)) {
      assert.match(trozo, /tenant_id:/, `${nombre}: solicitud sin tenant_id`);
    }
    for (const [trozo] of t.matchAll(/from\("lr_suite_agenda_conversaciones"\)\s*\.update\([\s\S]*?;/g)) {
      assert.match(trozo, /tenant_id/, `${nombre}: conversación actualizada sin cliente`);
    }
  }
});
