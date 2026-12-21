# Instalar el esquema en el proyecto del producto

Para el proyecto de Supabase de `agente.limaretail.com`. **No para el de la agencia** — ver la
cabecera de `00-portero.sql`.

## La forma corta

**Pega `INSTALAR-TODO.sql` entero en el editor SQL y córrelo sin nada seleccionado.** Lleva los
pasos de abajo en orden, incluido el último, que revienta si algo quedó a medias.

Trece pegadas son trece oportunidades de dejarse media selección; una sola es una.

Ese archivo está generado: si cambias alguno de los `.sql`, vuelve a correr `node
armar-instalacion.mjs` desde esta carpeta. No hace falta acordarse —
`tests/producto/producto-instalacion.mjs` comprueba que coincida con sus fuentes y además lo instala en
una base limpia—, pero si lo editas a mano, el próximo que lo regenere borrará tu cambio.

El resto de este documento explica qué hace cada paso y por qué están en ese orden, que es lo que
hay que leer antes de cambiar algo.

## La trampa, antes del orden

`agenda.sql` y la migración del multicliente son archivos de LR Suite, y **los dos exigen que exista
`is_lr_suite_pending_user()`**: `agenda.sql` se niega a instalarse sin él (línea 290) y la migración
lo usa en sus políticas. Pero en este proyecto esa función **no debe existir**, y `00-portero.sql`
se niega a instalarse si la encuentra.

O sea que no se puede instalar en el orden obvio. La salida es un portero **provisional** que vive
solo durante la instalación y se borra antes de poner el de verdad.

**Y ese provisional devuelve `false`, no `true`.** Es la decisión que importa de este archivo: si
devolviera `true` y alguien parase la instalación a mitad —se cae la conexión, el editor ejecuta
solo media selección—, todas las tablas quedarían abiertas a cualquiera con sesión. Devolviendo
`false`, una instalación a medias queda **cerrada**: no funciona nada, que es el fallo correcto.
Nadie se queda con una base abierta creyendo que terminó.

## El orden

Cada paso es un archivo entero. Ejecútalos **completos**, uno a uno.

**1. El portero provisional.**

```sql
create function public.is_lr_suite_pending_user() returns boolean
  language sql stable as $$ select false $$;
create function public.lr_suite_tiene_modulo(p_modulo text) returns boolean
  language sql stable as $$ select false $$;
create function public.lr_suite_tiene_modulo(p_modulos text[]) returns boolean
  language sql stable as $$ select false $$;
```

Son tres, no una: desde los permisos por módulo, `agenda.sql` exige también las dos
`lr_suite_tiene_modulo` (las del `perfiles.sql` de usuarios-claves, que aquí tampoco deben existir).
Todas devuelven `false` por la misma razón.

**2. `producto/agenda/agenda.sql`** (copia del que vive en el repositorio de LR Suite) — crea las nueve tablas de
la agenda y sus funciones.

**3. `producto/agenda/20261209093000_agente_multicliente.sql`** — añade `tenant_id`, la clave
compuesta `(tenant_id, wa_id)` y las tres tablas de cuentas.

**4. Quitar los provisionales.** A partir de aquí ya no deben existir en este proyecto:

```sql
drop function public.lr_suite_tiene_modulo(text) cascade;
drop function public.lr_suite_tiene_modulo(text[]) cascade;
drop function public.is_lr_suite_pending_user() cascade;
```

El `cascade` se lleva por delante las políticas que lo usaban, que son las que vamos a sustituir.

**5. `00-portero.sql`** — `lr_agente_mis_tenants()`, el portero del producto.

**6. `10-politicas.sql`** — las cuatro políticas sobre las nueve tablas de la agenda.

**7. `20-cuentas.sql`** — `lr_agente_tenants` y `lr_agente_miembros`, y deja cerrada
`lr_agente_numeros`, donde vive el token de WhatsApp de cada cliente.

**8. `30-planes.sql`** — las seis columnas del plan en `lr_agente_tenants`, y deja esa tabla en
solo lectura para el cliente: sin eso podría ponerse `activo = true` desde el navegador.

**9. `40-motor.sql`** — lo que necesita el motor del agente: los criterios del revisor, las corridas,
el historial de consumo y el contador del periodo con la doble llave del gasto. Y desarma al cliente
cero, que en la Suite es un respaldo y aquí sería la cuenta donde acaban los datos de quien se olvide
de decir de quién son.

**10. `50-modulos.sql`** — los módulos del agente (`catalogo`, `cobro`, `pedido`, `humano`): la tabla
`lr_agente_modulos_reglas` con las reglas «Siempre / Nunca» de cada módulo (tope de 10 por módulo, puesto por un
trigger y no solo por el panel) y la columna `modulos_activos` en `lr_suite_agenda_config`. El interruptor
va ahí y no en `lr_agente_tenants` porque esa tabla es de solo lectura para el cliente. Es idempotente: en un
proyecto que ya tiene el esquema se puede correr solo.

**11. `60-temas.sql`** — los temas propios del agente: la tabla `lr_agente_temas` (hasta 5 por cuenta; cada uno con
sus palabras de activación y de 1 a 10 reglas «Siempre / Nunca»). Un trigger pone el tope y las longitudes, para que
valgan también para quien escriba sin pasar por el panel. Es idempotente.

**12. `supabase/sql/350-pedir-nombre.sql`** (es el mismo archivo que se corre a mano; no hay copia) — dos columnas en `lr_suite_agenda_config`: `pedir_nombre` (apagada por defecto: con ella en
true, la primera respuesta de una conversación nueva es solo la pregunta del nombre) y `pregunta_nombre` (cómo lo
pregunta el negocio, hasta 200 letras). Es idempotente.

**13. `99-comprobar.sql`** — revienta si falta algo. **No te saltes este paso.**

## Por qué el último paso no es opcional

**El editor SQL de Supabase ejecuta solo lo que está seleccionado.** Si te dejas media selección sin
querer, contesta «Success» y la instalación queda a medias sin un solo aviso. En LR Suite eso se
resuelve aplicando las migraciones con el workflow «Aplicar una migración» en vez de pegar SQL a
mano, y este proyecto todavía no tiene ese workflow.

Mientras no lo tenga, `99-comprobar.sql` es lo que convierte ese silencio en un error: comprueba el
portero, que el de la agencia no esté, las diecinueve tablas, las 50 políticas, la tabla de reglas por módulo con su tope, la de temas con su trigger, las columnas del plan,
que la doble llave del gasto esté en pie, que ninguna tabla conserve el default del cliente cero y que
la tabla del token siga cerrada.

Ese 50 no es un número calculado a mano: `tests/producto/producto-aislamiento.mjs` ejecuta esta misma
comprobación sobre una base de verdad, así que si algún archivo deja de crear lo que crea hoy, la
prueba se cae antes de que nadie publique una comprobación que no comprueba.

## Después

Las tablas quedan vacías: no hay clientes ni conversaciones. La app enseñará la pantalla de
«Conecta tu primer número» a quien entre, que es lo correcto.

Dar de alta el primer cliente es otra cosa y no se hace a mano aquí: hay un alta que verifica el
número contra Meta antes de escribir nada. Vive en la Edge Function `whatsapp`, que todavía no está
desplegada en este proyecto.
