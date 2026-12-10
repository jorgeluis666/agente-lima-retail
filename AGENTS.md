# agente.limaretail.com

La app del Agente de Lima Retail: el producto que usan los clientes. **No es LR Suite.**
`suite.limaretail.com` es la herramienta interna de la agencia y aquí no entra nada de ella: ni el
P&G, ni las cobranzas, ni la prospección, ni su portero de dos correos.

**Esto no es una aplicación con framework.** No hay React, no hay `package.json` y no hay paso de
compilación. Para la vista previa basta un servidor estático sobre la carpeta.

- `index.html` — las tres pantallas: la puerta, el primer número y la bandeja.
- `estilos.css` — el sistema visual de LR. Mismos valores que la Suite y que la landing del demo.
- `app.js` — la sesión, el enrutado y la bandeja.
- `lr-config.js` — la URL del proyecto de Supabase y la clave anónima.

## Lo que no se negocia

**El repositorio es público.** Aquí no entra un dato de un cliente, un identificador de Drive o de
Sheets, un secreto ni un token.

**Con una excepción, y está escrita a propósito: la clave anónima de Supabase sí va en
`lr-config.js`.** Es pública por diseño —lo único que dice es «soy un visitante anónimo»— y lo que
puede alcanzar lo decide la RLS. Si alguien la quita creyendo que es un secreto, tira el login de
todos los clientes. Lo que no entra nunca es la `service_role` (o `sb_secret_…`), la contraseña de
la base y los tokens personales.

**Lo que protege los datos son las políticas RLS**, no este código. Ninguna consulta de `app.js`
filtra por cuenta: lo hace la base. Si una consulta devolviera filas de otro cliente, el fallo está
en la base y se arregla ahí — no añadiendo un filtro en el JavaScript, que daría una falsa
sensación de aislamiento sin dar aislamiento.

**El `CNAME` viaja en cada publicación.** Si un despliegue sube sin él, GitHub da por quitado el
dominio propio y el sitio vuelve a `jorgeluis666.github.io`.

**Todo lo que se pinta de una conversación lo escribió un desconocido por WhatsApp.** Se pone con
`textContent` y nunca con `innerHTML`: un lead puede mandar `<img onerror=…>`.

## El esquema

Las tablas viven en el proyecto de Supabase del producto, y su SQL está en el repositorio de LR
Suite, en `producto/BBDD/`. El portero es `lr_agente_mis_tenants()`, que devuelve de qué clientes
es miembro el usuario de la sesión; `is_lr_suite_pending_user()` es el portero de la herramienta
interna y **en este proyecto no debe existir**.

El plan del producto (fases, decisiones, costes) está fuera de este repositorio, en la carpeta
privada de LR Suite.

## Al desplegar

`index.html` carga `app.js` y `estilos.css` con un `?v=N`. **Sube ese número en cada despliegue que
toque esos dos archivos.** GitHub Pages no deja poner cabeceras de caché, así que sin eso el
navegador sigue ejecutando el archivo viejo aunque el sitio ya sirva otro — y lo peor no es el
retraso, es que se depura código que no es el que está en el repositorio.
