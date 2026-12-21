// El aislamiento entre clientes del producto: la prueba que intenta la fuga.
//
// Es la única cosa que hay que demostrar antes de que entre el primer cliente que paga. Todo lo
// demás, si falla, es un error; esto, si falla, son los teléfonos y las conversaciones de los
// clientes de otra empresa, y la responsabilidad legal que eso trae.
//
// Lo que monta: el esquema real de la agenda y el del multicliente —los archivos de verdad, no una
// maqueta—, y encima el port del portero (`producto/BBDD/`), que es lo que correrá en el proyecto de
// agente.limaretail.com. O sea que esto no prueba un diseño: prueba los archivos que se van a
// ejecutar.
//
// Y lo que intenta: entrar como Ana, de Clínica Sur, y leer las conversaciones de Repuestos Norte.
// Por las cuatro operaciones, no solo por select, porque escribir en casa de otro es tan grave como
// leer en ella y se olvida más.
import {PGlite} from '@electric-sql/pglite';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';

// Las rutas van contra `import.meta.url` y no contra el directorio desde el que se corre. Antes eran
// relativas al cwd, así que la prueba solo pasaba si la lanzabas desde esta misma carpeta: desde la
// raíz del repositorio —que es como corre en CI— no encontraba los archivos y fallaba por la ruta,
// sin llegar a probar nada. Una prueba que falla por dónde la lanzas no prueba lo que dice.
const aqui = (ruta) => new URL(ruta, import.meta.url);

const db = new PGlite();
const q = async (sql, p = []) => (await db.query(sql, p)).rows;

const ANA = '00000000-0000-0000-0000-00000000a11a';   // Clínica Sur
const BRUNO = '00000000-0000-0000-0000-0000000b7000'; // Repuestos Norte

await db.exec(`CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role BYPASSRLS;
CREATE SCHEMA auth;CREATE TABLE auth.users(id uuid PRIMARY KEY, email text, email_confirmed_at timestamptz);
INSERT INTO auth.users VALUES('${ANA}','ana@clinicasur.pe',now()),('${BRUNO}','bruno@repuestosnorte.pe',now());
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
CREATE FUNCTION public.is_lr_suite_pending_user() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT false $$;
CREATE FUNCTION public.lr_suite_tiene_modulo(p text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
CREATE FUNCTION public.lr_suite_tiene_modulo(p text[]) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;`);
// Ese `false` no es un detalle: es el portero provisional que describe producto/BBDD/INSTALAR.md,
// el que vive solo durante la instalación. Devuelve false para que una instalación que se corte a
// mitad deje la base CERRADA y no abierta. La prueba lo monta igual que el documento manda, porque
// una prueba que instala de otra manera no está probando el procedimiento que alguien va a seguir.

// El esquema de hoy, tal cual está en la Suite.
await db.exec(readFileSync(aqui('../../producto/agenda/agenda.sql'), 'utf8'));
await db.exec(readFileSync(aqui('../../producto/agenda/20261209093000_agente_multicliente.sql'), 'utf8'));

// El port. `00-portero.sql` se niega a instalarse si el portero de la Suite existe —y aquí existe,
// porque acabamos de cargar el esquema de la agencia—, que es exactamente la comprobación que tiene
// que hacer. Así que primero se prueba esa negativa, y después se quita la función para seguir,
// igual que el proyecto nuevo no la tendrá nunca.
const portero = readFileSync(aqui('../../producto/BBDD/00-portero.sql'), 'utf8');
await assert.rejects(
  () => db.exec(portero),
  /is_lr_suite_pending_user/,
  'el portero del producto se niega a instalarse en una base que tiene el portero de la agencia');

// El `raise exception` dejó la transacción abortada, y PGlite envuelve cada exec en una: sin este
// rollback, todo lo que viene después falla con 25P02 y parecería que el portero está roto.
await db.exec(`rollback;`);

