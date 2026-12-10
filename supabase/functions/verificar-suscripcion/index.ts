// verificar-suscripcion — el botón «Ya pagué, verificar mi plan» del panel.
//
// Existe porque el webhook puede no llegar: Mercado Pago todavía no ha dado la clave de firma, una
// notificación puede perderse, y un cliente que acaba de pagar no debería quedarse mirando una
// pantalla que no cambia. Esto le deja comprobarlo él.
//
// ── El agujero que esto tendría si no se vigilara ──────────────────────────
//
// Busca la suscripción por el correo de quien ha entrado. Y cualquiera puede registrarse con
// cualquier correo: basta con poner el de un cliente que ya paga para que le activemos a uno el
// plan del otro. No es rebuscado, es la primera idea que se le ocurre a quien lo intente.
//
// Lo único que lo impide es que el correo esté confirmado: el de otra persona no se puede
// confirmar, porque el enlace llega a su buzón. Por eso esto NO se apoya en la opción «Confirm
// email» del panel de Supabase —una casilla que alguien puede apagar un martes por la tarde para
// probar algo— sino que comprueba `email_confirmed_at` del propio usuario, aquí dentro, en cada
// llamada. Con la casilla apagada, este botón deja de activar planes y lo dice. Es incómodo a
// propósito: la alternativa es regalar el producto.
//
// Y una suscripción solo puede pertenecer a una cuenta: lo impone un índice único en la base y se
// comprueba antes para poder contestar algo que se entienda.

import {createClient} from "jsr:@supabase/supabase-js@2";
import {aplicarSuscripcion, leerSuscripcion, type Suscripcion} from "../_compartido/activar.ts";
import {planDe, activaSegunEstado} from "../_compartido/planes.js";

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

Deno.serve(async (peticion) => {
  if (peticion.method === "OPTIONS") return new Response("ok", {headers: cors});
  if (peticion.method !== "POST") return responder({error: "solo POST"}, 405);

  const tokenMp = Deno.env.get("MP_ACCESS_TOKEN");
  if (!tokenMp) {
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

    // ── La guarda ───────────────────────────────────────────────────────────
    //
    // Un correo sin confirmar puede ser el de cualquiera, y con eso se le quita el plan a quien
    // pagó. Pero mirar solo si `email_confirmed_at` tiene valor NO basta, y esto está medido, no
    // supuesto: con la opción «Confirm email» apagada en el panel de Supabase, la cuenta sale
    // confirmada sola veinte milisegundos después de crearse. El campo está puesto y no significa
    // nada.
    //
    // Así que se mira cuánto tardó. Una persona que abre su correo y pulsa un enlace no lo hace en
    // menos de unos segundos; un autoconfirmado tarda milisegundos. Con esto el botón sigue siendo
    // seguro aunque alguien apague la casilla un martes por la tarde, que es exactamente lo que no
    // quiero que dependa de acordarse.
    const confirmado = user.email_confirmed_at ? Date.parse(user.email_confirmed_at) : NaN;
    const creado = user.created_at ? Date.parse(user.created_at) : NaN;
    const loConfirmoUnaPersona =
      Number.isFinite(confirmado) && Number.isFinite(creado) && confirmado - creado >= 5000;

    if (!loConfirmoUnaPersona) {
      registrar("rechazado: el correo no lo confirmó una persona");
      return responder({
        error: "Antes de verificar el pago tienes que confirmar tu correo desde el mensaje que " +
          "te mandamos. Si no te llegó, escríbenos y lo resolvemos.",
      }, 403);
    }

    const {data: tenantId, error: errorTenant} = await db.rpc(
      "lr_agente_tenant_por_correo",
      {p_correo: user.email},
    );
    if (errorTenant) throw errorTenant;
    if (!tenantId) {
      return responder({error: "Tu usuario todavía no está asociado a una cuenta."}, 409);
    }

    // Se le pregunta a Mercado Pago por las suscripciones de ESE correo, el confirmado.
    const url = new URL(`${MP_API}/preapproval/search`);
    url.searchParams.set("payer_email", user.email);
    url.searchParams.set("status", "authorized");
    const r = await fetch(url, {headers: {Authorization: `Bearer ${tokenMp}`}});
    if (!r.ok) throw new Error(`preapproval/search devolvió ${r.status}`);
    const encontrado = await r.json();

    // Solo valen las nuestras y autorizadas. `status` en la búsqueda ya filtra, pero se vuelve a
    // mirar aquí: un filtro que se cae en silencio en la API ajena no debe activar planes.
    const suyas = (encontrado.results ?? [])
      .map((s: Record<string, unknown>) => leerSuscripcion(s))
      .filter((s: Suscripcion) => activaSegunEstado(s.estado) && planDe(s.planId));

    if (!suyas.length) {
      return responder({
        estado: "sin_pago",
        mensaje: "Todavía no vemos un pago a nombre de " + user.email +
          ". Si pagaste con otro correo, escríbenos y lo arreglamos.",
      });
    }

    // Si hubiera varias, la de más tope: es lo último que contrató y es lo que no deja a nadie
    // peor de lo que pagó.
    suyas.sort((a: Suscripcion, b: Suscripcion) =>
      (planDe(b.planId)!.limite_leads - planDe(a.planId)!.limite_leads));
    const sus = suyas[0];

    const resultado = await aplicarSuscripcion(db, tenantId as string, sus);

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
  } catch (e) {
    registrar("ERROR:", e instanceof Error ? e.message : e);
    return responder({error: "Ahora mismo no podemos comprobarlo. Inténtalo en un rato."}, 500);
  }
});
