// Piezas comunes de las dos funciones: secretos, cliente de Supabase y bitácora.
//
// Los secretos se cargan con `supabase secrets set` y nunca viven en el repositorio, que es
// público. La service_role key solo existe aquí, en el servidor: el navegador jamás la ve.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export function secreto(nombre: string, obligatorio = true): string {
  const valor = Deno.env.get(nombre) ?? "";
  if (!valor && obligatorio) throw new Error(`Falta el secreto ${nombre}`);
  return valor;
}

let cliente: SupabaseClient | null = null;

export function db(): SupabaseClient {
  if (cliente) return cliente;
  cliente = createClient(
    secreto("SUPABASE_URL"),
    secreto("SUPABASE_SERVICE_ROLE_KEY"),
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
  return cliente;
}

export type Nivel = "info" | "error";
// «datos» y «voz» no estaban en esta lista y el motor los usa desde hace tiempo. El CHECK de
// `lr_suite_agenda_log` tampoco los admitía, así que esos apuntes los rechazaba la base y `anotar`
// se tragaba el error: el único rastro de «no se pudieron leer los criterios» o «no se pudo
// transcribir la nota de voz» no llegaba a escribirse nunca. `40-motor.sql` amplía el CHECK y esto
// amplía el tipo; las dos mitades hacen falta.
export type Origen = "webhook" | "claude" | "validacion" | "calendar" | "panel" | "datos" | "voz";

// La bitácora alimenta la tira de estado del módulo. Si falla no se interrumpe la conversación:
// un bot que deja de contestar porque no pudo escribir su log es peor que un log incompleto.
//
// `tenantId` es lo que añade el producto, y admite nulo a propósito. Hay apuntes que de verdad no
// son de nadie —«llegó un mensaje a un número que no está dado de alta» ocurre justo cuando no se
// pudo averiguar de quién era—, y si exigiéramos cliente, el único rastro de ese intento
// desaparecería precisamente en el caso en que más falta hace. Nulo significa «no se supo».
export async function anotar(
  nivel: Nivel,
  origen: Origen,
  evento: string,
  detalle: Record<string, unknown> = {},
  waId: string | null = null,
  tenantId: string | null = null,
) {
  try {
    await db().from("lr_suite_agenda_log").insert({
      nivel,
      origen,
      evento,
      wa_id: waId,
      tenant_id: tenantId,
      detalle,
    });
  } catch (error) {
    console.error("No se pudo anotar en la bitácora:", error);
  }
  if (nivel === "error") console.error(`[${origen}] ${evento}`, detalle);
}

// ── Control de Automatización ──────────────────────────────────────────────
// Las tres piezas del asistente en el módulo «Control de Automatización». No corren con pg_cron
// ni dejan un dato guardado, así que su estado en el mapa del proceso son estas corridas: si el
// webhook lleva días sin anotar ninguna, la pieza deja de aparecer al día.
export type Pieza = "asistente-webhook" | "asistente-agenda" | "asistente-calendar";

// Como anotar(): si el Control no acepta la corrida, la conversación sigue igual. La RPC guarda una
// corrida correcta por pieza y por hora (los errores, todos), así cien mensajes al día no tapan las
// corridas de las marcas en el módulo.
export async function corrida(
  pieza: Pieza,
  estado: "ok" | "error",
  desde: number,
  detalle: Record<string, unknown> = {},
  error: string | null = null,
  tenantId: string | null = null,
) {
  try {
    const { error: fallo } = await db().rpc("lr_suite_agenda_automation_anotar", {
      p_pieza: pieza,
      p_estado: estado,
      p_detalle: detalle,
      p_error: error,
      p_desde: new Date(desde).toISOString(),
      p_tenant: tenantId,
    });
    if (fallo) console.error(`No se pudo anotar la corrida de ${pieza}:`, fallo.message);
  } catch (fallo) {
    console.error(`No se pudo anotar la corrida de ${pieza}:`, fallo);
  }
}

// Errores que quedaron en la bitácora mientras se atendía este mensaje. Con esto el webhook le
// cuenta al Control lo que falló dentro del asistente (el modelo, el filtro o Google Calendar),
// que los anota y sigue adelante sin cortar la conversación.
//
// Va filtrado por cliente, y sin eso el producto contaría mal: la bitácora es una sola tabla para
// todos, así que sin el filtro el error del asistente de un negocio pondría en rojo la pieza de
// otro que estaba contestando bien.
export async function erroresDesde(
  desde: number,
  origenes: Origen[],
  tenantId: string,
): Promise<{ origen: Origen; evento: string }[]> {
  try {
    const { data, error } = await db()
      .from("lr_suite_agenda_log")
      .select("origen, evento")
      .eq("nivel", "error")
      .eq("tenant_id", tenantId)
      .in("origen", origenes)
      .gte("creado_at", new Date(desde).toISOString())
      .order("creado_at", { ascending: false })
      .limit(5);
    if (error) throw error;
    return (data ?? []).map((fila) => ({
      origen: fila.origen as Origen,
      evento: String(fila.evento ?? ""),
    }));
  } catch (fallo) {
    console.error("No se pudo leer la bitácora de esta atención:", fallo);
    return [];
  }
}

// Texto plano para el modelo: nada de objetos enormes dentro del prompt.
export function lista(valor: unknown): string[] {
  if (!Array.isArray(valor)) return [];
  return valor.map((item) => String(item ?? "").trim()).filter(Boolean);
}

// Cuando la llamada al modelo falla, el motivo casi nunca es «el modelo». Decirlo con nombre propio
// evita que alguien se ponga a revisar la conversación cuando lo que pasa es que la cuenta de
// Anthropic se quedó sin saldo o la clave caducó. El detalle crudo va aparte: lo lee quien mantiene
// esto, no quien está conversando.
export function motivoModelo(error: unknown): { error: string; detalle?: string; status: number } {
  const texto = String((error as Error)?.message || error || "");
  const codigo = Number((error as { status?: number })?.status || 0);

  if (/Falta el secreto/i.test(texto)) {
    return { error: "falta configurar ANTHROPIC_API_KEY en los secretos de Supabase", status: 500 };
  }
  if (/credit balance|billing|insufficient.quota|payment/i.test(texto)) {
    return {
      error:
        "La cuenta de Anthropic se quedó sin saldo. Recárgala en console.anthropic.com (Plans & Billing) y vuelve a preguntar.",
      status: 402,
    };
  }
  if (codigo === 401 || /authentication_error|invalid x-api-key/i.test(texto)) {
    return {
      error: "La clave de Anthropic ya no vale: cámbiala en los secretos de Supabase.",
      status: 500,
    };
  }
  if (codigo === 429 || /rate_limit/i.test(texto)) {
    return {
      error: "Anthropic está limitando las peticiones de la cuenta. Prueba otra vez en un minuto.",
      status: 429,
    };
  }
  if (codigo === 529 || /overloaded/i.test(texto)) {
    return { error: "Anthropic está saturado ahora mismo. Reintenta en unos segundos.", status: 503 };
  }
  return { error: "no se pudo consultar al modelo", detalle: texto.slice(0, 300), status: 502 };
}

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}
