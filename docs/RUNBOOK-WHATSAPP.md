# Runbook de WhatsApp

Cómo se conecta un cliente de verdad y qué mirar cuando el agente no contesta. Escrito después de
pelearse con las dos cosas, así que lo que hay aquí pasó.

---

## 1. Los identificadores de Meta, que son cuatro y se confunden

| Qué es | Dónde se ve | Dónde vive aquí |
|---|---|---|
| **App ID** | Meta Developers → la app → Configuración | `lr-config.js` (`meta.appId`) y el secreto `META_APP_ID` |
| **App Secret** | Meta Developers → la app → Configuración → Mostrar | Solo el secreto `META_APP_SECRET`. **Nunca en el repositorio** |
| **WABA ID** | WhatsApp → API Setup, o Business Suite | `lr_agente_numeros.waba_id` |
| **`phone_number_id`** | WhatsApp → API Setup, junto al número | `lr_agente_numeros.phone_number_id` ← **la clave primaria** |

### Lo que más se confunde

**El motor enruta por `phone_number_id`, no por el número de teléfono.** `phone_number_id` es un
número interno largo, del estilo `776471372209395`. El número que se ve —`+51 9…`— se guarda en la
columna `numero` y **no se usa para nada más que mirarlo**: cambiarlo no cambia el enrutado, y
escribirlo en la columna equivocada da el síntoma «mi bot no contesta» sin un solo error.

De dónde sale: cuando llega un aviso de Meta, `_shared/cliente.ts` lee
`entry[0].changes[0].value.metadata.phone_number_id` y busca esa fila. Si no la encuentra, descarta
el mensaje y escribe en la bitácora *no se pudo averiguar de quién es el número*.

---

## 2. Los secretos de Supabase

En **Edge Functions → Secrets**. Sin ellos las funciones arrancan y fallan en la primera llamada.

| Secreto | Para qué | Si falta |
|---|---|---|
| `META_APP_SECRET` | Comprobar la firma `x-hub-signature-256` de cada aviso, y canjear el `code` del alta | El webhook contesta 500 y descarta todo |
| `WHATSAPP_VERIFY_TOKEN` | La verificación del webhook, que Meta hace una sola vez | La verificación da 500 (si falta) o 403 (si no coincide) |
| `META_APP_ID` | El canje del `code` en `conectar-whatsapp` | «La conexión con Meta no está configurada» |
| `ANTHROPIC_API_KEY` | El modelo que redacta y valida | El mensaje se guarda, la conversación se marca para atención humana |
| `GEMINI_API_KEY` | Transcribir notas de voz. Opcional | Las notas de voz no se transcriben; lo demás funciona |
| `MP_ACCESS_TOKEN`, `MP_WEBHOOK_SECRET` | Cobros | Los planes no se activan solos |

`SUPABASE_URL` y `SUPABASE_SERVICE_ROLE_KEY` los pone Supabase; no se cargan a mano.

**El token de WhatsApp de cada cliente NO es un secreto del proyecto.** Los secretos son del
proyecto entero y el token es de un cliente: vive en `lr_agente_numeros.token`, que es una tabla
cerrada a cualquier sesión de navegador.

---

## 3. El despliegue

Siempre por el workflow **«Desplegar funciones de Supabase»**. Desde las máquinas del equipo la CLI
no llega a `api.supabase.com`: algo intercepta el TLS.

| Función | Cómo se despliega | Por qué |
|---|---|---|
| `webhook-whatsapp` | `--no-verify-jwt` | La llama Meta, que no tiene sesión de Supabase. Su autenticidad es la firma del App Secret |
| `webhook-mercadopago` | `--no-verify-jwt` | Igual, con la firma de Mercado Pago |
| `conectar-whatsapp` | con JWT | La llama el panel, con la sesión del cliente |
| `verificar-suscripcion` | con JWT | Igual |

La URL del webhook es **`https://<proyecto>.supabase.co/functions/v1/webhook-whatsapp`**. Sin el
`webhook-` delante da 404 y Meta no dice por qué.

---

## 4. Conectar un cliente de producción, paso a paso

Mientras Embedded Signup no tenga Acceso avanzado aprobado, el alta es manual. Con el acceso
aprobado, el cliente lo hace solo desde el panel y nada de esto hace falta.

1. **El número.** Tiene que ser uno que **no esté dado de alta en la app de WhatsApp del teléfono**.
   Si lo está, hay que borrar esa cuenta antes; si no, Meta no deja añadirlo.

2. **El token permanente.** En **Meta Business Suite → Configuración del negocio → Usuarios del
   sistema**: crear uno (rol Administrador), *Generar nuevo token*, elegir la app, caducidad
   **Nunca**, y marcar `whatsapp_business_messaging` y `whatsapp_business_management`.

   > El token de la pestaña «API Setup» **caduca a las 24 horas**. Con ese, el agente deja de
   > contestar al día siguiente y el síntoma no dice que fue el token.

   Al usuario del sistema hay que **asignarle la WABA** como activo, o el token no la ve.

3. **El webhook.** En la app → WhatsApp → Configuración: la URL de arriba, el *Verify token* igual
   que el secreto `WHATSAPP_VERIFY_TOKEN`, y **suscribir el campo `messages`**. Sin esa suscripción
   la verificación pasa y no llega ni un mensaje.

