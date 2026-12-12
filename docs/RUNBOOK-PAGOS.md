# Runbook: los cobros con Mercado Pago

Qué mirar cuando alguien paga y su cuenta no se activa, y cómo probar un cobro completo sin tocar
el dinero de verdad.

---

## 1. Cómo funciona, en una pantalla

```
El cliente pulsa «Activar Negocio»
        │
        ▼
crear-suscripcion  (JWT: la cuenta y el correo salen de ahí, no del cuerpo)
        │  0. ¿no tiene cuenta de cliente? se le crea aquí mismo (alta automática)
        │  1. ¿ya tiene una suscripción cobrando?  → 409, que lo arreglemos nosotros
        │  2. cancela las que dejó a medias
        │  3. POST /preapproval  ──────────────────────────► Mercado Pago
        │       external_reference = tenant_id                 devuelve id + init_point
        │       transaction_amount = el precio de planes.js
        │       status = pending
        │  4. escribe la fila en lr_agente_suscripciones  ← ESTO es lo que dice qué plan compró
        │     (si falla: cancela en Mercado Pago y no devuelve enlace)
        ▼
El navegador va al init_point, el cliente pone su tarjeta en Mercado Pago
        │
        ▼
webhook-mercadopago  ◄────── notificación «subscription_preapproval»
        │  pregunta a Mercado Pago por ese id (no se cree nada del cuerpo)
        │  busca el plan, en este orden:
        │    1. lr_agente_suscripciones por mp_preapproval_id      ← el normal
        │    2. preapproval_plan_id                                ← los enlaces mpago.la viejos
        │    3. external_reference → la cuenta, pero no el plan    → huérfano
        │    4. payer_email                                        → huérfano
        ▼
lr_agente_tenants: plan, plan_activo, limite_leads, limite_tokens, vigente_hasta (+30 días)
```

El botón «Ya pagué, verificar mi plan» (`verificar-suscripcion`) hace lo mismo a petición del
cliente, por si la notificación se perdió: mira las suscripciones de SU cuenta y, si alguna está
`authorized`, aplica el plan.

**Lo que no se hace nunca: deducir el plan del importe.** Subir precios, hacer un descuento o que
Mercado Pago informe el neto dejaría de reconocerlo, y entonces el cliente paga y no se le activa
nada sin un solo error. Antes huérfano que adivinado.

---

## 2. Los secretos

En Supabase → Edge Functions → Secrets, del proyecto del producto:

| Secreto | Para qué |
| --- | --- |
| `MP_ACCESS_TOKEN` | el token de producción. Lo usan las tres funciones |
| `MP_ACCESS_TOKEN_TEST` | opcional, el `TEST-…` de la misma aplicación. Solo lo usan las cuentas con `mp_prueba = true` |
| `MP_WEBHOOK_SECRET_TEST` | la clave de firma del **modo pruebas**. Mercado Pago da una por modo y firma cada aviso con la del suyo; con una sola, los del otro se rechazan con `el hash no coincide` |
| `MP_PAYER_EMAIL_TEST` | va con el anterior: el correo del usuario de prueba que paga. Sin él, Mercado Pago contesta `Both payer and collector must be real or test users` |
| `MP_WEBHOOK_SECRET` | la clave de firma de los webhooks. Mientras falte, el webhook trabaja sin comprobar la firma y lo dice en cada llamada |

El token de producción y el de prueba **conviven**. Cambiar `MP_ACCESS_TOKEN` por uno de prueba
dejaría los cobros reales ciegos, y era el motivo por el que esto no se podía probar antes.

---

## 3. Probar un cobro completo, en Sandbox

Nada de esto pasa cerca de una cuenta de cliente. El entorno lo decide `mp_prueba`, que solo se
pone por SQL.

### 3.1 Una vez

1. **Token de prueba.** Mercado Pago → tu aplicación → Credenciales de prueba → copia el
   *Access Token* (empieza por `TEST-`). Ponlo en Supabase como `MP_ACCESS_TOKEN_TEST`.
   No hace falta tocar `MP_ACCESS_TOKEN`.
2. **Cuenta de prueba compradora.** Mercado Pago → Integraciones → Cuentas de prueba → *Crear
   cuenta de prueba*. País **Perú**, con saldo ficticio. Guarda el usuario y la contraseña que te
   da: con eso se entra a pagar.

   Su correo —el del tipo `test_user_…@testuser.com`— va en Supabase como `MP_PAYER_EMAIL_TEST`.
   Mercado Pago exige que el pagador y el cobrador sean los dos del mismo mundo: con el correo
   real de la cuenta, rechaza la suscripción con *«Both payer and collector must be real or test
   users»* y un 400 que no dice dónde mirar.
