// analizar-respuestas — mira cómo respondió el agente y propone mejoras para Diagnóstico. No cambia nada más.
//
// Se despliega sin verificación de JWT porque la llama pg_cron (con un secreto de Vault). La otra entrada es el
// botón «Analizar ahora», y ahí la sesión tiene que ser de un Super Admin. Cualquier otra cosa recibe 401 o 403.
//
// Lo paga la agencia: el costo queda en lr_agente_analisis y no se descuenta de los Tokens LR del negocio.
import Anthropic from "@anthropic-ai/sdk";
import { anotar, db, secreto } from "../_shared/base.ts";
import { costoDe } from "../_shared/precios.ts";
import { ESQUEMA, MODELO_ANALISIS, resumir, sinDatos, SISTEMA, validarMejoras } from "../_compartido/mejoras.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ESPERA_ENTRE_MANUALES_MS = 10 * 60_000;

const cors = {
  "Access-Control-Allow-Origin": "https://agente.limaretail.com",
  "Access-Control-Allow-Headers": "authorization, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const responder = (cuerpo: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(cuerpo), { status, headers: { ...cors, "content-type": "application/json" } });

async function analizar(tenantId: string): Promise<number> {
  const desde = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const { data: filas, error } = await db().from("lr_suite_agenda_log")
    .select("evento, detalle, creado_at")
    .eq("tenant_id", tenantId).eq("origen", "webhook")
    .in("evento", ["respondido", "atajo de fotos", "atajo de fotos: se pidió elegir"])
    .gte("creado_at", desde).order("creado_at", { ascending: false }).limit(200);
  if (error) throw error;
  const metricas = resumir(filas ?? []);
  if (!metricas.con_modelo) return 0;

  const { data: revisiones, error: errorRevisiones } = await db().from("lr_suite_agenda_revisiones")
    .select("veredicto, borrador, enviado, observaciones")
    .eq("tenant_id", tenantId).neq("veredicto", "aprobado")
    .gte("creado_at", desde).order("creado_at", { ascending: false }).limit(8);
  if (errorRevisiones) throw errorRevisiones;
  const { data: yaPropuestas, error: errorMejoras } = await db().from("lr_agente_mejoras")
    .select("clave, titulo, estado").eq("tenant_id", tenantId).order("creado_at", { ascending: false }).limit(60);
  if (errorMejoras) throw errorMejoras;

  const datos = {
    cifras_ultimos_7_dias: metricas,
    rechazados_o_corregidos: (revisiones ?? []).map((r) => ({
      veredicto: r.veredicto,
      borrador: sinDatos(r.borrador),
      enviado: sinDatos(r.enviado),
      motivos: (Array.isArray(r.observaciones) ? r.observaciones : []).map((o: unknown) => sinDatos(o, 200)),
    })),
    ya_propuestas: yaPropuestas ?? [],
  };

  const ia = new Anthropic({ apiKey: secreto("ANTHROPIC_API_KEY"), timeout: 120_000, maxRetries: 1 });
  // `as any`: la versión del SDK que resuelva Deno puede no traer todavía estos campos en sus tipos.
  const respuesta = await (ia.beta.messages.create as any).call(ia.beta.messages, {
    model: MODELO_ANALISIS,
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    thinking: { type: "adaptive" },
    output_config: { effort: "medium", format: { type: "json_schema", schema: ESQUEMA } },
    system: SISTEMA,
    messages: [{ role: "user", content: JSON.stringify(datos) }],
  });
  if (respuesta.stop_reason !== "end_turn") throw new Error(`el análisis terminó en ${respuesta.stop_reason}`);
  const bloque = respuesta.content.find((b: { type: string }) => b.type === "text");
  const mejoras = validarMejoras(JSON.parse(bloque?.text ?? "{}"), yaPropuestas ?? []);

  if (mejoras.length) {
    const { error: errorGuardar } = await db().from("lr_agente_mejoras")
      .upsert(mejoras.map((m) => ({ ...m, tenant_id: tenantId })), { onConflict: "tenant_id,clave", ignoreDuplicates: true });
    if (errorGuardar) throw errorGuardar;
  }
  const { error: errorAnalisis } = await db().from("lr_agente_analisis").insert({
    tenant_id: tenantId,
    metricas,
    respuestas: metricas.respuestas,
    propuestas: mejoras.length,
    modelo: respuesta.model,
    entrada: respuesta.usage?.input_tokens ?? 0,
    salida: respuesta.usage?.output_tokens ?? 0,
    costo_usd: costoDe(respuesta.model, respuesta.usage ?? {}),
  });
  if (errorAnalisis) throw errorAnalisis;
  return mejoras.length;
}

/** Analiza sin que el fallo de un negocio corte los demás. Devuelve cuántas mejoras dejó, o null si falló. */
async function intentar(tenantId: string): Promise<number | null> {
  try {
    return await analizar(tenantId);
  } catch (fallo) {
    await anotar("error", "panel", "no se pudo analizar el diagnóstico", { error: String(fallo) }, null, tenantId);
    return null;
  }
}

Deno.serve(async (peticion) => {
  if (peticion.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (peticion.method !== "POST") return responder({ error: "solo POST" }, 405);

  const secretoCron = peticion.headers.get("x-cron-secreto");
  if (secretoCron !== null) {
    const { data: autorizada } = await db().rpc("lr_agente_analisis_autorizar", { p_secreto: secretoCron });
    if (autorizada !== true) return responder({ error: "no autorizado" }, 401);
    const { data, error } = await db().rpc("lr_agente_analisis_pendientes", { p_limite: 3 });
    if (error) return responder({ error: "no se pudo buscar" }, 500);
    let analizados = 0;
    for (const fila of (data ?? []) as { tenant_id: string }[]) {
      if ((await intentar(fila.tenant_id)) !== null) analizados += 1;
    }
    return responder({ analizados });
  }

  const jwt = (peticion.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data: { user } } = jwt ? await db().auth.getUser(jwt) : { data: { user: null } };
  if (!user) return responder({ error: "Entra de nuevo." }, 401);
  const { data: admin } = await db().from("lr_agente_super_admins").select("user_id").eq("user_id", user.id).maybeSingle();
  if (!admin) return responder({ error: "No autorizado." }, 403);

  const cuerpo = await peticion.json().catch(() => ({}));
  const tenantId = String(cuerpo?.tenant_id ?? "");
  if (!UUID.test(tenantId)) return responder({ error: "Falta la cuenta." }, 400);
  const { data: ultimo } = await db().from("lr_agente_analisis").select("creado_at")
    .eq("tenant_id", tenantId).order("creado_at", { ascending: false }).limit(1).maybeSingle();
  if (ultimo && Date.now() - Date.parse(ultimo.creado_at) < ESPERA_ENTRE_MANUALES_MS) {
    return responder({ error: "Ya se analizó hace poco. Prueba en unos minutos." }, 429);
  }
  const propuestas = await intentar(tenantId);
  if (propuestas === null) return responder({ error: "No se pudo analizar. El motivo quedó en la bitácora." }, 502);
  return responder({ ok: true, propuestas });
});