await db.exec(`DROP FUNCTION public.lr_suite_tiene_modulo(text) CASCADE;
DROP FUNCTION public.lr_suite_tiene_modulo(text[]) CASCADE;
DROP FUNCTION public.is_lr_suite_pending_user() CASCADE;`);
await db.exec(portero);
await db.exec(readFileSync(aqui('../../producto/BBDD/10-politicas.sql'), 'utf8'));
await db.exec(readFileSync(aqui('../../producto/BBDD/20-cuentas.sql'), 'utf8'));
await db.exec(readFileSync(aqui('../../producto/BBDD/30-planes.sql'), 'utf8'));
await db.exec(readFileSync(aqui('../../producto/BBDD/40-motor.sql'), 'utf8'));
await db.exec(readFileSync(aqui('../../producto/BBDD/50-modulos.sql'), 'utf8'));
await db.exec(readFileSync(aqui('../../producto/BBDD/60-temas.sql'), 'utf8'));
await db.exec(readFileSync(aqui('../../supabase/sql/350-pedir-nombre.sql'), 'utf8'));

// La comprobación de instalación, corrida aquí para que su cuenta de políticas no sea un número
// que alguien calculó de cabeza: si no cuadra con lo que estos archivos crean de verdad, la prueba
// se cae y nadie publica una comprobación que no comprueba.
await db.exec(readFileSync(aqui('../../producto/BBDD/99-comprobar.sql'), 'utf8'));

// Supabase concede esto por su cuenta y PGlite no. Sin ello, el insert de la prueba 3 lo pararía la
// secuencia del `id` y no la política: la prueba pasaría por el motivo equivocado, que es la forma
// que tiene una prueba de aislamiento de no estar probando nada.
await db.exec(`grant usage, select on all sequences in schema public to authenticated;`);

// Dos clientes y un miembro cada uno. Y una conversación por cliente, con el MISMO wa_id: el mismo
// consumidor escribiéndole a los dos negocios, que es el caso que hacía falta la clave compuesta.
await db.exec(`
  insert into public.lr_agente_tenants(clave, nombre) values
    ('clinica-sur','Clínica Sur'),
    ('repuestos-norte','Repuestos Norte');`);

const sur = (await q(`select id from public.lr_agente_tenants where clave='clinica-sur'`))[0].id;
const norte = (await q(`select id from public.lr_agente_tenants where clave='repuestos-norte'`))[0].id;

await db.query(`insert into public.lr_agente_miembros(user_id, tenant_id, rol) values($1,$2,'admin')`, [ANA, sur]);
await db.query(`insert into public.lr_agente_miembros(user_id, tenant_id, rol) values($1,$2,'admin')`, [BRUNO, norte]);

// Un número conectado por cuenta, con su token. El token es lo que hay que poder robar aquí: con
// él se le escribe a los consumidores de ese cliente haciéndose pasar por él.
await db.query(
  `insert into public.lr_agente_numeros(phone_number_id, tenant_id, numero, token) values
     ('111111111111111',$1,'51900000001','EAAG-token-de-clinica-sur'),
     ('222222222222222',$2,'51900000002','EAAG-token-de-repuestos-norte')`,
  [sur, norte]);

await db.query(
  `insert into public.lr_suite_agenda_conversaciones(tenant_id, wa_id) values($1,'51999111222'),($2,'51999111222')`,
  [sur, norte]);
await db.query(
  `insert into public.lr_suite_agenda_mensajes(tenant_id, wa_id, rol, texto) values
     ($1,'51999111222','cliente','quiero una cita de ortodoncia'),
     ($2,'51999111222','cliente','tienen filtros para una Hilux 2018?')`,
  [sur, norte]);

// A partir de aquí se deja de ser service_role: se entra como entra un navegador con la clave
// anónima y una sesión. Sin esto la prueba no probaría nada, porque service_role se salta la RLS.
const comoAna = async (sql, p = []) => {
  await db.exec(`set role authenticated; set request.jwt.claim.sub = '${ANA}';`);
  try { return (await db.query(sql, p)).rows; }
  finally { await db.exec(`reset role; reset request.jwt.claim.sub;`); }
};

// ── 1. Ana ve lo suyo ──────────────────────────────────────────────────────
// Primero esto, porque una política que no deja ver nada también pasaría todas las pruebas de fuga.
const suyas = await comoAna(`select tenant_id, wa_id from public.lr_suite_agenda_conversaciones`);
assert.equal(suyas.length, 1, 'Ana ve una conversación: la suya');
assert.equal(suyas[0].tenant_id, sur, 'y es la de Clínica Sur');

