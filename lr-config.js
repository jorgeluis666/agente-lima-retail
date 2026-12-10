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
  meta: {
    appId: "",
    configId: "",
  },
};

// ── Los planes ──────────────────────────────────────────────────────────────
//
// Esto es el precio y el tope de cada plan, y es lo que ve el cliente. Los mismos números tienen
// que estar en `lr_agente_tenants` (`limite_leads`, `limite_tokens`), porque el freno de gasto vive
// en la base: lo de aquí es el escaparate y lo de allí es lo que de verdad corta. Si los dos no
// coinciden, el cliente paga por un tope y la base le aplica otro — y el que se entera es él.
//
// `enlace` es el Payment Link externo (Culqi, Mercado Pago, el que sea). Mientras esté vacío, el
// botón lo dice en vez de no hacer nada al pulsarlo.
window.LR_AGENTE_PLANES = [
  {
    clave: "emprendedor",
    nombre: "Emprendedor",
    precio: 139,
    leads: 150,
    tokens: 3000000,
    enlace: "",
  },
  {
    clave: "negocio",
    nombre: "Negocio",
    precio: 249,
    leads: 500,
    tokens: 10000000,
    enlace: "",
  },
  {
    clave: "escala",
    nombre: "Escala",
    precio: 499,
    leads: 1500,
    tokens: 30000000,
    enlace: "",
  },
];
