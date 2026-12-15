// admin-acciones — lo que hace Lima Retail sobre las cuentas de sus clientes.
//
// Se despliega CON verificación de JWT, pero eso solo dice «es alguien que entró»: cualquier cliente
// entra. Lo que de verdad decide es la comprobación de las primeras líneas, contra
// `lr_agente_super_admins`. Quien no esté ahí recibe 403 y no se mira nada más de lo que mandó.
//
// ── Lo que no se cree del navegador ─────────────────────────────────────────
//
// Los topes de cada plan salen de `_compartido/planes.js`, no del cuerpo: el panel manda la clave
// del plan y esta función pone los números. Igual que en `crear-suscripcion`.
//
// ── Cada cambio y su anotación son uno ──────────────────────────────────────
//
// Las acciones que escriben llaman a `lr_agente_admin_aplicar`, que cambia la cuenta y escribe la
// bitácora en la misma transacción. La excepción es lo de Meta y la API de auth, que no caben en
// una transacción de la base: se hacen antes (Meta) o después (borrar el usuario), y el orden está
// elegido para que un fallo a medias no deje la cuenta rota. Ver cada acción.

import { createClient } from "@supabase/supabase-js";
import { planPorClave } from "../_compartido/planes.js";
import { calcularKpis } from "../_compartido/admin.js";
import { CODIGO_VALIDO, generarCodigo, normalizarCodigo } from "../_compartido/cupones.js";

const GRAFO = "https://graph.facebook.com/v21.0";
const registrar = (...partes: unknown[]) => console.log("[admin-acciones]", ...partes);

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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Los mensajes que la base lanza con `raise exception` están escritos para quien administra. */
function esMensajeDeLaBase(e: unknown): e is { message: string } {
  const m = (e as { message?: unknown })?.message;
  return typeof m === "string" && m.length > 0 && m.length < 300 && !/^(JWT|fetch|TypeError)/.test(m);
}