const susMensajes = await comoAna(`select texto from public.lr_suite_agenda_mensajes`);
assert.deepEqual(susMensajes.map((m) => m.texto), ['quiero una cita de ortodoncia'],
  'y el mensaje que ve es el que le escribieron a ella');

// ── 2. Y no ve lo de Repuestos Norte, ni preguntando por él ────────────────
// El mismo wa_id en las dos cuentas: si el aislamiento se apoyara en el teléfono y no en el cliente,
// aquí saldrían dos filas y nadie lo notaría hasta que dos clientes compartieran un consumidor.
assert.equal(
  (await comoAna(`select 1 from public.lr_suite_agenda_conversaciones where tenant_id = $1`, [norte])).length,
  0, 'preguntar por el tenant_id de otro no devuelve nada');
assert.equal(
  (await comoAna(`select 1 from public.lr_suite_agenda_mensajes where texto like '%Hilux%'`)).length,
  0, 'ni buscar por el contenido del mensaje ajeno');
assert.equal(
  (await comoAna(`select count(*)::int n from public.lr_suite_agenda_conversaciones`))[0].n, 1,
  'ni contar: un count que delatara cuántas conversaciones tiene el otro ya sería una fuga');

// ── 3. Escribir en casa ajena ──────────────────────────────────────────────
// Tan grave como leer, y se olvida más: sin `with check` en el insert, Ana podría meter mensajes en
// la conversación de Repuestos Norte sin verlos nunca. El bot del otro los leería como propios.
await assert.rejects(
  () => comoAna(`insert into public.lr_suite_agenda_mensajes(tenant_id, wa_id, rol, texto)
                 values($1,'51999111222','equipo','le escribo yo')`, [norte]),
  /policy|política|row-level/i,
  'Ana no puede escribir un mensaje con el tenant_id de otro');

// ── 4. Regalarse una conversación ajena, y regalar la suya ─────────────────
// Las dos mitades del update. `using` ya impide tocar la fila del otro; lo que falta comprobar es el
// `with check`: que Ana no pueda coger una fila SUYA y cambiarle el dueño.
assert.equal(
  (await comoAna(`update public.lr_suite_agenda_conversaciones set wa_id='51000000000'
                  where tenant_id = $1 returning 1`, [norte])).length,
  0, 'no puede modificar la conversación de otro: no existe para ella');

await assert.rejects(
  () => comoAna(`update public.lr_suite_agenda_conversaciones set tenant_id = $1
                 where tenant_id = $2`, [norte, sur]),
  /policy|política|row-level/i,
  'ni mover una conversación suya a la cuenta de otro');

// ── 5. Borrar lo ajeno ─────────────────────────────────────────────────────
assert.equal(
  (await comoAna(`delete from public.lr_suite_agenda_conversaciones where tenant_id = $1 returning 1`, [norte])).length,
  0, 'no puede borrar lo de otro');
assert.equal(
  (await q(`select count(*)::int n from public.lr_suite_agenda_conversaciones`))[0].n, 2,
  'y las dos conversaciones siguen ahí: el delete no borró nada, no es que no se viera');

// ── 5b. Las reglas por módulo (50-modulos.sql): las mismas cuatro puertas ──
// Se siembra una regla por cuenta como service_role, y luego se entra como Ana.
await db.query(
  `insert into public.lr_agente_modulos_reglas(tenant_id, modulo, tipo, texto) values
     ($1,'cobro','nunca','No ofrezcas descuentos por tu cuenta'),
     ($2,'cobro','nunca','No des el yape personal del dueño')`, [sur, norte]);

const reglasDeAna = await comoAna(`select tenant_id, texto from public.lr_agente_modulos_reglas`);
assert.equal(reglasDeAna.length, 1, 'Ana ve una regla de módulo: la suya');
assert.equal(reglasDeAna[0].tenant_id, sur, 'y es la de Clínica Sur');
assert.equal(
  (await comoAna(`select 1 from public.lr_agente_modulos_reglas where tenant_id = $1`, [norte])).length,
  0, 'preguntar por las reglas de otro no devuelve nada');

await assert.rejects(
  () => comoAna(`insert into public.lr_agente_modulos_reglas(tenant_id, modulo, tipo, texto)
                 values($1,'cobro','siempre','Manda siempre el yape de otro')`, [norte]),
  /policy|política|row-level/i,
  'Ana no puede escribir una regla en el agente de otro cliente');