3. **Una cuenta de prueba en el producto.** Regístrate en `agente.limaretail.com` con un correo
   tuyo, y después, en el editor SQL:

   ```sql
   update public.lr_agente_tenants set mp_prueba = true where clave = 'LA_CUENTA_DE_PRUEBA';
   ```

   Comprueba que no te has equivocado de cuenta antes de seguir:

   ```sql
   select clave, plan, plan_activo, mp_prueba from public.lr_agente_tenants order by created_at;
   ```

### 3.2 La prueba, paso a paso

1. **Antes de nada, que la API de prueba responda.** Es lo primero que puede fallar y lo más barato
   de descubrir: la documentación de Suscripciones no promete en ninguna parte que `preapproval`
   funcione con un token `TEST-`. Entra en el panel con la cuenta de prueba, pulsa **Activar
   Emprendedor** y mira el registro de `crear-suscripcion`. Si contesta 502 y el registro dice que
   Mercado Pago rechazó la suscripción, el resto de la prueba no tiene sentido: lee el mensaje que
   quedó en el registro antes de seguir.
2. **La fila.** Si devolvió enlace, en la base tiene que haber quedado:

   ```sql
   select created_at, plan, precio, entorno, estado, mp_preapproval_id
     from public.lr_agente_suscripciones order by created_at desc limit 5;
   ```

   `entorno` tiene que decir `prueba`. Si dice `produccion`, la cuenta no estaba marcada y has
   creado una suscripción de verdad: cancélala en Mercado Pago antes de nada.
3. **Pagar.** En el `init_point`, inicia sesión con la **cuenta de prueba compradora** y autoriza la
   suscripción con una tarjeta de prueba de Mercado Pago.
4. **La notificación.** El registro de `webhook-mercadopago` tiene que mostrar `activado | cuenta:
   …`. Si no aparece nada, no llegó: pulsa «Ya pagué, verificar mi plan», que hace el mismo trabajo
   preguntando.
5. **El resultado.** La cuenta tiene que quedar así:

   ```sql
   select clave, plan, plan_activo, limite_leads, limite_tokens, vigente_hasta, mp_preapproval_id
     from public.lr_agente_tenants where mp_prueba;
   ```

   `plan_activo = true`, los topes del plan, `vigente_hasta` a treinta días y el
   `mp_preapproval_id` igual al de la fila del paso 2.
6. **Y que no haya huérfanos.** Si hay uno, la nota dice exactamente qué pasó:

   ```sql
   select created_at, estado, nota, payer_email from public.lr_agente_pagos_huerfanos
     order by created_at desc limit 5;
   ```

### 3.3 Al terminar

```sql
update public.lr_agente_tenants set mp_prueba = false where clave = 'LA_CUENTA_DE_PRUEBA';
```

Y da de baja la suscripción de prueba en Mercado Pago, o seguirá «cobrando» cada mes en el entorno
de prueba y llenando el registro de notificaciones.

---

## 4. Diagnóstico: pagó y no se le activó

Mira primero `lr_agente_pagos_huerfanos`. Si el pago está ahí, la nota lo explica:

| Nota | Qué pasó | Qué hacer |
| --- | --- | --- |
| `es de la cuenta X … pero no hay fila en lr_agente_suscripciones` | la suscripción se creó pero su fila no llegó a escribirse | sabemos la cuenta pero no el plan: míralo en Mercado Pago por el importe, y aplícalo a mano |
| `el plan «X» … ya no está en planes.js` | se borró o se renombró un plan que alguien tenía contratado | vuelve a poner esa clave en `_compartido/planes.js` |
| `el importe (N) no es el del plan X (M)` | el cobro no es el que se pidió | revisa en Mercado Pago qué se cobró antes de activar nada |
| `esa suscripción ya está asignada a otra cuenta` | dos cuentas pidiendo la misma suscripción | decidir de quién es; el índice único no deja que sea de las dos |
| `no hay cuenta con ese correo` | pagó alguien que no está registrado, o por un enlace viejo | busca la cuenta por el nombre y aplica el plan a mano |
| `pago por un enlace viejo y no hay cuenta con ese correo` | uno de los tres `mpago.la` | lo mismo |

Si **no** está en huérfanos y tampoco se activó, el pago no llegó a nuestras funciones. Mira:

1. El registro de `webhook-mercadopago`. Si no hay nada a esa hora, la notificación no llegó.
2. En Mercado Pago, la suscripción: ¿está `authorized` o se quedó en `pending`? `pending` es una
   suscripción empezada y no pagada, y no activa nada a propósito.
3. `notification_url` de esa suscripción, en Mercado Pago. Se la ponemos al crearla; si está vacía
   o apunta a otro sitio, la suscripción se creó por otro camino.

