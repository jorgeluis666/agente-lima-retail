// Fase 3 de «ventas»: ciclos de pago, planes en dos bloques, plantillas y soporte.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const leer = (ruta) => readFileSync(new URL(ruta, import.meta.url), 'utf8');
const html = leer('../index.html');
const app = leer('../app.js');
const css = leer('../estilos.css');
const config = leer('../lr-config.js');
const crear = leer('../supabase/functions/crear-suscripcion/index.ts');
const activar = leer('../supabase/functions/_compartido/activar.ts');
const webhook = leer('../supabase/functions/webhook-mercadopago/index.ts');
const verificar = leer('../supabase/functions/verificar-suscripcion/index.ts');
const planes = await import('../supabase/functions/_compartido/planes.js');

// El escaparate: lr-config.js ejecutado tal cual, como lo vería el navegador.
const ventana = {};
vm.runInNewContext(config, {window: ventana});

test('los importes del trimestre y del año son los acordados', () => {
  const t = planes.CICLOS.trimestral, a = planes.CICLOS.anual;
  assert.deepEqual(['emprendedor', 'negocio', 'escala'].map((k) => planes.importeDelCiclo(planes.PLANES[k], t)), [354, 635, 1272]);
  assert.deepEqual(['emprendedor', 'negocio', 'escala'].map((k) => planes.importeDelCiclo(planes.PLANES[k], a)), [1390, 2490, 4990]);
  assert.equal(planes.importeDelCiclo(planes.PLANES.negocio, planes.CICLOS.mensual), 249);
});

test('el escaparate y el servidor cobran lo mismo en cada ciclo', () => {
  for (const c of ventana.LR_AGENTE_CICLOS) {
    const servidor = planes.CICLOS[c.clave];
    assert.ok(servidor, `el servidor no conoce el ciclo ${c.clave}`);
    assert.equal(c.meses, servidor.meses);
    assert.equal(c.pagas, servidor.pagas);
  }
  assert.equal(ventana.LR_AGENTE_CICLOS.length, Object.keys(planes.CICLOS).length);
});