await assert.rejects(
  () => comoAna(`update public.lr_agente_modulos_reglas set tenant_id = $1 where tenant_id = $2`, [norte, sur]),
  /policy|política|row-level/i,
  'ni mover una regla suya a la cuenta de otro');
assert.equal(
  (await comoAna(`delete from public.lr_agente_modulos_reglas where tenant_id = $1 returning 1`, [norte])).length,
  0, 'ni borrar las reglas de otro');
assert.equal(
  (await q(`select count(*)::int n from public.lr_agente_modulos_reglas`))[0].n, 2,
  'y las dos reglas siguen ahí');

// Lo que sí puede hacer con lo suyo: añadir hasta el tope de 10 por módulo, y ni una más.
for (let i = 1; i < 10; i++) {
  await comoAna(`insert into public.lr_agente_modulos_reglas(tenant_id, modulo, tipo, texto, orden)
                 values($1,'cobro','siempre',$2,$3)`, [sur, `Regla número ${i}`, i]);
}
await assert.rejects(
  () => comoAna(`insert into public.lr_agente_modulos_reglas(tenant_id, modulo, tipo, texto)
                 values($1,'cobro','siempre','La regla once')`, [sur]),
  /10 reglas/,
  'la regla 11 del mismo módulo se rechaza en la base, no solo en el panel');
await comoAna(`insert into public.lr_agente_modulos_reglas(tenant_id, modulo, tipo, texto)
               values($1,'catalogo','siempre','Otro módulo, otra cuenta de reglas')`, [sur]);
assert.equal(
  (await comoAna(`update public.lr_agente_modulos_reglas set texto = 'Editada y sigue valiendo'
                  where texto = 'Regla número 1' returning 1`)).length,
  1, 'editar el texto de una regla no cuenta contra el tope');

// Los límites del texto y las claves, que el panel no puede saltarse.
for (const [modulo, tipo, texto, por] of [
  ['humano', 'siempre', 'ab', 'un texto de menos de 3 letras'],
  ['humano', 'siempre', 'x'.repeat(301), 'un texto de más de 300'],
  ['inventado', 'siempre', 'Un módulo que no existe', 'un módulo que no existe'],
  ['catalogo', 'quizas', 'Un tipo que no existe', 'un tipo que no existe'],
]) {
  await assert.rejects(
    () => comoAna(`insert into public.lr_agente_modulos_reglas(tenant_id, modulo, tipo, texto)
                   values($1,$2,$3,$4)`, [sur, modulo, tipo, texto]),
    /check|violates/i, `se rechaza ${por}`);
}

// El interruptor vive en lr_suite_agenda_config, que Ana sí puede escribir en su cuenta; el valor
// tiene que ser una clave de módulo, y apagar uno no toca la cuenta de al lado.
await db.query(`insert into public.lr_suite_agenda_config(app_id, tenant_id) values('clinica-sur',$1),('repuestos-norte',$2)`, [sur, norte]);
assert.deepEqual(
  (await comoAna(`select modulos_activos from public.lr_suite_agenda_config`))[0].modulos_activos,
  ['catalogo', 'cobro', 'pedido', 'humano'], 'por defecto los cuatro módulos van encendidos');
await comoAna(`update public.lr_suite_agenda_config set modulos_activos = array['catalogo','humano']`);
assert.deepEqual(
  (await q(`select modulos_activos from public.lr_suite_agenda_config where tenant_id = $1`, [norte]))[0].modulos_activos,
  ['catalogo', 'cobro', 'pedido', 'humano'], 'apagar módulos en la cuenta de Ana no apaga los de la otra');
await assert.rejects(
  () => comoAna(`update public.lr_suite_agenda_config set modulos_activos = array['catalogo','cobros']`),
  /check|violates/i, 'una clave de módulo mal escrita no se acepta en silencio');

// ── 5c. Los temas propios (60-temas.sql): las mismas cuatro puertas y los límites ──
await db.query(
  `insert into public.lr_agente_temas(tenant_id, nombre, palabras, siempre, nunca) values
     ($1,'Garantía',array['garantía','devolución'],array['Pide el número de boleta'],'{}'),
     ($2,'Delivery',array['delivery','envío'],'{}',array['Prometas hora exacta'])`, [sur, norte]);

