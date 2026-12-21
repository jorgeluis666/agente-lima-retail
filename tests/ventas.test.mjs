// Fase 1 de «ventas»: freno con reserva, semáforo de leads y control manual.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const leer = (ruta) => readFileSync(new URL(ruta, import.meta.url), 'utf8');
const sql = leer('../supabase/sql/140-ventas.sql');
const freno = leer('../supabase/functions/_shared/freno.ts');
const webhook = leer('../supabase/functions/webhook-whatsapp/index.ts');
const asistente = leer('../supabase/functions/_shared/asistente.ts');
const html = leer('../index.html');
const app = leer('../app.js');

test('el freno aparta una reserva con la fila bloqueada y exige margen para una atención', () => {
  assert.match(sql, /for update/);
  assert.match(sql, /c_reserva constant integer := 2500/);
  assert.match(sql, /limite_tokens - v_tokens - v_reservado < c_reserva/);
  assert.match(sql, /insert into public\.lr_agente_reservas/);
  assert.match(sql, /not v_t\.activo or not v_t\.plan_activo/);
  // el bloqueo va antes de leer las reservas: si no, dos mensajes verían el mismo saldo
  assert.ok(sql.indexOf('for update') < sql.indexOf('sum(tokens)'));
});

test('las reservas caducan y no están al alcance del navegador', () => {
  assert.match(sql, /creado_at >= now\(\) - interval '2 minutes'/);
  assert.match(sql, /enable row level security/);
  assert.match(sql, /revoke all on table public\.lr_agente_reservas from anon, authenticated/);
  assert.match(sql, /grant execute on function public\.lr_agente_liberar_reserva\(uuid\) to service_role/);
});

test('el ciclo mensual sale de una sola función, usada por el freno y el descuento', () => {
  assert.match(sql, /function public\.lr_agente_ciclo_inicio/);
  const usos = sql.match(/public\.lr_agente_ciclo_inicio\(v_t?\.?vigente_hasta\)|public\.lr_agente_ciclo_inicio\(v_vigente\)/g) || [];
  assert.equal(usos.length, 2);
  assert.doesNotMatch(sql, /(v_t\.vigente_hasta|v_vigente|v_fin) - interval '30 days'/);
});

test('el webhook suelta la reserva salga como salga', () => {
  assert.match(webhook, /reserva\.id = permisoR\.value\.reserva_id/);
  assert.match(webhook, /finally \{[\s\S]*liberarReserva\(reserva\.id\)/);
  assert.match(freno, /lr_agente_liberar_reserva/);
});

test('el semáforo se lee de una bandera que nunca llega al cliente', () => {
  assert.match(asistente, /LEAD_VERDE: "verde"/);
  assert.match(asistente, /sinBanderas\(texto\(respuesta\)\)/);
  assert.match(webhook, /ctx\.semaforo \? \{ semaforo: ctx\.semaforo/);
  assert.match(sql, /check \(semaforo in \('verde', 'amarillo', 'gris'\)\)/);
  // el texto enviado sale de sinBanderas: la marca no puede llegar a WhatsApp
  assert.match(asistente, /\[FLAG: LEAD_VERDE\]/);
});

test('el panel filtra por semáforo y deja el control manual a la vista', () => {
  assert.match(html, /data-filtro="verde"[^>]*>[\s\S]*Listos para cerrar/);
  assert.match(html, /data-filtro="amarillo"[^>]*>[\s\S]*Interesados/);
  assert.match(html, /Tomar control manual \(Pausar IA\)/);
  assert.match(app, /Reactivar IA/);
  assert.match(app, /c\.semaforo === filtro|conversaciones\.filter\(\(c\) => c\.semaforo === filtro\)/);
  assert.match(app, /semaforo, mensajes_count/);
});

test('el medidor habla en porcentaje y deja las cifras exactas al pasar el mouse', () => {
  assert.match(html, /Capacidad de atención del mes/);
  assert.match(app, /" % disponible"/);
  assert.match(app, /Tokens LR disponibles/);
});