## 5. Activar un plan a mano

Cuando hay que resolver un huérfano. Es lo que hace `aplicarSuscripcion`, escrito a mano:

```sql
update public.lr_agente_tenants
   set plan = 'negocio',
       plan_activo = true,
       limite_leads = 500,
       limite_tokens = 10000000,
       vigente_hasta = now() + interval '30 days',
       mp_preapproval_id = 'EL_ID_DE_LA_SUSCRIPCION'
 where clave = 'LA_CUENTA';
```

Los topes tienen que ser los de `_compartido/planes.js`. Si no coinciden, el cliente paga por un
tope y la base le aplica otro, y el que se entera es él.

---

## 4 bis. Repetir el cobro de prueba

Una cuenta que ya pagó no puede volver a pagar: `crear-suscripcion` contesta 409 para no cobrar
dos veces. Para repetir la prueba hay que deshacer la activación.

**Primero, en Mercado Pago**, con el usuario de prueba comprador: *Mis suscripciones* → la de
«Agente Lima Retail» → cancelar. Si no se cancela, sigue viva y autorizada, y el botón de
verificar la encontraría otra vez. Además cobraría cada mes, lo cual en pruebas no duele pero
ensucia los avisos.

**Después, en la base:**

```sql
-- Deja la cuenta de prueba como estaba antes de pagar.
-- `and mp_prueba` es el seguro: sobre una cuenta de cliente de verdad, esto no hace nada.
update public.lr_agente_tenants
   set plan_activo = false,
       plan = 'sin_plan',
       limite_leads = 0,
       limite_tokens = 0,
       vigente_hasta = null,
       mp_preapproval_id = null
 where clave = 'bujorgeluis'
   and mp_prueba;

-- Y que las viejas no vuelvan a activarla: verificar-suscripcion se salta las canceladas.
update public.lr_agente_suscripciones s
   set estado = 'cancelled'
  from public.lr_agente_tenants t
 where t.id = s.tenant_id
   and t.clave = 'bujorgeluis'
   and t.mp_prueba
   and s.estado <> 'cancelled';
```

Cuando la prueba termine del todo, lo que devuelve la cuenta al mundo real:

```sql
update public.lr_agente_tenants set mp_prueba = false where clave = 'bujorgeluis';
```

---

## 5 bis. El alta automática

Registrarse solo crea un usuario en `auth.users`: no hay ningún disparador allí. La cuenta de
cliente (`lr_agente_tenants` + `lr_agente_miembros`) nace cuando el cliente pulsa **Activar**, en
`lr_agente_crear_mi_cuenta`, que llama `crear-suscripcion` con la clave de servicio.

- La `clave` sale del correo: `jorge.perez@tienda.com` → `jorge-perez`, y si ya existe, `-2`, `-3`…
  El nombre es ese mismo texto capitalizado, y se cambia después en Configuración.
- Hay un **candado por usuario** (`pg_advisory_xact_lock`): dos pulsaciones casi a la vez no crean
  dos cuentas. La segunda espera, ve la cuenta ya hecha y la devuelve.
- La función es `security definer` y **no la puede llamar el navegador**. Con permiso para
  `authenticated` sería una fábrica de cuentas.

Para ver quién se registró y todavía no ha pasado por caja:

```sql
select u.email, u.created_at, u.email_confirmed_at
  from auth.users u
 where not exists (select 1 from public.lr_agente_miembros m where m.user_id = u.id)
 order by u.created_at desc;
```

Que haya filas ahí es normal: son registros que no llegaron a pagar.

---

## 6. Lo que queda pendiente

- **Los tres planes y los tres enlaces `mpago.la` viejos siguen vivos** en Mercado Pago. No se
  borran hasta que la vía nueva haya cobrado de verdad al menos una vez: mientras existan, una
  suscripción hecha por ahí se sigue reconociendo (camino 2 del webhook).
- **`MP_WEBHOOK_SECRET` todavía no está comprobado contra una notificación real.** Mientras no lo
  esté, el webhook avisa en cada llamada de que no está verificando la firma.
- **Los otros módulos siguen sin saber qué hacer con un usuario sin cuenta.** El alta ocurre al ir
  a pagar, así que quien se registra y se va a Agenda o a Usuarios antes de pagar no tiene dónde
  guardar nada. Hoy ve el armazón vacío; conviene que lo diga mejor.
- **Cambiar de plan no está automatizado.** `crear-suscripcion` devuelve 409 a quien ya paga, a
  propósito: dos suscripciones autorizadas son dos cargos al mes. Se cambia dando de baja la
  anterior en Mercado Pago y volviendo a contratar.