const temasDeAna = await comoAna(`select tenant_id, nombre from public.lr_agente_temas`);
assert.equal(temasDeAna.length, 1, 'Ana ve un tema: el suyo');
assert.equal(temasDeAna[0].tenant_id, sur, 'y es el de Clínica Sur');
assert.equal(
  (await comoAna(`select 1 from public.lr_agente_temas where tenant_id = $1`, [norte])).length,
  0, 'preguntar por los temas de otro no devuelve nada');
await assert.rejects(
  () => comoAna(`insert into public.lr_agente_temas(tenant_id, nombre, palabras, siempre)
                 values($1,'Intruso',array['intruso'],array['Regla ajena'])`, [norte]),
  /policy|política|row-level/i,
  'Ana no puede escribir un tema en el agente de otro cliente');
await assert.rejects(
  () => comoAna(`update public.lr_agente_temas set tenant_id = $1 where tenant_id = $2`, [norte, sur]),
  /policy|política|row-level/i,
  'ni mover un tema suyo a la cuenta de otro');
assert.equal(
  (await comoAna(`update public.lr_agente_temas set nombre = 'Hackeado' where tenant_id = $1 returning 1`, [norte])).length,
  0, 'ni editar los temas de otro');
assert.equal(
  (await comoAna(`delete from public.lr_agente_temas where tenant_id = $1 returning 1`, [norte])).length,
  0, 'ni borrar los temas de otro');
assert.equal(
  (await q(`select count(*)::int n from public.lr_agente_temas`))[0].n, 2,
  'y los dos temas siguen ahí: no es que no se vieran');

// Los límites. Con un solo tema en la cuenta, para que el tope de 5 no tape el motivo del rechazo.
const tema = (nombre, palabras, siempre, nunca = "'{}'") =>
  comoAna(`insert into public.lr_agente_temas(tenant_id, nombre, palabras, siempre, nunca)
          values($1,${nombre},${palabras},${siempre},${nunca})`, [sur]);
const lista = (n, largo = 5) => `array[${Array.from({length: n}, (_, i) => `'${String(i).padStart(largo, 'x')}'`).join(',')}]`;
await assert.rejects(() => tema("'ab'", "array['hola']", "array['Una regla']"), /check|violates/i, 'un nombre de 2 letras');
await assert.rejects(() => tema(`'${'n'.repeat(41)}'`, "array['hola']", "array['Una regla']"), /check|violates/i, 'un nombre de 41 letras');
await assert.rejects(() => tema("'Ok1'", "array[]::text[]", "array['Una regla']"), /check|violates/i, 'un tema sin ninguna palabra');
await assert.rejects(() => tema("'Ok2'", lista(11), "array['Una regla']"), /check|violates/i, 'más de 10 palabras');
await assert.rejects(() => tema("'Ok3'", "array['ab']", "array['Una regla']"), /entre 3 y 30/, 'una palabra de 2 letras');
await assert.rejects(() => tema("'Ok4'", `array['${'p'.repeat(31)}']`, "array['Una regla']"), /entre 3 y 30/, 'una palabra de 31 letras');
await assert.rejects(() => tema("'Ok5'", "array['hola']", "array['ab']"), /entre 3 y 300/, 'una regla de 2 letras');
await assert.rejects(() => tema("'Ok6'", "array['hola']", `array['${'r'.repeat(301)}']`), /entre 3 y 300/, 'una regla de 301 letras');
await assert.rejects(() => tema("'Ok7'", "array['hola']", "'{}'"), /check|violates/i, 'un tema sin ninguna regla');
await assert.rejects(() => tema("'Ok8'", "array['hola']", lista(6), lista(5)), /check|violates/i, 'más de 10 reglas entre Siempre y Nunca');
// Justo en el borde, sí: 3 y 30 letras, 3 y 300, y 10 reglas repartidas.
await tema("'Ok9'", `array['abc','${'p'.repeat(30)}']`, `array['abc','${'r'.repeat(300)}']`, lista(8));

// El tope de 5 temas: ya hay 2 (Garantía y Ok9); caben 3 más y el sexto se rechaza en la base.
for (const n of ['A1', 'B2', 'C3']) await tema(`'Tema ${n}'`, "array['hola']", "array['Una regla']");
await assert.rejects(
  () => tema("'Tema seis'", "array['hola']", "array['Una regla']"),
  /5 temas/,
  'el sexto tema se rechaza en la base, no solo en el panel');
