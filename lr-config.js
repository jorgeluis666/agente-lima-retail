// La conexión al proyecto de Supabase del producto. Este archivo SÍ va al repositorio, aunque sea
// público, y es correcto: la clave anónima es pública por diseño. Lo único que dice es «soy un
// visitante anónimo»; lo que puede alcanzar lo decide la RLS, fila por fila. Es como está la Suite.
//
// Lo que NO entra aquí, nunca: la clave `service_role` (o `sb_secret_…`), la contraseña de la base
// y cualquier token personal. Esas se saltan la RLS o abren la cuenta entera.
//
// Si cambia el proyecto hay que cambiar también la Content-Security-Policy del <head> del
// index.html, o el login y las consultas dejan de funcionar para todos.
window.LR_AGENTE_CONFIG = {
  url: "https://dnoifkzzmclwlrgthojn.supabase.co",

  // Supabase → Project Settings → API → Project API keys → la que dice `anon` `public`.
  // En proyectos nuevos puede llamarse `sb_publishable_…` en vez de `anon`: esa es la que va aquí.
  anonKey: "sb_publishable_cwasi7kkKH-QmQbGm_dQ4g_v4ItRqYZ",

  // Embedded Signup de Meta. Mientras estén vacíos, el botón de conectar el número lo dice en vez
  // de abrir una ventana que no existe: prometer una pantalla de Meta que no va a aparecer es la
  // peor primera impresión que puede dar el producto.
  //
  // Los dos son públicos y van aquí a propósito: el identificador de la app viaja en la URL de
  // cualquier login de Facebook y el de la configuración se ve en el código de la página. Lo que no
  // está aquí ni puede estarlo es `META_APP_SECRET`, que vive en los secretos de Supabase y es lo
  // único que permite canjear el `code` por un token.
  // El WhatsApp de soporte de Lima Retail, para el botón flotante del panel. Solo dígitos y con el
  // código de país, sin «+» ni espacios (519XXXXXXXX). Mientras esté vacío el botón no se dibuja.
  soporte: {
    whatsapp: "",
    mensaje: "Hola, necesito ayuda con el Agente Lima Retail.",
  },

  meta: {
    appId: "3806828459457916",
    configId: "1912109973553271",
  },

  // El cliente OAuth de Google con el que cada cliente autoriza SU propia cuenta. El identificador
  // es público —viaja en la URL de cualquier consentimiento de Google y se ve en el código de la
  // página—; el `GOOGLE_CLIENT_SECRET` vive en los secretos de Supabase y es lo único que permite
  // canjear el código por un token.
  // Mientras esté vacío, el botón de Agenda lo dice en vez de mandar a una pantalla de Google que
  // devolvería un error de configuración.
  google: {
    clientId: "287144614475-nhk044c3j8dnfa38v9c3bp3mn0u6qsre.apps.googleusercontent.com",
  },
};

// ── Los planes ──────────────────────────────────────────────────────────────
//
// Esto es el precio y el tope de cada plan, y es lo que ve el cliente. Los mismos números tienen
// que estar en `lr_agente_tenants` (`limite_leads`, `limite_tokens`), porque el freno de gasto vive
// en la base: lo de aquí es el escaparate y lo de allí es lo que de verdad corta. Si los dos no
// coinciden, el cliente paga por un tope y la base le aplica otro — y el que se entera es él.
//
// ── Aquí ya no hay enlaces de pago, y eso es el arreglo ────────────────────
//
// Hubo tres `mpago.la` hechos a mano. Un enlace corto no puede llevar el correo ni una referencia
// —redirige, y lo que se le añade se pierde—, así que el cobro había que emparejarlo por el correo
// del pagador. Y el caso normal, no el raro, es pagar con el Mercado Pago personal habiéndose
// registrado con el del negocio: el dinero entraba y la cuenta no se activaba.
//
// Ahora la suscripción la crea `crear-suscripcion` por la API, con el `tenant_id` dentro, y el
// precio sale de `_compartido/planes.js`, en el servidor. `clave` es lo único que el navegador le
// manda, y tiene que coincidir con la de allí.
window.LR_AGENTE_PLANES = [
  {clave: "emprendedor", nombre: "Emprendedor", precio: 139, leads: 150, tokens: 5000000},
  {clave: "negocio", nombre: "Negocio", precio: 249, leads: 500, tokens: 16000000},
  {clave: "escala", nombre: "Escala", precio: 499, leads: 1500, tokens: 48000000},
];

// Lo que ofrece el asistente del paso 3 como punto de partida. Son textos que la persona puede
// cambiar antes de guardar; viven aquí y no en app.js para poder afinarlos sin tocar el código.
window.LR_AGENTE_ASISTENTE = {
  tonos: [
    {nombre: "Cercano y directo", texto: "Cercano y directo, de tú, sin tecnicismos."},
    {nombre: "Formal y respetuoso", texto: "Formal y respetuoso, de usted, con frases claras y completas."},
    {nombre: "Cálido y paciente", texto: "Cálido y paciente: explica con calma, no presiona y pregunta antes de suponer."},
    {nombre: "Breve y al grano", texto: "Breve y al grano: respuestas cortas, una sola idea por mensaje."},
  ],
};
