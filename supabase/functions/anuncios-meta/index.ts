// anuncios-meta — conectar la cuenta de anuncios de Meta (SOLO lectura) y ver qué anuncios traen
// mensajes y ventas.
//
// Quién manda: el negocio y el usuario salen del JWT, nunca del cuerpo. Ver los resultados puede
// cualquier miembro; conectar, elegir cuenta, actualizar y desconectar, solo admin/agencia.
//
// El token (permiso `ads_read`, de lectura) se guarda en `lr_agente_ads_conexion`, una tabla que el
// navegador no puede leer —igual que el de WhatsApp—. Nunca se devuelve al panel ni se escribe en logs.
// Con él solo se LEE: esta función no crea, edita ni pausa anuncios ni gasta dinero.
//
// Acciones:
//   estado       → ¿hay cuenta conectada?, cuál y cuándo se actualizó.
//   conectar     → recibe el `code` de la ventana de Facebook, lo canjea y busca las cuentas.
//   cuentas      → las cuentas publicitarias a las que ese token da acceso (para elegir).
//   elegir       → fija la cuenta (debe estar en la lista que devuelve Meta).
//   actualizar   → trae los últimos 30 días de cada anuncio.
//   resultados   → por anuncio: gasto, mensajes, clientes que llegaron y ventas atribuidas.
//   desconectar  → borra el token y avisa a Meta que se retira el permiso (si se puede).
import { createClient } from "@supabase/supabase-js";
import { diaLima, filaDeMeta, paginaSegura, rangoDias, totales } from "../_compartido/anuncios.js";