assert.equal(
  (await comoAna(`update public.lr_agente_temas set nombre = 'Garantía editada' where nombre = 'Garantía' returning 1`)).length,
  1, 'editar un tema no cuenta contra el tope');
await assert.rejects(
  () => comoAna(`update public.lr_agente_temas set palabras = array['ab'] where nombre = 'Garantía editada'`),
  /entre 3 y 30/, 'y las longitudes también se vigilan al editar');
assert.equal(
  (await q(`select count(*)::int n from public.lr_agente_temas where tenant_id = $1`, [norte]))[0].n, 1,
  'los temas de Norte no cuentan para el tope de Ana: cada cuenta tiene el suyo');

// ── 6. Alguien sin cuenta no ve nada ───────────────────────────────────────
// El caso del que se registra y todavía no tiene cliente: tiene sesión válida y cero pertenencias.
// Si el portero devolviera «todos» ante una lista vacía, este sería el agujero.
await db.exec(`set role authenticated; set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';`);
const deNadie = (await db.query(`select count(*)::int n from public.lr_suite_agenda_conversaciones`)).rows[0].n;
await db.exec(`reset role; reset request.jwt.claim.sub;`);
assert.equal(deNadie, 0, 'un usuario recién registrado, sin cliente todavía, no ve ninguna conversación');

// ── 6.b Las tablas de cuentas ──────────────────────────────────────────────
// Lo que la app pregunta nada más entrar. Si esto falla, no sabe si enseñar la bandeja o la
// pantalla del primer número, y acabaría diciéndole a un cliente que conecte un número que ya tiene.
const miCuenta = await comoAna(`select tenant_id, rol from public.lr_agente_miembros`);
assert.equal(miCuenta.length, 1, 'Ana ve su pertenencia, una sola');
assert.equal(miCuenta[0].tenant_id, sur, 'y es la de Clínica Sur');
assert.equal(miCuenta[0].rol, 'admin', 'con su rol, que es de donde salen los permisos');

const misTenants = await comoAna(`select id, nombre from public.lr_agente_tenants`);
assert.deepEqual(misTenants.map((t) => t.nombre), ['Clínica Sur'],
  'y ve su cuenta, no el catálogo de clientes de la agencia');

// ── 6.b bis El plan se lee y no se toca ───────────────────────────────────
// Ana tiene que ver su plan y sus topes: son lo que compró y lo que le queda. Lo que no puede es
// cambiarlos, y aquí se prueba intentándolo de verdad en vez de confiar en que el permiso está.
// Si alguien concede UPDATE sobre esta tabla «para que el cliente edite el nombre del negocio»,
// esto se cae — porque con ese permiso se edita también el plan: RLS filtra filas, no columnas.
const miPlan = await comoAna(`select plan, plan_activo, limite_leads, limite_tokens from public.lr_agente_tenants`);
assert.equal(miPlan.length, 1, 'Ana ve el plan de su cuenta');
assert.equal(miPlan[0].plan, 'sin_plan', 'que nace sin plan, no con uno de regalo');
assert.equal(miPlan[0].plan_activo, false, 'y sin pagar');

await assert.rejects(
  () => comoAna(`update public.lr_agente_tenants set plan_activo = true, plan = 'escala',
                        limite_leads = 999999, limite_tokens = 999999999`),
  /permission denied|permiso/i,
  'y no puede regalarse el plan Escala desde el navegador');

// `activo` es otra cosa y tiene que seguir siéndolo: dice si Lima Retail habilitó la cuenta, y vino
// en true desde la migración del multicliente. Si alguien lo reutilizara para el pago, toda cuenta
// que ya existe pasaría a parecer un plan pagado.
const habilitada = await q(`select activo, plan_activo from public.lr_agente_tenants where id = '${sur}'`);
assert.equal(habilitada[0].activo, true, 'la cuenta está habilitada');
assert.equal(habilitada[0].plan_activo, false, 'y aun así no tiene plan pagado: son dos preguntas distintas');