Deno.serve(async (peticion) => {
  if (peticion.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (peticion.method !== "POST") return responder({ error: "solo POST" }, 405);

  const jwt = (peticion.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });
  const { data: { user } } = jwt ? await db.auth.getUser(jwt) : { data: { user: null } };
  const { data: admin } = user
    ? await db.from("lr_agente_super_admins").select("user_id").eq("user_id", user.id).maybeSingle()
    : { data: null };
  if (!user || !admin) {
    if (user) registrar("403 a un usuario que no es super admin:", user.id);
    return responder({ error: "No autorizado." }, 403);
  }
  const adminId = user.id;
  const adminCorreo = user.email ?? "";

  let cuerpo: { accion?: string; tenant_id?: string; payload?: Record<string, unknown>; nota?: string };
  try {
    cuerpo = await peticion.json();
  } catch {
    return responder({ error: "Petición ilegible." }, 400);
  }
  const accion = String(cuerpo.accion ?? "");
  const payload = (cuerpo.payload ?? {}) as Record<string, unknown>;
  const nota = typeof cuerpo.nota === "string" ? cuerpo.nota : "";

  try {
    // ── El tablero ─────────────────────────────────────────────────────────
    if (accion === "listar_dashboard") {
      const { data, error } = await db.rpc("lr_agente_admin_dashboard");
      if (error) throw error;
      const tc = Number(Deno.env.get("TIPO_CAMBIO_USD_PEN") ?? "");
      const resultado = calcularKpis(
        (data ?? []) as Record<string, unknown>[],
        Number.isFinite(tc) && tc > 0 ? tc : null,
      );
      return responder({ ok: true, ...resultado });
    }

    // ── Los cupones de cortesía ────────────────────────────────────────────
    //
    // No son sobre una cuenta, así que se resuelven antes de pedir `tenant_id`. Las tablas están
    // cerradas al navegador (RLS): solo esta función, ya comprobado el super admin, las toca.
    if (accion === "listar_cupones") {
      const { data: cupones, error } = await db
        .from("lr_agente_cupones").select("*").order("created_at", { ascending: false }).limit(200);
      if (error) throw error;
      const { data: canjes, error: errorCanjes } = await db
        .from("lr_agente_cupones_canjes")
        .select("cupon_id, user_email, canjeado_at, lr_agente_tenants(nombre)")
        .order("canjeado_at", { ascending: false }).limit(1000);
      if (errorCanjes) throw errorCanjes;
      return responder({ ok: true, cupones: cupones ?? [], canjes: canjes ?? [] });
    }

    if (accion === "crear_cupon") {
      const plan = planPorClave(payload.plan);
      if (!plan) return responder({ error: "Ese plan no existe." }, 400);

      // Código a mano (PILOTO-CLINICA) o, vacío, uno al azar (LR-XXXX).
      const manual = normalizarCodigo(payload.codigo);
      const codigo = manual || generarCodigo();
      if (!CODIGO_VALIDO.test(codigo)) {
        return responder({ error: "El código lleva de 3 a 40 letras, números, guiones o guion bajo." }, 400);
      }

      const entero = (v: unknown, min: number, max: number) =>
        Number.isInteger(Number(v)) && Number(v) >= min && Number(v) <= max ? Number(v) : null;
      const opcional = (v: unknown) => (v === undefined || v === null || v === "" ? null : Number(v));

      const dias = entero(payload.dias_vigencia ?? 30, 1, 365);
      if (dias === null) return responder({ error: "Los días de vigencia van de 1 a 365." }, 400);
      const usos = entero(payload.max_usos ?? 1, 1, 1000);
      if (usos === null) return responder({ error: "Los usos máximos van de 1 a 1000." }, 400);
      const tokens = opcional(payload.tokens_asignados);
      if (tokens !== null && (!Number.isInteger(tokens) || tokens < 1)) {
        return responder({ error: "El tope de Tokens LR tiene que ser un número entero positivo." }, 400);
      }
      const leads = opcional(payload.leads_asignados);
      if (leads !== null && (!Number.isInteger(leads) || leads < 1)) {
        return responder({ error: "El tope de conversaciones tiene que ser un número entero positivo." }, 400);
      }
      let expira: string | null = null;
      if (payload.expira_at) {
        const t = Date.parse(String(payload.expira_at));
        if (!Number.isFinite(t) || t <= Date.now()) {
          return responder({ error: "La fecha límite del cupón tiene que ser futura." }, 400);
        }
        expira = new Date(t).toISOString();
      }
      const descripcion = typeof payload.descripcion === "string" ? payload.descripcion.trim().slice(0, 300) : "";

      const { data, error } = await db.from("lr_agente_cupones").insert({
        codigo,
        descripcion: descripcion || null,
        plan: plan.clave,
        dias_vigencia: dias,
        tokens_asignados: tokens,
        leads_asignados: leads,
        max_usos: usos,
        expira_at: expira,
        creado_por: adminCorreo,
      }).select("*").single();
      if (error) {
        if ((error as { code?: string }).code === "23505") {
          return responder({ error: "Ya existe un cupón con ese código." }, 409);
        }
        throw error;
      }
      registrar("cupón creado por", adminCorreo, "| plan", plan.clave, "| usos", usos);
      return responder({ ok: true, cupon: data });
    }

    if (accion === "desactivar_cupon") {
      const id = String(payload.id ?? "");
      if (!UUID.test(id)) return responder({ error: "Falta el cupón." }, 400);
      const { data, error } = await db
        .from("lr_agente_cupones").update({ activo: false }).eq("id", id).select("id").maybeSingle();
      if (error) throw error;
      if (!data) return responder({ error: "Ese cupón no existe." }, 404);
      registrar("cupón desactivado por", adminCorreo);
      return responder({ ok: true });
    }

    // Todo lo demás es sobre una cuenta.
    const tenantId = String(cuerpo.tenant_id ?? "");
    if (!UUID.test(tenantId)) return responder({ error: "Falta la cuenta." }, 400);

    const aplicar = async (nombre: string, datos: Record<string, unknown>) => {
      const { data, error } = await db.rpc("lr_agente_admin_aplicar", {
        p_accion: nombre,
        p_tenant: tenantId,
        p_payload: datos,
        p_admin: adminId,
        p_email: adminCorreo,
        p_nota: nota,
      });
      if (error) throw error;
      return data as Record<string, unknown>;
    };

    switch (accion) {
      case "activar_plan_manual": {
        const plan = planPorClave(payload.plan);
        if (!plan) return responder({ error: "Ese plan no existe." }, 400);
        const datos: Record<string, unknown> = {
          plan: plan.clave,
          limite_leads: plan.limite_leads,
          limite_tokens: plan.limite_tokens,
          meses: Number(payload.meses ?? 1),
        };
        if (payload.fecha_inicio) datos.fecha_inicio = String(payload.fecha_inicio);
        if (payload.fecha_pago) datos.fecha_pago = String(payload.fecha_pago);
        if ("tarifa" in payload) {
          const tarifa = payload.tarifa === null || payload.tarifa === "" ? null : Number(payload.tarifa);
          if (tarifa !== null && (!Number.isFinite(tarifa) || tarifa < 0)) {
            return responder({ error: "La tarifa tiene que ser un importe en soles." }, 400);
          }
          datos.tarifa = tarifa;
        }
        return responder(await aplicar("activar_plan_manual", datos));
      }

      case "activar_trial": {
        const datos: Record<string, unknown> = { dias: Number(payload.dias ?? 7) };
        if (payload.tokens !== undefined) datos.limite_tokens = Number(payload.tokens);
        if (payload.leads !== undefined) datos.limite_leads = Number(payload.leads);
        return responder(await aplicar("activar_trial", datos));
      }

      case "regalar_bono_dias":
        return responder(await aplicar("bono_dias", { dias: Number(payload.dias) }));

      case "recargar_tokens":
        return responder(await aplicar("recarga_tokens", { tokens: Number(payload.tokens) }));

      case "cambiar_estado_y_config": {
        const datos: Record<string, unknown> = {};
        if (payload.estado !== undefined) datos.estado = String(payload.estado);
        if (payload.mp_prueba !== undefined) datos.mp_prueba = payload.mp_prueba === true;
        return responder(await aplicar("cambiar_estado", datos));
      }

      case "desvincular_whatsapp": {
        // Primero Meta, igual que el botón «Desconectar» del cliente: si solo se limpiara la base,
        // Meta seguiría mandando los mensajes de esa cuenta y el agente seguiría contestando a un
        // número que se creía desvinculado. Si Meta no contesta, se sigue igual: dejar la fila
        // activa por eso sería peor.
        const { data: fila } = await db.from("lr_agente_numeros")
          .select("waba_id, token")
          .eq("tenant_id", tenantId).eq("activo", true).maybeSingle();
        let aviso = "";
        if (fila?.waba_id && fila?.token) {
          try {
            const r = await fetch(`${GRAFO}/${encodeURIComponent(String(fila.waba_id))}/subscribed_apps`, {
              method: "DELETE",
              headers: { Authorization: `Bearer ${String(fila.token)}` },
            });
            if (!r.ok) aviso = "Meta no aceptó la baja de la suscripción; el número quedó desvinculado aquí.";
          } catch {
            aviso = "No se pudo avisar a Meta; el número quedó desvinculado aquí.";
          }
        }
        const resultado = await aplicar("desvincular_whatsapp", {});
        return responder({ ...resultado, aviso });
      }

      case "eliminar_cuenta_completa": {
        // Se pide el correo del dueño tal cual: es la forma de que un clic equivocado en la fila
        // de al lado no borre otra cuenta. Lo comprueba el servidor, no solo el panel.
        const { data: miembros } = await db.from("lr_agente_miembros")
          .select("user_id, rol").eq("tenant_id", tenantId);
        const dueño = (miembros ?? []).find((m) => m.rol === "admin") ?? (miembros ?? [])[0];
        let correoDueño = "";
        if (dueño) {
          const { data } = await db.auth.admin.getUserById(String(dueño.user_id));
          correoDueño = data?.user?.email ?? "";
        }
        const confirmado = String(payload.confirmar_correo ?? "").trim().toLowerCase();
        if (!correoDueño || confirmado !== correoDueño.toLowerCase()) {
          return responder({ error: "El correo escrito no coincide con el del dueño de la cuenta." }, 400);
        }

        // La base borra la cuenta y deja anotada la bitácora; devuelve qué usuarios se quedaron
        // sin cuenta. Los usuarios se borran DESPUÉS y por la API de auth, que es la única forma
        // correcta: si fallara, queda un usuario sin cuenta, que se borra repitiendo esto, y no una
        // cuenta sin dueño.
        const { data, error } = await db.rpc("lr_agente_admin_borrar", {
          p_tenant: tenantId,
          p_admin: adminId,
          p_email: adminCorreo,
          p_nota: nota,
        });
        if (error) throw error;

        const usuarios = ((data as { usuarios?: string[] })?.usuarios ?? []);
        const fallidos: string[] = [];
        for (const id of usuarios) {
          if (id === adminId) continue; // nunca el propio
          const { error: errorBorrar } = await db.auth.admin.deleteUser(id);
          if (errorBorrar) fallidos.push(id);
        }
        registrar("cuenta eliminada:", (data as { clave?: string })?.clave, "usuarios que fallaron:", fallidos.length);
        return responder({
          ok: true,
          eliminada: true,
          aviso: fallidos.length
            ? `La cuenta se eliminó, pero ${fallidos.length} usuario(s) siguen en auth: repite la acción.`
            : "",
        });
      }

      default:
        return responder({ error: "Acción desconocida." }, 400);
    }
  } catch (e) {
    registrar("ERROR", accion, e instanceof Error ? e.message : JSON.stringify(e));
    if (esMensajeDeLaBase(e)) return responder({ error: e.message }, 400);
    return responder({ error: "No se pudo completar la acción." }, 500);
  }
});
