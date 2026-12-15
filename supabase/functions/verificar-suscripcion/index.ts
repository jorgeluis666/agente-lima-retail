// verificar-suscripcion — el botón «Ya pagué, verificar mi plan» del panel.
//
// Existe porque el webhook puede no llegar: Mercado Pago todavía no ha dado la clave de firma, una
// notificación puede perderse, y un cliente que acaba de pagar no debería quedarse mirando una
// pantalla que no cambia. Esto le deja comprobarlo él.
//
// ── Dos caminos, y uno de ellos ya no es frágil ────────────────────────────
//
// 1. Las suscripciones creadas por `crear-suscripcion`. Se buscan por la fila que escribimos al
//    crearlas, o sea por la cuenta de quien ha entrado. El correo del pagador no interviene: ni se
//    mira. No hay nada que suplantar.
//
// 2. Los tres enlaces `mpago.la` viejos. Esos sí hay que buscarlos por el correo del pagador,
//    porque no se creó ninguna fila y no llevan referencia. Y cualquiera puede registrarse con
//    cualquier correo: basta con poner el de un cliente que ya paga para que le activemos a uno el
//    plan del otro. Por eso ese camino —y solo ese— exige que el correo esté confirmado de verdad.
//
// Lo que impide la suplantación es que el correo esté confirmado: el de otra persona no se puede
// confirmar, porque el enlace llega a su buzón. Por eso esto NO se apoya en la opción «Confirm
// email» del panel de Supabase —una casilla que alguien puede apagar un martes por la tarde para
// probar algo— sino que comprueba `email_confirmed_at` del propio usuario, aquí dentro, en cada
// llamada.
//
// Y una suscripción solo puede pertenecer a una cuenta: lo impone un índice único en la base y se
// comprueba antes para poder contestar algo que se entienda.

import {createClient} from "@supabase/supabase-js";
import {
  anotarEstado,
  aplicarSuscripcion,
  leerSuscripcion,
  type Plan,
  type Suscripcion,
} from "../_compartido/activar.ts";
import {activaSegunEstado, planDe, planPorClave} from "../_compartido/planes.js";

const MP_API = "https://api.mercadopago.com";
const registrar = (...partes: unknown[]) => console.log("[verificar-suscripcion]", ...partes);

const cors = {
  "Access-Control-Allow-Origin": "https://agente.limaretail.com",
  "Access-Control-Allow-Headers": "authorization, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const responder = (cuerpo: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(cuerpo), {
    status,
    headers: {...cors, "content-type": "application/json"},
  });

const tokenDe = (entorno: string) =>
  entorno === "prueba" ? Deno.env.get("MP_ACCESS_TOKEN_TEST") : Deno.env.get("MP_ACCESS_TOKEN");

Deno.serve(async (peticion) => {
  if (peticion.method === "OPTIONS") return new Response("ok", {headers: cors});
  if (peticion.method !== "POST") return responder({error: "solo POST"}, 405);

  if (!Deno.env.get("MP_ACCESS_TOKEN")) {
    registrar("ERROR: falta MP_ACCESS_TOKEN");
    return responder({error: "Ahora mismo no podemos comprobarlo. Inténtalo en un rato."}, 500);
  }

  const autorizacion = peticion.headers.get("Authorization") ?? "";
  const jwt = autorizacion.replace(/^Bearer\s+/i, "");
  if (!jwt) return responder({error: "Entra de nuevo."}, 401);

  const db = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    {auth: {persistSession: false}},
  );

  try {
    // Quién es, según el token, no según lo que diga el cuerpo de la petición.
    const {data: {user}, error: errorUsuario} = await db.auth.getUser(jwt);
    if (errorUsuario || !user?.email) return responder({error: "Entra de nuevo."}, 401);

    const {data: miembros, error: errorMiembro} = await db
      .from("lr_agente_miembros").select("tenant_id").eq("user_id", user.id).limit(2);
    if (errorMiembro) throw errorMiembro;
    if (!miembros?.length) {
      return responder({error: "Tu usuario todavía no está asociado a una cuenta."}, 409);
    }
    const tenantId = miembros[0].tenant_id as string;

    // ── 1. Las suscripciones que pidió esta cuenta ──────────────────────────
    const {data: filas, error: errorFilas} = await db
      .from("lr_agente_suscripciones")
      .select("mp_preapproval_id, plan, precio, entorno, estado, meses")
      .eq("tenant_id", tenantId)
      .order("created_at", {ascending: false})
      .limit(10);
    if (errorFilas) throw errorFilas;

    // Si falla preguntar por una, se guarda y se sigue con las demás: la buena puede ser la
    // siguiente, y una caída de Mercado Pago no puede convertirse en «todavía no vemos tu pago»,
    // que es mentira y manda al cliente a escribirnos.
    let falloPreguntar: unknown = null;

    for (const fila of filas ?? []) {
      const token = tokenDe(String(fila.entorno));
      if (!token) continue;

      // Una cancelada no resucita, y preguntar por ella gasta una de las pocas consultas seguidas
      // que Mercado Pago deja. Pulsar «Activar» varias veces deja canceladas detrás, así que sin
      // esto el botón de verificar se vuelve más propenso al 429 cuanto más lo ha intentado el
      // cliente. Que es justo al revés de lo que hace falta.
      if (String(fila.estado) === "cancelled") continue;

      let sus: Suscripcion | null;
      try {
        sus = await pedirSuscripcion(String(fila.mp_preapproval_id), token);
      } catch (e) {
        registrar("no se pudo preguntar por", fila.mp_preapproval_id, "|", e instanceof Error ? e.message : e);
        falloPreguntar = e;
        continue;
      }
      if (!sus) continue;
      await anotarEstado(db, sus.id, sus.estado);
      if (!activaSegunEstado(sus.estado)) continue;

      const plan = planPorClave(String(fila.plan)) as Plan | null;
      if (!plan) {
        registrar("ERROR: la fila apunta a un plan que ya no existe:", fila.plan);
        continue;
      }

      const precio = Number(fila.precio);
      if (sus.importe > 0 && Math.abs(sus.importe - precio) > 0.01) {
        // Igual que en el webhook: el importe no decide el plan, pero un cobro que no es el del
        // plan tampoco lo activa.
        registrar("importe que no cuadra:", sus.importe, "esperado", precio);
        continue;
      }

      return await aplicar(db, tenantId, sus, plan, Number(fila.meses) || 1);
    }

    // ── 2. Los enlaces viejos, por el correo del pagador ────────────────────
    //
    // Esta es la parte que se puede suplantar, y por eso la guarda está aquí y no arriba. Mirar
    // solo si `email_confirmed_at` tiene valor NO basta, y esto está medido, no supuesto: con la
    // opción «Confirm email» apagada en el panel de Supabase, la cuenta sale confirmada sola veinte
    // milisegundos después de crearse. El campo está puesto y no significa nada.
    //
    // Así que se mira cuánto tardó. Una persona que abre su correo y pulsa un enlace no lo hace en
    // menos de unos segundos; un autoconfirmado tarda milisegundos.
    const confirmado = user.email_confirmed_at ? Date.parse(user.email_confirmed_at) : NaN;
    const creado = user.created_at ? Date.parse(user.created_at) : NaN;
    const loConfirmoUnaPersona =
      Number.isFinite(confirmado) && Number.isFinite(creado) && confirmado - creado >= 5000;

    if (loConfirmoUnaPersona) {
      const viejo = await buscarPorCorreo(user.email, Deno.env.get("MP_ACCESS_TOKEN")!);
      if (viejo) {
        const plan = planDe(viejo.planId) as Plan;
        registrar("pago por un enlace viejo:", plan.clave);
        return await aplicar(db, tenantId, viejo, plan);
      }
    }

    // Si no pudimos ni preguntar, no se dice «no vemos tu pago»: no lo sabemos.
    if (falloPreguntar) throw falloPreguntar;

    return responder({
      estado: "sin_pago",
      mensaje: "Todavía no vemos tu pago. Si acabas de pagar, espera un minuto y vuelve a " +
        "pulsar aquí; si pagaste con otro correo, escríbenos y lo arreglamos.",
    });
  } catch (e) {
    registrar("ERROR:", e instanceof Error ? e.message : e);
    return responder({error: "Ahora mismo no podemos comprobarlo. Inténtalo en un rato."}, 500);
  }
});

