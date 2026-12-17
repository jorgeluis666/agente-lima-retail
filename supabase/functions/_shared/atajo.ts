// Atajo para «sí» corto: si el último mensaje del agente ofreció mandar fotos y el cliente contesta
// «sí», «dale», «mándame» o nombra un modelo, las fotos salen directamente. No se consulta al modelo
// de lenguaje: así no puede volver a listar los mismos productos ni repetir la pregunta, y la
// respuesta llega en lo que tarda en bajar y subir las imágenes.
import { anotar } from "./base.ts";
import { enviarBotones, enviarTexto } from "./whatsapp.ts";
import { guardarEstadoIA, guardarMensajePropio } from "./datos.ts";
import { enviarFotoProducto, type ContextoComercio } from "./comercio.ts";
import { botonesDeModelos, elegirModelos, esAfirmacionCorta, vigente } from "../_compartido/estadoconv.js";

type Modelo = { id: string; nombre: string };

const nombreCorto = (n: string) => {
  const p = n.trim().split(/\s+/);
  return p.length > 1 ? p.slice(1).join(" ") : n;
};

/** Devuelve true si atendió el mensaje (no hay que llamar al modelo). */
export async function atajoDeFotos(
  ctx: ContextoComercio & { config: { accion_si_foto: string; catalogo_limite: number } },
  texto: string,
  estado: Record<string, any> | undefined,
): Promise<boolean> {
  if (!estado || estado.fase !== "esperando_foto" || !vigente(estado)) return false;
  const modelos = (Array.isArray(estado.modelos) ? estado.modelos : []) as Modelo[];
  const elegidos = elegirModelos(texto, modelos);
  if (!elegidos.length) return false;

  const cliente = ctx.cliente;
  const waId = ctx.conversacion.wa_id;
  const inicio = Date.now();
  const guardar = async (cuerpo: string, id: string | null) => {
    await guardarMensajePropio(cliente, waId, cuerpo, "asistente", id);
  };

  // «Sí» sin decir cuál, con dos o tres modelos: según lo que el dueño eligió en «Mejora tu Agente».
  const ambiguo = elegidos.length === modelos.length && modelos.length > 1 && esAfirmacionCorta(texto);
  if (ambiguo && ctx.config.accion_si_foto !== "fotos") {
    const nombres = modelos.map((m) => nombreCorto(m.nombre));
    const pregunta = `¿De cuál te mando la foto: ${nombres.slice(0, -1).join(", ")} o ${nombres[nombres.length - 1]}?`;
    let id: string | null = null;
    const botones = botonesDeModelos(modelos);
    if (ctx.config.accion_si_foto === "botones" && botones.length) {
      try {
        id = await enviarBotones(cliente, waId, pregunta, botones);
      } catch (e) {
        await anotar("error", "webhook", "no se pudieron mandar los botones", { error: String(e) }, waId, cliente.tenantId);
        id = await enviarTexto(cliente, waId, pregunta);
      }
    } else {
      id = await enviarTexto(cliente, waId, pregunta);
    }
    await guardar(pregunta, id);
    await anotar("info", "webhook", "atajo de fotos: se pidió elegir", {
      accion: ctx.config.accion_si_foto, ms: { total: Date.now() - inicio },
    }, waId, cliente.tenantId);
    return true;
  }

  let enviadas = 0;
  for (const m of elegidos.slice(0, 3)) {
    const r = (await enviarFotoProducto(ctx, { producto_id: m.id })) as { ok?: boolean };
    if (r?.ok) enviadas += 1;
  }
  // Si ninguna salió, que conteste el modelo: sabe explicarlo y ofrecer otra cosa.
  if (!enviadas) return false;

  const faltan = modelos.length - elegidos.length;
  const cierre = enviadas === 1
    ? (faltan > 0 ? "Ahí lo tienes. ¿Te gusta o prefieres ver el otro?" : "Ahí lo tienes. ¿Qué te parece?")
    : "Ahí los tienes. ¿Cuál te gusta más?";
  const id = await enviarTexto(cliente, waId, cierre);
  await guardar(cierre, id);
  await guardarEstadoIA(cliente, waId, { ...estado, fase: "eligiendo", at: new Date().toISOString() });
  await anotar("info", "webhook", "atajo de fotos", {
    fotos: enviadas, ms: { total: Date.now() - inicio },
  }, waId, cliente.tenantId);
  return true;
}
