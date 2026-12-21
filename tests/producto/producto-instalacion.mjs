// INSTALAR-TODO.sql: que el archivo que alguien va a pegar en el editor de Supabase instale de
// verdad, y que no se haya quedado viejo.
//
// Son dos riesgos distintos y los dos silenciosos. Un archivo generado se queda atrás en cuanto
// alguien toca una fuente y no lo regenera, y nada avisa. Y un archivo que instala a medias en el
// editor contesta «Success» igual. Aquí se cierran los dos.
//
// La hermana `producto-aislamiento.mjs` prueba otra cosa: que las políticas aíslen. Esta solo
// prueba que el paquete esté al día y se instale entero.
import {PGlite} from '@electric-sql/pglite';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {armar} from '../../producto/BBDD/armar-instalacion.mjs';

// Las rutas van contra `import.meta.url` y no contra el directorio desde el que se corre. Antes eran
// relativas al cwd, así que la prueba solo pasaba si la lanzabas desde esta misma carpeta: desde la
// raíz del repositorio —que es como corre en CI— no encontraba los archivos y fallaba por la ruta,
// sin llegar a probar nada. Una prueba que falla por dónde la lanzas no prueba lo que dice.
const aqui = (ruta) => new URL(ruta, import.meta.url);

// ── 1. ¿Está al día? ───────────────────────────────────────────────────────
const enDisco = readFileSync(aqui('../../producto/BBDD/INSTALAR-TODO.sql'), 'utf8');

// Se comparan con los finales de línea normalizados. Git los convierte al sacar el repositorio, así
// que en un clon de Windows el archivo en disco llega con CRLF mientras el script une sus trozos
// con LF: sin esto, la prueba fallaría en una máquina donde no hay nada roto, que es la peor clase
// de fallo porque enseña a desconfiar de la prueba.
const sinCR = (s) => s.replace(/\r\n/g, '\n');
assert.equal(sinCR(enDisco), sinCR(armar()),
  'INSTALAR-TODO.sql no coincide con sus fuentes: alguien cambió un .sql y no volvió a correr ' +
  '`node armar-instalacion.mjs` desde producto/BBDD/.');

// ── 2. ¿Se instala entero? ─────────────────────────────────────────────────
const db = new PGlite();

// Lo que Supabase pone y PGlite no. Nada de esto es parte de la instalación: es el suelo sobre el
// que corre.
await db.exec(`CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role BYPASSRLS;
CREATE SCHEMA auth;CREATE TABLE auth.users(id uuid PRIMARY KEY, email text, email_confirmed_at timestamptz);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;`);

// Si algo del paquete falla —incluido el Paso 13, que revienta si la instalación quedó a medias—,
// esto lanza y la prueba se cae con el motivo dentro.
await db.exec(enDisco);

// ── 3. Y lo que el Paso 13 promete, comprobado desde fuera ──────────────────
// Repetirlo aquí no es redundante: el Paso 8 podría estar mal escrito y pasar siempre. Esto mira
// la base directamente, sin pasar por él.
const una = async (sql) => (await db.query(sql)).rows[0];

assert.equal(
  (await una(`select count(*)::int n from pg_tables where schemaname='public'
              and tablename in ('lr_agente_tenants','lr_agente_numeros','lr_agente_miembros',
                'lr_suite_agenda_config','lr_suite_agenda_estandares','lr_suite_agenda_conocimiento',
                'lr_suite_agenda_conversaciones','lr_suite_agenda_mensajes','lr_suite_agenda_citas',
                'lr_suite_agenda_revisiones','lr_suite_agenda_solicitudes','lr_suite_agenda_log',
                'lr_suite_agenda_criterio','lr_agente_corridas','lr_suite_agente_uso',
                'lr_agente_consumo','lr_agente_leads_periodo','lr_agente_modulos_reglas',
                'lr_agente_temas')`)).n,
  19, 'las diecinueve tablas');

assert.equal(
  (await una(`select count(*)::int n from pg_policies where schemaname='public' and policyname like 'producto %'`)).n,
  50, 'las 50 políticas del producto');

