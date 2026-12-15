// canjear-cupon — «¿Tienes un código de invitación o cortesía?» de la pantalla de planes.
//
// Un cupón activa la cuenta sin pasar por Mercado Pago, para pilotos y clientes de prueba. Lo que
// hace falta saber para tocar esto:
//
// ── Lo que no se cree del navegador ─────────────────────────────────────────
//
// Llega el código y nada más. La cuenta y el correo salen del JWT, y el plan, los días y los topes
// salen del cupón, que vive en la base y que el navegador no puede leer ni escribir (RLS cerrada).
// Los topes por defecto de cada plan salen de `_compartido/planes.js`, igual que al cobrar.
//
// ── Si todavía no tiene cuenta, se le hace aquí ─────────────────────────────
//
// Registrarse solo crea un usuario. Quien se acaba de registrar y pega su código debe quedar con la
// cuenta activa en un solo paso, así que se usa el mismo alta automática de `crear-suscripcion`
// (`lr_agente_crear_mi_cuenta`, con su candado por usuario contra la doble pulsación).
//
// ── Contra quien prueba códigos ─────────────────────────────────────────────
//
// Un código corto abre un plan gratis. Cada intento se anota y a partir del décimo en una hora se
// contesta 429. Se anota aquí y no en la base porque un `raise exception` deshace lo escrito.
//
// ── Qué NO hace ─────────────────────────────────────────────────────────────
//
// No escribe `mp_preapproval_id`: con ese campo lleno `crear-suscripcion` negaría el pago a quien
// terminó su cupón. Ver `supabase/sql/160-cupones.sql`.

import { createClient } from "@supabase/supabase-js";
import { anotar } from "../_shared/base.ts";
import { MAX_INTENTOS_POR_HORA, normalizarCodigo } from "../_compartido/cupones.js";
import { planPorClave } from "../_compartido/planes.js";

const registrar = (...partes: unknown[]) => console.log("[canjear-cupon]", ...partes);

const cors = {
  "Access-Control-Allow-Origin": "https://agente.limaretail.com",
  "Access-Control-Allow-Headers": "authorization, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const responder = (cuerpo: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(cuerpo), {
    status,
    headers: { ...cors, "content-type": "application/json" },
  });

/** Los `raise exception` del canje están escritos para el cliente; cualquier otro error no se muestra. */
function esMensajeDeLaBase(e: unknown): e is { message: string } {
  const m = (e as { message?: unknown })?.message;
  return typeof m === "string" && m.length > 0 && m.length < 200 && !/^(JWT|fetch|TypeError)/.test(m) &&
    /^[A-ZÁÉÍÓÚÑ¿]/.test(m);
}

Deno.serve(async (peticion) => {
  if (peticion.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (peticion.method !== "POST") return responder({ error: "solo POST" }, 405);

  const jwt = (peticion.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!jwt) return responder({ error: "Entra de nuevo." }, 401);

  let cuerpo: { codigo?: string };
  try {
    cuerpo = await peticion.json();
  } catch {
    return responder({ error: "Petición ilegible." }, 400);
  }
  const codigo = normalizarCodigo(cuerpo.codigo);
  if (!codigo || codigo.length > 40) return responder({ error: "Escribe tu código." }, 400);

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });

  try {
    // ── 1. De quién es esta sesión ──────────────────────────────────────────
    const { data: { user }, error: errorUsuario } = await db.auth.getUser(jwt);
    if (errorUsuario || !user?.email) return responder({ error: "Entra de nuevo." }, 401);

    // ── 2. El freno: se cuenta antes de mirar el código, acierte o no ───────
    const hace1h = new Date(Date.now() - 3_600_000).toISOString();
    const { count, error: errorCuenta } = await db
      .from("lr_agente_cupones_intentos")
      .select("user_id", { count: "exact", head: true })
      .eq("user_id", user.id)
      .gte("intentado_at", hace1h);
    if (errorCuenta) throw errorCuenta;
    if ((count ?? 0) >= MAX_INTENTOS_POR_HORA) {
      registrar("demasiados intentos de", user.id);
      return responder({ error: "Demasiados intentos. Espera una hora o escríbenos por WhatsApp." }, 429);
    }
    const { error: errorIntento } = await db.from("lr_agente_cupones_intentos").insert({ user_id: user.id });
    if (errorIntento) throw errorIntento;
    // Limpieza barata de lo viejo, para que la tabla no crezca sola.
    await db.from("lr_agente_cupones_intentos").delete()
      .lt("intentado_at", new Date(Date.now() - 86_400_000).toISOString());

    // ── 3. Su cuenta, o se le crea ──────────────────────────────────────────
    const { data: miembros, error: errorMiembro } = await db
      .from("lr_agente_miembros").select("tenant_id").eq("user_id", user.id).limit(2);
    if (errorMiembro) throw errorMiembro;

    let tenantId: string;
    if (miembros?.length) {
      tenantId = miembros[0].tenant_id as string;
    } else {
      const { data: nueva, error: errorAlta } = await db.rpc("lr_agente_crear_mi_cuenta", {
        p_user: user.id,
        p_correo: user.email,
      });
      if (errorAlta) throw errorAlta;
      if (!nueva) throw new Error("el alta automática no devolvió cuenta");
      tenantId = String(nueva);
      await anotar("info", "panel", "cuenta creada al canjear un cupón", { correo: user.email }, null, tenantId);
      registrar("cuenta creada para", user.email, "|", tenantId);
    }

    // ── 4. El canje, atómico, en la base ────────────────────────────────────
    const topes: Record<string, { tokens: number; leads: number }> = {};
    for (const clave of ["emprendedor", "negocio", "escala"]) {
      const p = planPorClave(clave)!;
      topes[clave] = { tokens: p.limite_tokens, leads: p.limite_leads };
    }

    const { data, error } = await db.rpc("lr_agente_canjear_cupon", {
      p_codigo: codigo,
      p_tenant: tenantId,
      p_correo: user.email,
      p_topes: topes,
    });
    if (error) {
      if (esMensajeDeLaBase(error)) return responder({ error: error.message }, 400);
      throw error;
    }

    await anotar("info", "panel", "cupón canjeado", { correo: user.email, plan: data?.plan }, null, tenantId);
    registrar("canjeado por", user.email, "| plan", data?.plan);
    return responder({ ok: true, plan: data?.plan, vigente_hasta: data?.vigente_hasta });
  } catch (e) {
    registrar("ERROR:", e instanceof Error ? e.message : JSON.stringify(e));
    return responder({ error: "No pudimos aplicar el código. Inténtalo de nuevo o escríbenos." }, 500);
  }
});
