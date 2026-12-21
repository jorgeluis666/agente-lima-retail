// Etapa 4a del playbook: nota de voz por tema (almacenamiento y panel; el envío llega en la 4b).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const leer = (r) => readFileSync(new URL(r, import.meta.url), 'utf8');

test('SQL 370: bucket privado de 4 MB solo con audio, carpeta del negocio y ruta atada al tenant', () => {
  const sql = leer('../supabase/sql/370-audios-de-temas.sql');
  assert.match(sql, /'audios-agente', 'audios-agente', false, 4194304/);
  assert.match(sql, /array\['audio\/ogg', 'audio\/opus', 'audio\/mp4', 'audio\/mpeg', 'audio\/aac', 'audio\/amr'\]/);
  assert.doesNotMatch(sql, /image\//);
  assert.match(sql, /add column if not exists audio_ruta text/);
  assert.match(sql, /add column if not exists audio_nombre text/);
  assert.match(sql, /left\(audio_ruta, char_length\(tenant_id::text\) \+ 7\) = tenant_id::text \|\| '\/temas\/'/);
  assert.match(sql, /audio_ruta !~ '\\\.\\\.'/, 'sin «..» en la ruta');
  for (const p of ['audios lee', 'audios sube', 'audios borra']) assert.ok(sql.includes(`create policy "${p}"`), p);
  assert.equal((sql.match(/lr_agente_mis_tenants\(\) t\)/g) || []).length, 3, 'las tres políticas miran solo los negocios del usuario');
  assert.doesNotMatch(sql, /to anon|to public/);
  assert.doesNotMatch(sql, /@limaretail\.com|jorgeluis/i);
  const ver = leer('../supabase/sql/370-verificacion.sql');
  for (const c of ['columna_ruta', 'columna_nombre', 'ruta_del_negocio', 'bucket_privado_4mb', 'tres_politicas']) {
    assert.match(ver, new RegExp('as ' + c));
  }
});

test('panel: sube a la carpeta del negocio, valida formato y tamaño, y funciona sin el SQL 370', () => {
  const app = leer('../app.js');
  assert.match(app, /const BUCKET_AUDIOS = "audios-agente"/);
  assert.match(app, /const TOPE_AUDIO = 4 \* 1024 \* 1024/);
  assert.match(app, /cuenta\.tenant_id \+ "\/" \+ \(caja\.dataset\.carpeta \|\| "temas"\) \+ "\/" \+ crypto\.randomUUID\(\)/);
  assert.match(app, /Ese formato no sirve/);
  assert.match(app, /El audio pesa más de 4 MB/);
  assert.match(app, /\.\.\.\(audiosDisponible \? \[filaAudio\(caja, t\)\] : \[\]\)/);
  assert.match(app, /audio_ruta, audio_nombre"\)/, 'primero pide las columnas de audio');
  assert.match(app, /if \(audiosDisponible\) \{ datos\.audio_ruta = t\.audio_ruta; datos\.audio_nombre = t\.audio_nombre; \}/);
  assert.match(app, /remove\(sobran\)/, 'borra el archivo viejo solo después de guardar');
  assert.doesNotMatch(app, /\.innerHTML\s*=/);
});

test('el sitio carga la misma versión de app.js y estilos', () => {
  const html = leer('../index.html');
  const a = html.match(/app\.js\?v=(\d+)/)[1];
  const e = html.match(/estilos\.css\?v=(\d+)/)[1];
  assert.equal(a, e);
});