// Y lo que 40-motor.sql promete: la doble llave en pie y ni un default apuntando al cliente cero.
assert.notEqual(
  (await una(`select to_regprocedure('public.lr_agente_abrir_atencion(uuid, text)')::text t`)).t, null,
  'la llave que autoriza antes de llamar a la IA');
assert.equal(
  (await una(`select count(*)::int n from information_schema.columns
              where table_schema='public' and column_name='tenant_id' and column_default is not null`)).n,
  0, 'ninguna tabla conserva el default del cliente cero');

// El portero de la agencia tiene que haberse ido con el Paso 4. Si sigue ahí, la base quedó con
// políticas que dejan entrar a dos correos de Lima Retail a los datos de los clientes.
assert.equal(
  (await una(`select to_regprocedure('public.is_lr_suite_pending_user()')::text t`)).t, null,
  'el portero provisional de la agencia se fue');
assert.notEqual(
  (await una(`select to_regprocedure('public.lr_agente_mis_tenants()')::text t`)).t, null,
  'y el del producto se quedó');

// Y la tabla del token, cerrada.
assert.equal(
  (await una(`select count(*)::int n from information_schema.role_table_grants
              where table_schema='public' and table_name='lr_agente_numeros'
                and grantee in ('anon','authenticated')`)).n,
  0, 'lr_agente_numeros sin un solo permiso para anon ni authenticated');

// Ninguna política de la Suite sobrevivió: si quedara una, se sumaría con OR a la del producto y
// bastaría ella sola para que no hubiera aislamiento, sin dar ningún error.
assert.equal(
  (await una(`select count(*)::int n from pg_policies where schemaname='public'
              and qual like '%is_lr_suite_pending_user%'`)).n,
  0, 'no queda ninguna política preguntando por el portero de la agencia');

// ── 4. El alta manual, sobre esta misma base recién instalada ──────────────
// Se prueba aquí porque es lo primero que alguien ejecuta después de instalar, y si falla lo hace
// delante de una base nueva donde cuesta distinguir «el alta está mal» de «la instalación está mal».
await db.exec(`insert into auth.users(id, email, email_confirmed_at)
               values('00000000-0000-0000-0000-00000000c0c0','ana@clinicasur.pe',now())`);

const alta = readFileSync(aqui('../../producto/BBDD/alta-manual.sql'), 'utf8');

// Primero la negativa: con un correo que no se registró, tiene que decirlo con esas palabras en vez
// de reventar con un error de clave nula que no lleva a ninguna parte.
await assert.rejects(
  () => db.exec(alta.replace('CAMBIA_ESTO@tucorreo.com', 'nadie@ejemplo.com')),
  /No hay ningún usuario con el correo/,
  'el alta se niega si el usuario no se ha registrado todavía');
await db.exec('rollback;');

// Y ahora con el correo bueno. Se sustituye el único valor que el documento manda cambiar.
await db.exec(alta.replace('CAMBIA_ESTO@tucorreo.com', 'ana@clinicasur.pe'));

assert.equal(
  (await una(`select rol from public.lr_agente_miembros
              where user_id='00000000-0000-0000-0000-00000000c0c0'`)).rol,
  'admin', 'el alta deja a la persona como admin de su cuenta');

// Y lo que el alta NO debe hacer: conectar un número. Sin verificación contra Meta no se escribe
// un token, y sin token el agente no le contesta a nadie — que es lo correcto.
assert.equal(
  (await una(`select count(*)::int n from public.lr_agente_numeros`)).n, 0,
  'el alta manual no conecta ningún número ni guarda ningún token');

console.log('PASS instalación del producto: INSTALAR-TODO.sql coincide con sus fuentes y se ' +
  'instala entero en una base limpia — 19 tablas, 50 políticas «producto …», la doble llave del ' +
  'gasto en pie, ni un default del cliente cero, el portero de la ' +
  'agencia fuera y el del producto dentro, la tabla del token sin un solo permiso y ninguna ' +
  'política de la Suite superviviente. Y el alta manual deja admin a quien se registró, se niega ' +
  'con un correo que no existe y no conecta ningún número.');