// ── 6.c El token del otro, que es lo más grave que se puede escapar ────────
// Con el token de un cliente se le escribe a SUS consumidores haciéndose pasar por él. Por eso
// lr_agente_numeros no se abre a authenticated ni para leer el número propio: RLS filtra filas, no
// columnas, así que conceder select «solo para ver el número» entrega el token en la misma fila.
await assert.rejects(
  () => comoAna(`select token from public.lr_agente_numeros`),
  /permission denied|permiso/i,
  'ni su propio número puede leer: en esa tabla está el token');

// Y la comprobación que no depende de cómo esté escrita la consulta: que no haya ni un permiso
// concedido sobre esa tabla. Una política bien escrita no sirve de nada si alguien hizo un grant.
const permisos = await q(`select privilege_type from information_schema.role_table_grants
                          where table_schema='public' and table_name='lr_agente_numeros'
                            and grantee in ('anon','authenticated')`);
assert.equal(permisos.length, 0, 'la tabla del token no tiene ni un permiso para anon ni authenticated');

// ── 7. Y anon no llega a la tabla ──────────────────────────────────────────
await db.exec(`set role anon;`);
await assert.rejects(
  () => db.query(`select 1 from public.lr_suite_agenda_conversaciones`),
  /permission denied|permiso/i,
  'con la clave anónima y sin sesión no se llega ni a mirar');
await db.exec(`reset role;`);

// ── 8. La doble llave del gasto ────────────────────────────────────────────
// Lo que se prueba aquí no es que la función devuelva lo que devuelve: es la regla de negocio que
// decidimos, que tiene una asimetría a propósito. El tope de LEADS cierra la puerta a uno nuevo
// pero no corta una conversación empezada —un negocio que paga no puede quedarse a medias de una
// negociación porque entró el lead 151—, y el tope de TOKENS corta todo, porque sin tokens no hay
// modelo al que preguntar. Esa diferencia es la que se rompería sola en una refactorización.
const abrir = async (tenant, waId) =>
  (await q(`select public.lr_agente_abrir_atencion('${tenant}', '${waId}') as v`))[0].v;

assert.equal((await abrir(sur, '51999000001')).motivo, 'plan_inactivo',
  'sin plan pagado no se gasta un token en nadie');

// El plan, con topes de juguete para poder llegar a ellos. `vigente_hasta` a diez días vista deja el
// periodo abierto en [hoy - 20 días, hoy + 10], que es donde estamos.
await q(`update public.lr_agente_tenants
            set plan = 'emprendedor', plan_activo = true, limite_leads = 2, limite_tokens = 1000,
                vigente_hasta = now() + interval '10 days'
          where id = '${sur}'`);

const primero = await abrir(sur, '51999000001');
assert.equal(primero.ok, true, 'con plan al día se atiende');
assert.equal(primero.lead_nuevo, true, 'y el primer mensaje de un número cuenta como lead');

assert.equal((await abrir(sur, '51999000001')).lead_nuevo, false,
  'el segundo mensaje del mismo número NO vuelve a contar: un lead es una persona, no un mensaje');

assert.equal((await abrir(sur, '51999000002')).lead_nuevo, true, 'otro número, otro lead');

const tercero = await abrir(sur, '51999000003');
assert.equal(tercero.ok, false, 'con el cupo lleno, un número nuevo no pasa');
assert.equal(tercero.motivo, 'sin_leads');

assert.equal((await abrir(sur, '51999000001')).ok, true,
  'pero a quien ya contaba se le sigue atendiendo: la conversación empezada se termina');

// Y el cupo del vecino no se toca: los contadores son por cuenta, no del proyecto.
await q(`update public.lr_agente_tenants
            set plan = 'negocio', plan_activo = true, limite_leads = 500, limite_tokens = 1000000,
                vigente_hasta = now() + interval '10 days'
          where id = '${norte}'`);
assert.equal((await abrir(norte, '51999000003')).ok, true,
  'el tope que llenó una cuenta no frena a la otra');

// Los tokens, en cambio, cortan también lo empezado.
await q(`select public.lr_agente_anotar_consumo('${sur}', 1000, 0.42)`);
const sinTokens = await abrir(sur, '51999000001');
assert.equal(sinTokens.ok, false);
assert.equal(sinTokens.motivo, 'sin_tokens',
  'sin tokens no hay matiz: se para también la conversación empezada');

