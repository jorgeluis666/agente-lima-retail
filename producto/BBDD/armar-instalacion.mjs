// Arma INSTALAR-TODO.sql: los nueve pasos de INSTALAR.md en un solo archivo, en orden.
//
// Por qué existe: el editor SQL de Supabase ejecuta solo lo que está seleccionado y contesta
// «Success» igual. Nueve pegadas son nueve oportunidades de dejarse media selección; una sola es una.
//
// Se corre desde esta carpeta:  node armar-instalacion.mjs
//
// Y no hace falta acordarse de correrlo: tests/producto/producto-aislamiento.mjs comprueba que el
// archivo armado coincide con lo que sale de aquí. Si alguien cambia un .sql y no regenera, la
// prueba se cae — que es la única defensa que funciona contra un archivo generado que se queda
// viejo mientras todo el mundo cree que está al día.
import {readFileSync, writeFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

// Las rutas son relativas a esta carpeta (producto/BBDD). El paso 12 es el SQL 350 del Agente, que es el
// mismo archivo que se corre a mano: aquí no hay copia.
const RAIZ = '../';

// El portero provisional devuelve false, no true: si la instalación se corta a mitad, la base queda
// CERRADA y no abierta. El razonamiento largo está en INSTALAR.md.
const PROVISIONAL = `-- ── Paso 1: el portero provisional ─────────────────────────────────────────
-- Viven solo durante esta instalación. \`agenda.sql\` se niega a instalarse sin las tres llaves de
-- LR Suite (is_lr_suite_pending_user y las dos lr_suite_tiene_modulo, que añadieron los permisos
-- por módulo) y la migración del multicliente usa la primera en sus políticas. Devuelven false
-- para que una instalación a medias deje la base cerrada: no funciona nada, que es el fallo
-- correcto.
create or replace function public.is_lr_suite_pending_user() returns boolean
  language sql stable as $provisional$ select false $provisional$;
create or replace function public.lr_suite_tiene_modulo(p_modulo text) returns boolean
  language sql stable as $provisional$ select false $provisional$;
create or replace function public.lr_suite_tiene_modulo(p_modulos text[]) returns boolean
  language sql stable as $provisional$ select false $provisional$;
`;

const QUITAR = `-- ── Paso 4: fuera los provisionales ────────────────────────────────────────
-- A partir de aquí no deben existir en este proyecto. El cascade se lleva las políticas que los
-- usaban, que son justo las que sustituyen los pasos 5 a 7.
drop function public.lr_suite_tiene_modulo(text) cascade;
drop function public.lr_suite_tiene_modulo(text[]) cascade;
drop function public.is_lr_suite_pending_user() cascade;
`;

const PASOS = [
  ['Paso 1', null, PROVISIONAL],
  ['Paso 2', RAIZ + 'agenda/agenda.sql', null],
  ['Paso 3', RAIZ + 'agenda/20261209093000_agente_multicliente.sql', null],
  ['Paso 4', null, QUITAR],
  ['Paso 5', '00-portero.sql', null],
  ['Paso 6', '10-politicas.sql', null],
  ['Paso 7', '20-cuentas.sql', null],
  ['Paso 8', '30-planes.sql', null],
  ['Paso 9', '40-motor.sql', null],
  ['Paso 10', '50-modulos.sql', null],
  ['Paso 11', '60-temas.sql', null],
  ['Paso 12', RAIZ + '../supabase/sql/350-pedir-nombre.sql', null],
  ['Paso 13', '99-comprobar.sql', null],
];

export function armar() {
  const trozos = [
    `-- INSTALAR-TODO.sql — los pasos de INSTALAR.md, en orden, en un solo archivo.
--
-- ⚠️ ESTE ARCHIVO NO SE APLICA AL PROYECTO DE LA AGENCIA. ⚠️
-- Va al proyecto de Supabase de agente.limaretail.com y a ninguno más. Aplicado al de
-- suite.limaretail.com reemplazaría las políticas de la Suite por otras que preguntan por una
-- pertenencia que ahí no existe, y la Suite se quedaría sin ver sus propios datos.
--
-- GENERADO por armar-instalacion.mjs. No lo edites a mano: cambia el .sql que corresponda y vuelve
-- a correr  node armar-instalacion.mjs  desde producto/BBDD/.
--
-- Cómo se ejecuta: pégalo ENTERO en el editor SQL y córrelo sin nada seleccionado. El editor
-- ejecuta solo la selección si hay una, así que una selección a medias instala a medias y contesta
-- «Success» igual. El último paso es lo que convierte ese silencio en un error.
`,
  ];

  for (const [nombre, ruta, texto] of PASOS) {
    const cuerpo = texto ?? readFileSync(new URL(ruta, import.meta.url), 'utf8');
    const de = ruta ? `  (${ruta.replace(/^(\.\.\/)+/, '')})` : '';
    trozos.push(`\n\n-- ═══════════════════════════════════════════════════════════════════════════
-- ${nombre}${de}
-- ═══════════════════════════════════════════════════════════════════════════\n${cuerpo.trimEnd()}\n`);
  }

  return trozos.join('');
}

// Solo escribe si lo corres tú; la prueba lo importa y compara sin tocar el disco.
// `pathToFileURL` y no una plantilla a mano: en Windows la ruta trae barras invertidas y espacios,
// que en una URL van codificados, así que la comparación ingenua nunca coincide y el archivo se
// quedaría sin escribir en silencio.
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const salida = new URL('INSTALAR-TODO.sql', import.meta.url);
  writeFileSync(salida, armar(), 'utf8');
  console.log('INSTALAR-TODO.sql armado:', armar().split('\n').length, 'líneas');
}