const GRAFO = "https://graph.facebook.com/v21.0";
const MAX_PAGINAS = 12;
const cors = {
  "Access-Control-Allow-Origin": "https://agente.limaretail.com",
  "Access-Control-Allow-Headers": "authorization, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const responder = (cuerpo: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(cuerpo), { status, headers: { ...cors, "content-type": "application/json" } });

class ErrorMeta extends Error {
  constructor(mensaje: string, public codigo?: number) {
    super(mensaje);
  }
}

async function meta(url: string, token?: string): Promise<any> {
  const r = await fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new ErrorMeta(j?.error?.message ?? `HTTP ${r.status}`, j?.error?.code);
  return j;
}

// Un token vencido o retirado se dice en claro: «vuelve a conectar», no un error técnico.
const esTokenMalo = (e: unknown) => e instanceof ErrorMeta && (e.codigo === 190 || e.codigo === 102 || e.codigo === 10);

Deno.serve(async (peticion) => {
  if (peticion.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (peticion.method !== "POST") return responder({ error: "solo POST" }, 405);

  const jwt = (peticion.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!jwt) return responder({ error: "Entra de nuevo." }, 401);

  let c: Record<string, any>;
  try {
    c = await peticion.json();
  } catch {
    return responder({ error: "Petición ilegible." }, 400);
  }
  const accion = String(c.accion ?? "");
  if (!["estado", "conectar", "cuentas", "elegir", "actualizar", "resultados", "desconectar"].includes(accion)) {
    return responder({ error: "Acción no válida." }, 400);
  }

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });

  try {
    const { data: { user }, error: errorUsuario } = await db.auth.getUser(jwt);
    if (errorUsuario || !user) return responder({ error: "Entra de nuevo." }, 401);

    const { data: miembros, error: errorMiembros } = await db.from("lr_agente_miembros")
      .select("tenant_id, rol").eq("user_id", user.id);
    if (errorMiembros) throw errorMiembros;
    if (!miembros?.length) return responder({ error: "No encontré tu negocio." }, 403);
    if (miembros.length > 1) return responder({ error: "Hay más de una cuenta: abre la que quieres usar." }, 409);
    const tenant = miembros[0].tenant_id as string;
    const puedeCambiar = miembros[0].rol === "admin" || miembros[0].rol === "agencia";

    const estado = async () => {
      const { data } = await db.rpc("lr_agente_ads_estado", { p_tenant: tenant });
      return (data ?? { conectado: false }) as Record<string, any>;
    };
    const conexion = async () => {
      const { data } = await db.from("lr_agente_ads_conexion").select("*").eq("tenant_id", tenant).maybeSingle();
      return data as Record<string, any> | null;
    };
    const aviso = (texto: string, status = 400) => responder({ error: texto }, status);
    const volverAConectar = async () => {
      await db.from("lr_agente_ads_conexion").update({ estado: "error", ultimo_error: "Meta pidió volver a conectar." })
        .eq("tenant_id", tenant);
      return responder({ error: "Meta pide que vuelvas a conectar tu cuenta de anuncios.", reconectar: true }, 409);
    };

    // ── Lectura ──────────────────────────────────────────────
    if (accion === "estado") return responder({ ok: true, puede_cambiar: puedeCambiar, ...(await estado()) });

    if (accion === "resultados") {
      const { desde, hasta, dias } = rangoDias(c.dias);
      const { data, error } = await db.rpc("lr_agente_ads_resultados", { p_tenant: tenant, p_desde: desde, p_hasta: hasta });
      if (error) throw error;
      const filas = (data ?? []).map((f: any) => ({
        ad_id: f.ad_id, nombre: f.nombre, campana: f.campana,
        gasto: Number(f.gasto), mensajes: Number(f.mensajes), clientes: Number(f.clientes),
        ventas: Number(f.ventas), ingresos: Number(f.ingresos),
      }));
      return responder({ ok: true, dias, desde, hasta, filas, totales: totales(filas), ...(await estado()) });
    }

    // Todo lo demás cambia algo.
    if (!puedeCambiar) return aviso("Solo quien administra la cuenta puede hacer esto.", 403);

    // ── Conectar ─────────────────────────────────────────────
    if (accion === "conectar") {
      const appId = Deno.env.get("META_APP_ID");
      const appSecret = Deno.env.get("META_APP_SECRET");
      if (!appId || !appSecret) return aviso("La conexión con Meta no está configurada. Avísanos.", 500);
      const code = String(c.code ?? "").trim();
      if (!code) return aviso("La ventana de Meta no devolvió el permiso. Vuelve a intentarlo.");

      let token = "";
      try {
        const canje = await meta(
          `${GRAFO}/oauth/access_token?client_id=${encodeURIComponent(appId)}` +
            `&client_secret=${encodeURIComponent(appSecret)}&code=${encodeURIComponent(code)}`,
        );
        token = String(canje.access_token ?? "");
        // Se pide uno de larga duración (unos 60 días). Si Meta no lo da, se queda con el que hay.
        try {
          const largo = await meta(
            `${GRAFO}/oauth/access_token?grant_type=fb_exchange_token&client_id=${encodeURIComponent(appId)}` +
              `&client_secret=${encodeURIComponent(appSecret)}&fb_exchange_token=${encodeURIComponent(token)}`,
          );
          if (largo.access_token) token = String(largo.access_token);
        } catch { /* el corto sirve para empezar */ }
      } catch (e) {
        console.error("[anuncios-meta] canje", (e as Error).message);
        return aviso("Meta no aceptó la conexión. Vuelve a intentarlo.");
      }
      if (!token) return aviso("Meta no devolvió el permiso. Vuelve a intentarlo.");

      const lista = await cuentasDe(token);
      if (!lista.length) return aviso("No encontré cuentas de anuncios en tu usuario de Meta. Revisa que tengas acceso a una.");
      const una = lista.length === 1 ? lista[0] : null;
      const { error } = await db.from("lr_agente_ads_conexion").upsert({
        tenant_id: tenant, token,
        ad_account_id: una?.id ?? null, ad_account_nombre: una?.name ?? null, moneda: una?.currency ?? null,
        estado: una ? "conectado" : "elegir_cuenta", ultimo_error: null,
        conectado_por: user.id, conectado_at: new Date().toISOString(), ultima_sync_at: null,
      }, { onConflict: "tenant_id" });
      if (error) throw error;
      return responder({ ok: true, ...(await estado()), cuentas: una ? [] : lista.map(publica) });
    }

    const fila = await conexion();
    if (!fila?.token) return aviso("Primero conecta tu cuenta de anuncios.", 409);

    try {
      if (accion === "cuentas") {
        return responder({ ok: true, cuentas: (await cuentasDe(fila.token)).map(publica) });
      }

      if (accion === "elegir") {
        const id = String(c.ad_account_id ?? "");
        const elegida = (await cuentasDe(fila.token)).find((x) => x.id === id);
        if (!elegida) return aviso("Esa cuenta no está entre las que Meta te da.");
        await db.from("lr_agente_ads_conexion").update({
          ad_account_id: elegida.id, ad_account_nombre: elegida.name, moneda: elegida.currency,
          estado: "conectado", ultimo_error: null,
        }).eq("tenant_id", tenant);
        return responder({ ok: true, ...(await estado()) });
      }

      if (accion === "actualizar") {
        if (!fila.ad_account_id || fila.estado === "elegir_cuenta") return aviso("Elige primero la cuenta de anuncios.", 409);
        const ahora = Date.now();
        const rango = JSON.stringify({ since: diaLima(ahora - 29 * 86400000), until: diaLima(ahora) });
        let url: string | null = `${GRAFO}/${encodeURIComponent(fila.ad_account_id)}/insights?level=ad&time_increment=1` +
          `&fields=ad_id,ad_name,campaign_name,spend,impressions,reach,clicks,actions&limit=500` +
          `&time_range=${encodeURIComponent(rango)}`;
        const filas: NonNullable<ReturnType<typeof filaDeMeta>>[] = [];
        for (let pagina = 0; url && pagina < MAX_PAGINAS; pagina++) {
          const r = await meta(url, fila.token);
          for (const f of r.data ?? []) {
            const x = filaDeMeta(f);
            if (x) filas.push(x);
          }
          url = r.paging?.next && paginaSegura(r.paging.next) ? String(r.paging.next) : null;
        }

        const anuncios = new Map<string, { tenant_id: string; ad_id: string; nombre: string; campana: string | null }>();
        for (const f of filas) anuncios.set(f.ad_id, { tenant_id: tenant, ad_id: f.ad_id, nombre: f.nombre, campana: f.campana });
        for (let i = 0; i < filas.length; i += 500) {
          const trozo = filas.slice(i, i + 500).map((f) => ({
            tenant_id: tenant, ad_id: f.ad_id, dia: f.dia, gasto: f.gasto, impresiones: f.impresiones,
            alcance: f.alcance, clics: f.clics, mensajes: f.mensajes,
          }));
          const { error } = await db.from("lr_agente_ads_dia").upsert(trozo, { onConflict: "tenant_id,ad_id,dia" });
          if (error) throw error;
        }
        const lista = [...anuncios.values()].map((a) => ({ ...a, actualizado_at: new Date().toISOString() }));
        for (let i = 0; i < lista.length; i += 500) {
          const { error } = await db.from("lr_agente_ads_anuncios").upsert(lista.slice(i, i + 500), { onConflict: "tenant_id,ad_id" });
          if (error) throw error;
        }
        await db.from("lr_agente_ads_conexion").update({ ultima_sync_at: new Date().toISOString(), ultimo_error: null, estado: "conectado" })
          .eq("tenant_id", tenant);
        return responder({ ok: true, anuncios: lista.length, ...(await estado()) });
      }

      if (accion === "desconectar") {
        // Primero se retira el permiso en Meta (si falla, da igual: lo importante es borrar el token).
        try {
          await fetch(`${GRAFO}/me/permissions`, { method: "DELETE", headers: { Authorization: `Bearer ${fila.token}` } });
        } catch { /* sin red o ya retirado */ }
        await db.from("lr_agente_ads_conexion").delete().eq("tenant_id", tenant);
        return responder({ ok: true, conectado: false });
      }
    } catch (e) {
      if (esTokenMalo(e)) return await volverAConectar();
      throw e;
    }
    return aviso("Acción no válida.");
  } catch (e) {
    console.error("[anuncios-meta]", (e as Error).message);
    return responder({ error: "No se pudo completar. Inténtalo de nuevo." }, 500);
  }
});

type Cuenta = { id: string; name: string; currency: string };
const publica = (x: Cuenta) => ({ id: x.id, nombre: x.name, moneda: x.currency });

async function cuentasDe(token: string): Promise<Cuenta[]> {
  const r = await meta(`${GRAFO}/me/adaccounts?fields=id,name,currency,account_status&limit=50`, token);
  return (r.data ?? [])
    .filter((x: any) => x?.id && String(x.id).startsWith("act_"))
    .map((x: any) => ({ id: String(x.id), name: String(x.name || x.id).slice(0, 120), currency: String(x.currency || "").slice(0, 8) }));
}
