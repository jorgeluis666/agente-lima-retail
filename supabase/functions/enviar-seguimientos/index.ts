// enviar-seguimientos — el mensaje que recupera al cliente que dejó en visto.
//
// Lo llama pg_cron cada 30 minutos (supabase/sql/150-seguimiento.sql). Busca conversaciones donde
// el cliente mostró interés (semáforo verde o amarillo), el asistente contestó y el cliente se
// quedó callado X horas, y le escribe UNA vez para retomar la venta.
//
// ── Las reglas, que son las del producto y no se negocian aquí ─────────────
//
//   · Solo dentro de la ventana gratuita de Meta: menos de 22 h desde el último mensaje del
//     cliente. La consulta de la base ya lo exige; aquí no se vuelve a calcular a mano.
//   · Un seguimiento por conversación, para siempre. Lo garantiza `lr_agente_seguimiento_reclamar`
//     —un UPDATE que gana uno solo— ANTES de gastar un token. Si el envío falla, NO se devuelve el
//     reclamo: perder un seguimiento es mejor que repetir llamadas al modelo cada media hora.
//   · Cuenta contra el plan como cualquier otra atención: pasa por el mismo freno, aparta su
//     reserva y descuenta sus Tokens LR (`llamada = 'seguimiento'`). Sin saldo, no se escribe.
//   · De noche no se manda (22:00–07:00 en Lima). La ventana de 22 h da margen de sobra para
//     esperar a la mañana.
//
// ── Quién puede llamarla ───────────────────────────────────────────────────
//
// Es pública (verify_jwt = false) porque pg_net no tiene sesión. Se defiende con un secreto que
// vive en Vault y que la propia base compara: ver `lr_agente_seguimiento_autorizar`. No hay secreto
// en el repositorio ni en las variables de la función.
import { anotar, db } from "../_shared/base.ts";
import { clienteDelTenant } from "../_shared/cliente.ts";
import {
  guardarMensajePropio,
  historial,
  leerConfig,
  leerConocimiento,
  leerCriterios,
  leerEstandares,
  leerGoogle,
  leerModo,
} from "../_shared/datos.ts";
import { responder, type Contexto } from "../_shared/asistente.ts";
import { abrirAtencion, liberarReserva } from "../_shared/freno.ts";
import { enviarTexto } from "../_shared/whatsapp.ts";

const TOPE_POR_CORRIDA = 20;

// La hora en Lima, sin depender de la zona del servidor. De noche —22:00 a 07:00— no se escribe.
function esDeNoche(ahora = new Date()): boolean {
  const hora = Number(
    new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hour12: false, timeZone: "America/Lima" })
      .format(ahora),
  );
  return hora >= 22 || hora < 7;
}

type Candidata = { tenant_id: string; wa_id: string; ultimo_cliente_at: string; horas: number };

