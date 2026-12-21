# `producto/` — el Agente como producto aparte

Esto **no es un módulo de LR Suite**. Es el esquema del producto que vive en
`agente.limaretail.com`, con su propio proyecto de Supabase, separado del de la agencia.

> ⚠️ **Nada de esta carpeta se aplica a la base de `suite.limaretail.com`.** Está fuera de
> `supabase/migrations/` a propósito, para que el workflow «Aplicar una migración» no lo encuentre.
> Aplicado al proyecto de la agencia, reemplazaría las políticas de la Suite por otras que preguntan
> por una pertenencia que ahí no existe, y la Suite se quedaría sin ver sus propios datos.

El plano de todo esto —qué se mueve, qué falta construir y las decisiones abiertas— está en
`private/producto-agente-standalone.md`, que no se publica porque el repositorio es público.

## Qué hay aquí

**`BBDD/INSTALAR.md` es por dónde se empieza**: el orden de los archivos y la trampa que tiene
—`agenda.sql` y la migración del multicliente exigen el portero de la Suite, que aquí no debe
existir, así que hace falta un portero provisional que se borra antes de poner el de verdad, y que
devuelve `false` para que una instalación a medias quede cerrada y no abierta.

- `BBDD/00-portero.sql` — `lr_agente_mis_tenants()`, el portero del producto.
- `BBDD/10-politicas.sql` — las cuatro políticas sobre las nueve tablas de la agenda.
- `BBDD/20-cuentas.sql` — las tablas de cuentas, y deja cerrada `lr_agente_numeros`, donde vive el
  token de WhatsApp de cada cliente.
- `BBDD/50-modulos.sql` — las reglas «Siempre / Nunca» por módulo del agente y el interruptor por módulo.
  Va en `lr_suite_agenda_config`, no en `lr_agente_tenants`, que el cliente no puede escribir.
- `BBDD/60-temas.sql` — los temas propios: reglas «Siempre / Nunca» que solo se activan cuando el cliente escribe
  ciertas palabras (hasta 5 por cuenta, con su tope puesto por un trigger).
- `BBDD/70-stock.sql` — pares disponibles por producto. **No va en el instalador**: se corre solo sobre el proyecto del Agente,
  después de `180-ecommerce.sql` y `240-productos-guiados.sql` de su repo, que son quienes crean la tabla que toca.
- `BBDD/80-pedir-nombre.sql` — pedir el nombre del cliente al empezar (dos columnas en `lr_suite_agenda_config`, apagado por defecto).
- `BBDD/90-descuento-combo.sql` — descuento por llevar varios modelos. **No va en el instalador**: se corre solo sobre el proyecto del Agente,
  después de 180, 200, 240, 260 y 340 de su repo, que crean las tablas y la función que reemplaza.
- `BBDD/100-audios-de-temas.sql` — nota de voz por tema. **No va en el instalador**: se corre solo sobre el proyecto del Agente,
  después de 180 y 330 de su repo.
- `BBDD/99-comprobar.sql` — revienta si la instalación quedó a medias. No es opcional: el editor
  SQL de Supabase ejecuta solo lo seleccionado y contesta «Success» igual.

**El portero es la única diferencia de fondo entre el laboratorio y el producto.** En la Suite,
`is_lr_suite_pending_user()` pregunta «¿eres uno de estos dos correos?», que es correcto para una
herramienta de dos personas. Aquí los usuarios son clientes, así que el portero no devuelve un sí o
un no: `lr_agente_mis_tenants()` devuelve **de qué clientes eres miembro**, y cada política compara
el `tenant_id` de la fila contra esa lista. El aislamiento está dentro de la comparación.

`10-politicas.sql` conserva a propósito la forma del bucle de `producto/agenda/agenda.sql`
—líneas 295-322—, para que la diferencia entre los dos quepa en una línea y se pueda leer de un
vistazo, en vez de ser dos ficheros que se van separando solos.

## Si portas más tablas

Portar las políticas de una tabla son **dos cambios, no uno**, y el segundo es el que se olvida:

1. El predicado, de `is_lr_suite_pending_user()` a `tenant_id in (select
   public.lr_agente_mis_tenants())`.
2. **La guarda de instalación.** `agenda.sql:290` se niega a instalarse si el portero de la Suite no
   existe. Si solo cambias el predicado, el instalador aborta en la primera línea pidiendo una
   función que en este proyecto no debe existir, y no te enteras hasta que lo corres.

Y el atajo que no hay que tomar, porque sale solo: definir aquí una función con el nombre viejo que
signifique «es miembro de alguna cuenta». Todo pasaría sin tocar una línea y cada cliente leería las
conversaciones de los demás, porque ese predicado no mira el `tenant_id`.

Eso no es una advertencia teórica: `tests/producto/producto-aislamiento.mjs` se cae en su primera
comprobación si alguien lo introduce. La prueba carga estos archivos de verdad, no una maqueta, entra
como un cliente con una sesión real —no como `service_role`, que se salta la RLS— e intenta la fuga
por las cuatro operaciones: leer, escribir, mover una conversación a otra cuenta y borrar.

## Lo que todavía no está aquí

Las 16 tablas de `lr_acrm_*` —la bandeja— siguen con sus políticas en sus propias migraciones y no
salen de este bucle. Cuando se porten, entran en la lista de `10-politicas.sql`.