async function pedirSuscripcion(id: string, token: string): Promise<Suscripcion | null> {
  const r = await fetch(`${MP_API}/preapproval/${encodeURIComponent(id)}`, {
    headers: {Authorization: `Bearer ${token}`},
  });
  if (r.status === 404 || r.status === 400) return null;
  if (!r.ok) throw new Error(`preapproval devolvió ${r.status}`);
  return leerSuscripcion(await r.json(), id);
}

/** La mejor suscripción vieja a nombre de ese correo, o null. */
async function buscarPorCorreo(correo: string, token: string): Promise<Suscripcion | null> {
  const url = new URL(`${MP_API}/preapproval/search`);
  url.searchParams.set("payer_email", correo);
  url.searchParams.set("status", "authorized");
  const r = await fetch(url, {headers: {Authorization: `Bearer ${token}`}});
  if (!r.ok) throw new Error(`preapproval/search devolvió ${r.status}`);
  const encontrado = await r.json();

  // Solo valen las de los enlaces viejos y autorizadas. `status` en la búsqueda ya filtra, pero se
  // vuelve a mirar aquí: un filtro que se cae en silencio en la API ajena no debe activar planes.
  const suyas = (encontrado.results ?? [])
    .map((s: Record<string, unknown>) => leerSuscripcion(s))
    .filter((s: Suscripcion) => activaSegunEstado(s.estado) && planDe(s.planId));
  if (!suyas.length) return null;

  // Si hubiera varias, la de más tope: es lo último que contrató y es lo que no deja a nadie peor
  // de lo que pagó.
  suyas.sort((a: Suscripcion, b: Suscripcion) =>
    (planDe(b.planId)!.limite_leads - planDe(a.planId)!.limite_leads));
  return suyas[0];
}

// deno-lint-ignore no-explicit-any
async function aplicar(db: any, tenantId: string, sus: Suscripcion, plan: Plan, meses = 1) {
  const resultado = await aplicarSuscripcion(db, tenantId, sus, plan, meses);

  if (resultado.hecho === "ya_es_de_otra_cuenta") {
    // Puede ser un intento de apropiarse de la suscripción de otro, o dos cuentas de la misma
    // empresa. No se adivina: se niega y queda registrado.
    registrar("suscripción ya asignada a otra cuenta | cuenta que la pidió:", tenantId);
    return responder({
      error: "Ese pago ya está asociado a otra cuenta. Escríbenos y lo revisamos.",
    }, 409);
  }
  if (resultado.hecho !== "activado") {
    return responder({estado: "sin_pago", mensaje: "No pudimos activar ese pago."});
  }

  registrar("activado por el panel:", resultado.plan, "| cuenta:", tenantId);
  return responder({estado: "activo", plan: resultado.plan});
}