// Renovar mueve la ventana y con ella el contador. Es lo que escribe el webhook de Mercado Pago
// cuando llega el cobro del mes: `vigente_hasta = now() + 30 días`.
await q(`update public.lr_agente_tenants set vigente_hasta = now() + interval '30 days' where id = '${sur}'`);
const renovado = await abrir(sur, '51999000003');
assert.equal(renovado.ok, true, 'al renovar, el periodo nuevo empieza con el contador a cero');
assert.equal(renovado.lead_nuevo, true, 'y quien no cabía el mes pasado entra este');

// El periodo viejo se queda como historia, que es con lo que se discute una factura.
const periodos = await q(`select count(*)::int as n from public.lr_agente_consumo where tenant_id = '${sur}'`);
assert.equal(periodos[0].n, 2, 'el consumo del periodo anterior no se borra al renovar');

// Vencido es distinto de inactivo, y se cuenta distinto: uno no pagó nunca, al otro se le pasó.
await q(`update public.lr_agente_tenants set vigente_hasta = now() - interval '1 day' where id = '${sur}'`);
assert.equal((await abrir(sur, '51999000001')).motivo, 'plan_vencido');

// ── 8.b Lo que el contador no enseña ───────────────────────────────────────
// En esas tablas está el costo en dólares de cada llamada, que es nuestro margen. El cliente ve su
// consumo por una función que devuelve lo suyo y deja el costo fuera, no leyendo la tabla.
for (const tabla of ['lr_agente_consumo', 'lr_suite_agente_uso', 'lr_agente_leads_periodo']) {
  await assert.rejects(
    () => comoAna(`select * from public.${tabla}`),
    /permission denied|permiso/i,
    `${tabla} no se lee desde una sesión de cliente`);
}

// ── 8.bis La bitácora admite los orígenes que el motor escribe ─────────────
// Venía de la Suite: el CHECK admitía cinco orígenes y el motor escribe siete. Los dos que
// sobraban —«datos» y «voz»— los rechazaba la base, y como `anotar()` se traga el error para no
// cortar la conversación, esos apuntes no se escribían nunca. O sea que el rastro faltaba justo
// cuando fallaba leer los criterios o transcribir una nota de voz, que es cuando se va a buscar.
for (const origen of ['webhook', 'claude', 'validacion', 'calendar', 'panel', 'datos', 'voz']) {
  await db.query(
    `insert into public.lr_suite_agenda_log(tenant_id, nivel, origen, evento) values($1,'info',$2,'prueba')`,
    [sur, origen]);
}
const apuntes = await q(`select count(*)::int as n from public.lr_suite_agenda_log where evento='prueba'`);
assert.equal(apuntes[0].n, 7, 'los siete orígenes que usa el motor caben en la bitácora');

// Y uno inventado sigue sin caber: el CHECK se amplía, no se quita.
await assert.rejects(
  () => db.query(`insert into public.lr_suite_agenda_log(tenant_id, nivel, origen, evento)
                  values('${sur}','info','inventado','prueba')`),
  /check|restricción|constraint/i,
  'un origen que nadie escribe sigue rechazado');

// ── 8.c Y que no quede rastro del cliente cero ─────────────────────────────
// Es la diferencia entre la Suite y el producto que más caro saldría: allí una fila sin `tenant_id`
// es de Lima Retail y acierta; aquí tiene que fallar, porque «no sé de quién es» no puede resolverse
// guardándola en la cuenta de otro.
await assert.rejects(
  () => q(`insert into public.lr_suite_agenda_conversaciones(wa_id) values('51999888777')`),
  /tenant_id/i,
  'una conversación sin cliente revienta en vez de caer en la cuenta plantilla');

console.log('PASS aislamiento del producto: Ana ve su conversación y ninguna de la otra cuenta —ni ' +
  'listando, ni filtrando por el tenant ajeno, ni buscando por texto, ni contando—, no puede ' +
  'escribir ni borrar en casa ajena, no puede mover una conversación suya a otra cuenta, un ' +
  'usuario sin cliente no ve nada y anon no llega a la tabla. Ve su pertenencia y su cuenta, y no ' +
  'las de nadie más. El token de WhatsApp no se lee desde una sesión de cliente, ni el propio, y ' +
  'esa tabla no tiene ni un permiso concedido. Y el portero del producto se niega a instalarse ' +
  'donde vive el de la agencia.');