test('sin ciclo es mensual y un ciclo inventado se rechaza', () => {
  assert.equal(planes.cicloPorClave(undefined).clave, 'mensual');
  assert.equal(planes.cicloPorClave('trimestral').meses, 3);
  assert.equal(planes.cicloPorClave('semestral'), null);
  assert.match(crear, /if \(!ciclo\) \{[\s\S]*status|if \(!ciclo\) \{[\s\S]*400/);
});

test('Mercado Pago cobra cada tantos meses como compró el cliente', () => {
  assert.match(crear, /frequency: ciclo\.meses/);
  assert.match(crear, /meses: ciclo\.meses/);
  assert.match(crear, /precio: importe/);
});

test('la vigencia dura lo que se compró: 30, 90 o 360 días', () => {
  const dias = (m) => Math.round((Date.parse(planes.vigenteHasta(0, m)) - 0) / 86400000);
  assert.deepEqual([1, 3, 12].map(dias), [30, 90, 360]);
  assert.equal(dias(undefined), 30);
  assert.equal(dias(0), 30);
});

test('quien activa el plan pasa los meses desde la fila que escribimos', () => {
  assert.match(activar, /vigente_hasta: vigenteHasta\(Date\.now\(\), meses\)/);
  assert.match(activar, /meses_contratados: meses/);
  assert.match(webhook, /escribir\(db, pedido\.tenantId, sus, plan, pedido\.meses\)/);
  assert.match(verificar, /aplicar\(db, tenantId, sus, plan, Number\(fila\.meses\) \|\| 1\)/);
});

test('la pantalla de planes tiene dos bloques y habla sin jerga', () => {
  assert.match(html, /1 · Tu plan Agente Lima Retail/);
  assert.match(html, /2 · Consumo directo en Meta \(WhatsApp\)/);
  assert.match(html, /responderle dentro de las\s+primeras 24 horas es <b>GRATIS<\/b> en Meta/);
  assert.match(app, /Tu vendedor IA atendiendo 24\/7/);
  assert.match(app, /Tokens Lima Retail al mes/);
  assert.match(app, /clientes nuevos al mes/);
  // La sección «Prompt Maestro» es solo de Super Admin (interna, con ese nombre a propósito): no es lo que lee un cliente.
  assert.doesNotMatch(html.replace(/<section class="admin-prompt"[\s\S]*?<\/section>/, ''), />[^<]*(Webhook|Prompt|WABA|Token API)[^<]*</i);
  assert.match(html, /Conectar mi WhatsApp/);
  assert.doesNotMatch(html, />Conectar con Meta</);
});

test('el selector ofrece Mensual, Trimestral y Anual', () => {
  const nombres = ventana.LR_AGENTE_CICLOS.map((c) => c.nombre);
  assert.equal(JSON.stringify(nombres), JSON.stringify(['Mensual', 'Trimestral (-15%)', 'Anual (2 meses gratis)']));
  assert.match(html, /id="ciclos"[^>]*role="radiogroup"/);
});

test('hay una plantilla por rubro y los espacios van entre corchetes', () => {
  const claves = ventana.LR_AGENTE_PLANTILLAS.map((p) => p.clave);
  assert.equal(JSON.stringify(claves), JSON.stringify(['tienda', 'calzado', 'inmobiliaria', 'servicios', 'b2b']));
  for (const p of ventana.LR_AGENTE_PLANTILLAS) {
    assert.match(p.servicios, /\[NOMBRE DE TU EMPRESA\]/, p.clave);
    assert.match(p.servicios, /\[TU HORARIO\]|\[HORARIO DE VISITAS\]/, p.clave);
    assert.ok(p.servicios.length <= 600, `${p.clave}: «qué vendes» pasa de 600 caracteres`);
    assert.ok(p.tono.length <= 400 && p.saludo.length <= 200 && p.motivo.length <= 160 && p.cita.length <= 40);
    assert.ok(p.siempre.length && p.nunca.length && p.derivar.length);
    // lo que va a decir el cliente no puede traer un espacio sin llenar
    for (const t of [p.tono, p.saludo, p.cita, p.motivo, ...p.siempre, ...p.nunca, ...p.derivar]) {
      assert.doesNotMatch(t, /\[[^a-z\]]{3,}\]/, `${p.clave}: un espacio sin llenar fuera de «qué vendes»`);
    }
  }
});

test('no se guarda mientras quede un espacio entre corchetes', () => {
  assert.match(app, /const sinLlenar = espaciosSinLlenar\(\);\s*if \(sinLlenar\.length\) \{[\s\S]*throw new Error/);
  const regex = /\[[^a-záéíóúñ\]\n]{3,}\]/g;
  assert.ok('Vendo [NOMBRE DE TU EMPRESA] y [PRODUCTO 1 – S/ PRECIO]'.match(regex).length === 2);
  assert.equal('Mi horario [ver abajo] y [OK]'.match(regex), null);
  // la plantilla escribe solo en los campos del formulario, y en las preguntas del asistente
  assert.match(app, /pintarPlantillas\("cfgPlantillas", "cfg", "cfgPlantillaNota"\)/);
  assert.match(app, /pintarPlantillas\("asPlantillas", "as"\)/);
  assert.match(html, /id="cfgPlantillas"/);
  assert.match(html, /id="asPlantillas"/);
});

test('la ayuda por WhatsApp vive en el menú lateral', () => {
  const lateral = html.slice(html.indexOf('<aside class="lateral">'), html.indexOf('</aside>'));
  assert.match(lateral, /id="botonSoporte"/);
  assert.match(lateral, /Ayuda por WhatsApp/);
  assert.match(css, /\.soporte-menu/);
  assert.doesNotMatch(css, /\.soporte \{\s*position: fixed/);
});

test('app.js y estilos.css llevan la misma versión', () => {
  const js = html.match(/app\.js\?v=(\d+)/)[1];
  assert.equal(js, html.match(/estilos\.css\?v=(\d+)/)[1]);
});
