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
};