async function seguir(candidata: Candidata): Promise<"enviado" | "omitido"> {
  const { tenant_id: tenantId, wa_id: waId } = candidata;

  const cliente = await clienteDelTenant(tenantId);
  if (!cliente) return "omitido";

  const config = await leerConfig(cliente);
  if (!config.bot_activo || !config.seguimiento_activo) return "omitido";

  // La prueba controlada: si el negocio limitó el bot a unos números, el seguimiento también.
  const suyo = waId.replace(/\D/g, "");
  if (config.numeros_permitidos.length && !config.numeros_permitidos.includes(suyo)) return "omitido";

  // El seguimiento empuja hacia la reunión: en un negocio que vende productos no corresponde, y
  // hasta que el catálogo llegue al asistente no hay otro mensaje que mandar. Se omite.
  if ((await leerModo(cliente)) === "ecommerce") return "omitido";

  // El freno de siempre. Es un lead que ya contaba este periodo, así que no gasta cupo de leads;
  // lo que comprueba es el plan, el saldo y la reserva.
  const permiso = await abrirAtencion(cliente, waId);
  if (!permiso.ok) return "omitido";

  try {
    // Reclamar antes de gastar. Si otra corrida se adelantó, o el cliente escribió mientras tanto,
    // aquí se queda.
    const { data: reclamada, error } = await db().rpc("lr_agente_seguimiento_reclamar", {
      p_tenant: tenantId,
      p_wa_id: waId,
      p_ultimo_cliente: candidata.ultimo_cliente_at,
    });
    if (error || reclamada !== true) return "omitido";

    const [estandares, conocimiento, criterios, google, conversacion] = await Promise.all([
      leerEstandares(cliente),
      leerConocimiento(cliente),
      leerCriterios(cliente),
      config.calendar_id ? leerGoogle(cliente) : Promise.resolve(null),
      db().from("lr_suite_agenda_conversaciones").select("*")
        .eq("tenant_id", tenantId).eq("wa_id", waId).single(),
    ]);
    if (conversacion.error || !conversacion.data) return "omitido";

    const previos = await historial(cliente, waId, 20);
    const ctx: Contexto = {
      cliente,
      conversacion: conversacion.data,
      config,
      google,
      estandares,
      conocimiento,
      criterios,
      citaCreada: null,
      huecosOfrecidos: [],
      turno: `seguimiento-${Date.now()}`,
      // Las horas de silencio: es lo que activa el bloque «Este mensaje lo empiezas tú».
      seguimiento: Number(candidata.horas) || config.seguimiento_horas,
      respuestasDadas: previos.filter((m) => m.rol === "asistente").length,
    };

    const resultado = await responder(ctx, previos);

    // Si el filtro de estándares frenó el borrador, lo que saldría es la «respuesta segura», que
    // contesta a un mensaje del cliente que aquí no existe. Mejor callar. Lo mismo si el modelo
    // decidió pasar la conversación a una persona o no escribió nada.
    if (resultado.veredicto === "frenado" || resultado.transferido || !resultado.texto.trim()) {
      await anotar("info", "webhook", "seguimiento descartado por el filtro", {
        veredicto: resultado.veredicto,
        transferido: resultado.transferido,
      }, waId, tenantId);
      return "omitido";
    }

    const waMessageId = await enviarTexto(cliente, waId, resultado.texto);
    await guardarMensajePropio(cliente, waId, resultado.texto, "asistente", waMessageId);
    await anotar("info", "webhook", "seguimiento enviado", {
      horas_de_silencio: candidata.horas,
      semaforo: ctx.conversacion.semaforo ?? null,
    }, waId, tenantId);
    return "enviado";
  } catch (fallo) {
    await anotar("error", "webhook", "no se pudo enviar el seguimiento", {
      error: String(fallo),
    }, waId, tenantId);
    return "omitido";
  } finally {
    await liberarReserva(permiso.reserva_id);
  }
}

Deno.serve(async (peticion) => {
  if (peticion.method !== "POST") return new Response("método no permitido", { status: 405 });

  const secreto = peticion.headers.get("x-cron-secreto") ?? "";
  const { data: autorizada } = await db().rpc("lr_agente_seguimiento_autorizar", {
    p_secreto: secreto,
  });
  if (autorizada !== true) return new Response("no autorizado", { status: 401 });

  if (esDeNoche()) {
    return Response.json({ pospuesto: "de noche" });
  }

  const { data, error } = await db().rpc("lr_agente_seguimiento_candidatas", {
    p_limite: TOPE_POR_CORRIDA,
  });
  if (error) {
    await anotar("error", "webhook", "no se pudieron buscar seguimientos", { error: error.message });
    return Response.json({ error: "no se pudo buscar" }, { status: 500 });
  }

  const candidatas = (data ?? []) as Candidata[];
  let enviados = 0;
  // De una en una: cada una llama al modelo y a Meta, y hacerlo en paralelo no gana nada que
  // importe con 20 como mucho cada media hora.
  for (const candidata of candidatas) {
    if ((await seguir(candidata)) === "enviado") enviados += 1;
  }

  return Response.json({ candidatas: candidatas.length, enviados });
});