4. **La fila en la base.** En el editor SQL de Supabase, nunca en un archivo del repositorio:

   ```sql
   select id, clave, nombre, plan_activo, vigente_hasta
     from public.lr_agente_tenants order by created_at;
   ```

   ```sql
   insert into public.lr_agente_numeros
     (phone_number_id, tenant_id, waba_id, numero, token, activo)
   values
     ('EL_PHONE_NUMBER_ID', 'EL_TENANT_ID', 'EL_WABA_ID', '+51 9XX XXX XXX', 'EL_TOKEN', true)
   on conflict (phone_number_id) do update set
     tenant_id = excluded.tenant_id, waba_id = excluded.waba_id, numero = excluded.numero,
     token = excluded.token, activo = true, updated_at = now();

   update public.lr_agente_tenants set numero_conectado = true where id = 'EL_TENANT_ID';
   ```

5. **El plan.** Sin `plan_activo = true` y `vigente_hasta` en el futuro, el freno corta antes de
   llamar al modelo: el mensaje se guarda y la conversación se marca para atención humana.

6. **El interruptor.** Una cuenta nueva nace con el agente **apagado** (`bot_activo = false`). Se
   enciende desde el panel, en Configuración, cuando el cliente haya escrito quién es su negocio.

7. **La prueba.** Escribir al número desde otro teléfono y mirar que llegue a la bandeja.

---

## 5. Cuando no contesta: qué dice cada cosa

Primero, la bitácora de la función: **Supabase → Edge Functions → `webhook-whatsapp` → Logs**, y la
tabla `lr_suite_agenda_log` para lo que escribe el motor.

### `no se pudo averiguar de quién es el número`

El `phone_number_id` del aviso no está en `lr_agente_numeros`, o la fila tiene `activo = false`, o
no tiene token. Es lo que pasa cuando se guardó el número visible en vez del identificador.

```sql
select phone_number_id, tenant_id, numero, activo, token is not null as tiene_token
  from public.lr_agente_numeros;
```

Compáralo con el `phone_number_id` que se ve en el cuerpo del aviso, en la bitácora de la función.

### `42501 permission denied for table …`

A `service_role` le faltan los GRANT. **No es el RLS**: `service_role` se lo salta por definición,
así que apagar el RLS no arregla esto y sí abre la puerta a otra cosa. Se arregla aplicando
`supabase/sql/60-permisos.sql`.

> Cuidado con el atajo. Un `grant all … to anon, authenticated` con el RLS apagado en
> `lr_agente_numeros` deja el token de cada cliente legible con la clave pública, que está publicada
> en `lr-config.js`. Pasó, y se comprobó con un GET a `/rest/v1/lr_agente_numeros?select=token`.

Para ver cómo está:

```sql
select grantee, count(*) from information_schema.role_table_grants
 where table_schema = 'public' group by grantee order by grantee;
```

`anon` tiene que dar **cero**.

### `firma inválida: petición descartada`

El `META_APP_SECRET` cargado no es el de la app que está mandando. Pasa al cambiar de app y no
actualizar el secreto. Ojo: un secreto mal copiado y una petición falsificada dan el mismo mensaje.

### La verificación del webhook da 403

El *Verify token* que pusiste en Meta no coincide con `WHATSAPP_VERIFY_TOKEN`. Si da **500**, el
secreto no está cargado. Si da **404**, la URL no lleva `webhook-` delante.

### `POST 200` y aun así no contesta

Llegó bien y algo lo paró a propósito. Por orden de probabilidad:

| En la bitácora | Qué pasa |
|---|---|
| `bot_apagado` | `lr_suite_agenda_config.bot_activo` está en false. Se enciende en el panel |
| `conversacion_humana` | Alguien pulsó «Tomar la conversación». El agente se calla hasta que se devuelva |
| `freno_del_plan` | Plan vencido, sin leads o sin tokens. Mira el medidor del panel |
| `fuera_de_la_lista_de_prueba` | `numeros_permitidos` tiene números y el que escribe no está. Vaciar la lista para atender a todos |
| `tope_respuestas` | El tope de respuestas por conversación. 0 es sin tope |
| nada, o un error de Anthropic | Saldo de la API agotado o clave mal. El mensaje se guarda y la conversación se marca para atención humana |

El freno es deliberadamente silencioso con quien escribe: decirle que al negocio se le acabó el
plan cuenta sus interioridades a un desconocido, y cuesta un mensaje que Meta cobra.

---

## 6. Si un token se expone

Ha pasado una vez. El token deja mandar mensajes en nombre del cliente, así que:

1. **Invalidarlo en Meta** antes que nada: Business Suite → Usuarios del sistema → el usuario →
   *Generar nuevo token*. El anterior deja de valer en cuanto se genera el nuevo.
2. Guardar el nuevo en `lr_agente_numeros` con el `insert … on conflict` de arriba.
3. Comprobar que la puerta está cerrada:

   ```sql
   select count(*) from information_schema.role_table_grants
    where table_schema = 'public' and grantee in ('anon', 'authenticated')
      and table_name = 'lr_agente_numeros';
   ```

   Tiene que dar **0**.
