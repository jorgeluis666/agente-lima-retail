// vista-previa-prompt — «Ver lo que el agente lee ahora»: el prompt armado para un mensaje de ejemplo.
//
// SOLO LECTURA. No llama al modelo, no escribe nada y no manda nada por WhatsApp: arma el prompt con
// el mismo armador que usa el agente (`promptParaVistaPrevia` en _shared/asistente.ts, que a su vez
// usa `decidirModulos` y `promptPartes`, las mismas funciones de cada mensaje real) y lo devuelve.
//
// De quién es lo que se lee: la cuenta sale del JWT, nunca del cuerpo. Todas las lecturas van
// filtradas por esa cuenta, así que no puede salir nada de otro negocio. Solo quien administra
// (admin o agencia) puede pedirlo: el prompt lleva los datos de cobro que el dueño cargó.
//
// Lo que NO se muestra: el material de apoyo que añade la agencia desde «Agentes IA» (es de la
// agencia, no del negocio) ni los productos que el agente busca en el catálogo al contestar (viven
// en la base y cambian a cada mensaje). Se avisa en la respuesta para que el panel lo diga.

import { createClient } from "@supabase/supabase-js";
import {
  leerConfig,
  leerConocimiento,
  leerCriterios,
  leerEstandares,
  leerModo,
  leerReglasModulos,
  leerTemas,
} from "../_shared/datos.ts";
import { promptParaVistaPrevia } from "../_shared/asistente.ts";
import type { Cliente } from "../_shared/cliente.ts";
import type { Contexto } from "../_shared/asistente.ts";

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

const MENSAJE_DE_EJEMPLO = "Hola, ¿tienen zapatillas en talla 40? ¿Cómo puedo pagar?";
// Lo que se acepta como mensaje de ejemplo: suficiente para una frase, no para pegar un documento.
const MAX_MENSAJE = 300;

Deno.serve(async (peticion) => {
  if (peticion.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (peticion.method !== "POST") return responder({ error: "solo POST" }, 405);

  const jwt = (peticion.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!jwt) return responder({ error: "Entra de nuevo." }, 401);

  let cuerpo: { mensaje?: unknown };
  try {
    cuerpo = await peticion.json();
  } catch {
    return responder({ error: "Petición ilegible." }, 400);
  }
  const pedido = typeof cuerpo.mensaje === "string" ? cuerpo.mensaje.trim() : "";
  const mensaje = (pedido || MENSAJE_DE_EJEMPLO).slice(0, MAX_MENSAJE);

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });

  try {
    const { data: { user }, error: errorUsuario } = await db.auth.getUser(jwt);
    if (errorUsuario || !user) return responder({ error: "Entra de nuevo." }, 401);

    const { data: miembros, error: errorMiembros } = await db
      .from("lr_agente_miembros")
      .select("tenant_id, rol")
      .eq("user_id", user.id)
      .in("rol", ["admin", "agencia"]);
    if (errorMiembros) throw errorMiembros;
    if (!miembros?.length) {
      return responder({ error: "Solo quien administra el negocio puede ver esto." }, 403);
    }
    if (miembros.length > 1) return responder({ error: "Hay más de una cuenta: abre la que quieres ver." }, 409);

    // Sin número ni token: leer no los necesita, y aquí no deben viajar.
    const cliente: Cliente = { tenantId: miembros[0].tenant_id as string, phoneNumberId: "", token: "" };

    const [config, estandares, conocimiento, criterios, reglasModulos, temas, modo] = await Promise.all([
      leerConfig(cliente),
      leerEstandares(cliente),
      leerConocimiento(cliente),
      leerCriterios(cliente),
      leerReglasModulos(cliente),
      leerTemas(cliente),
      leerModo(cliente),
    ]);

    const ctx: Contexto = {
      cliente,
      conversacion: { wa_id: "vista-previa", nombre: null, estado: "bot", etapa: "descubrimiento", resumen: "", atencion: null },
      config,
      estandares,
      conocimiento,
      criterios,
      reglasModulos,
      temas,
      citaCreada: null,
      huecosOfrecidos: [],
      modo,
    };

    const prompt = promptParaVistaPrevia(ctx, mensaje);
    return responder({
      ok: true,
      mensaje,
      modo,
      fijo: prompt.fijo,
      variable: prompt.variable,
      modulos: prompt.modulos,
      temas: prompt.temas,
      // Lo que el agente lee además de esto y aquí no se enseña.
      no_incluye: ["el material de apoyo de la agencia", "los productos que busca en el catálogo al contestar"],
    });
  } catch (e) {
    console.error("[vista-previa-prompt]", e);
    return responder({ error: "No se pudo armar la vista previa. Inténtalo de nuevo." }, 500);
  }
});