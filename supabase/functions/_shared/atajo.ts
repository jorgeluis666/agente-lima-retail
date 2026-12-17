// Atajo para lo que no necesita al modelo de lenguaje:
//   · el clic en un botón o en una fila de lista (llega con su id: foto_<producto> o foto_ambos);
//   · un «sí», «dale» o «mándame» corto después de «¿quieres que te mande la foto?»;
//   · un nombre suelto de uno de los modelos mostrados.
// Las fotos salen directo. Así el modelo no puede volver a listar los mismos productos ni repetir la
// pregunta, y la respuesta tarda lo que tarda en bajar y subir las imágenes.
import { anotar } from "./base.ts";
import { enviarPayload, enviarTexto } from "./whatsapp.ts";
import { guardarEstadoIA, guardarMensajePropio } from "./datos.ts";
import { enviarFotoProducto, type ContextoComercio } from "./comercio.ts";
import { buildWhatsAppPayload } from "../_compartido/payloadwa.js";
import { elegirModelos, esAfirmacionCorta, opcionesDeModelos, vigente } from "../_compartido/estadoconv.js";

type Modelo = { id: string; nombre: string };
type Ajustes = {
  accion_si_foto: string;
  catalogo_limite: number;
  usar_botones: boolean;
  umbral_lista: number;
  boton_ver_ambos: boolean;
};

const nombreCorto = (n: string) => {
  const p = n.trim().split(/\s+/);
  return p.length > 1 ? p.slice(1).join(" ") : n;
};

/** Devuelve true si atendió el mensaje (no hay que llamar al modelo). */
export async function atajoDeFotos(
  ctx: ContextoComercio & { config: Ajustes },
  texto: string,
  estado: Record<string, any> | undefined,
  botonId?: string,
): Promise<boolean> {
  const cliente = ctx.cliente;
  const waId = ctx.conversacion.wa_id;
  const inicio = Date.now();
  const modelos = (Array.isArray(estado?.modelos) ? estado!.modelos : []) as Modelo[];
  const guardar = async (cuerpo: string, id: string | null) => {
    await guardarMensajePropio(cliente, waId, cuerpo, "asistente", id);
  };

  // ¿Qué modelos hay que mostrar?
  let elegidos: Modelo[] = [];
  let ambiguo = false;
  if (botonId && /^foto_/.test(botonId)) {
    // Un clic dice exactamente qué se eligió: no depende de que el estado siga vigente.
    if (botonId === "foto_ambos") elegidos = modelos.slice(0, 3);
    else elegidos = [{ id: botonId.slice(5), nombre: modelos.find((m) => m.id === botonId.slice(5))?.nombre ?? "" }];
  } else {
    if (!estado || estado.fase !== "esperando_foto" || !vigente(estado)) return false;
    elegidos = elegirModelos(texto, modelos);
    ambiguo = elegidos.length === modelos.length && modelos.length > 1 && esAfirmacionCorta(texto);
  }
  if (!elegidos.length) return false;

  // «Sí» sin decir cuál: lo que el dueño eligió en «Mejora tu Agente». Con más de tres modelos no se
  // mandan fotos al azar: se ofrece la lista para que elija.
  if (ambiguo && (ctx.config.accion_si_foto !== "fotos" || modelos.length > 3)) {
    const nombres = modelos.map((m) => nombreCorto(m.nombre));
    const pregunta = modelos.length <= 3
      ? `¿De cuál te mando la foto: ${nombres.slice(0, -1).join(", ")} o ${nombres[nombres.length - 1]}?`
      : "¿De cuál te mando la foto?";
    const usaBotones = ctx.config.usar_botones && (ctx.config.accion_si_foto === "botones" || modelos.length > 3);
    let id: string | null = null;
    if (usaBotones) {
      const armado = buildWhatsAppPayload(waId, {
        mensaje: pregunta,
        opciones: opcionesDeModelos(modelos, estado?.vistos),
      }, ctx.config);
      try {
        id = await enviarPayload(cliente, armado.payload);
      } catch (e) {
        await anotar("error", "webhook", "no se pudo mandar la lista de modelos", { error: String(e) }, waId, cliente.tenantId);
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

  const faltan = modelos.filter((m) => !elegidos.some((e) => e.id === m.id)).length;
  const cierre = enviadas === 1
    ? (faltan > 0 ? "Ahí lo tienes. ¿Te gusta o prefieres ver otro?" : "Ahí lo tienes. ¿Qué te parece?")
    : "Ahí los tienes. ¿Cuál te gusta más?";
  const id = await enviarTexto(cliente, waId, cierre);
  await guardar(cierre, id);
  await guardarEstadoIA(cliente, waId, {
    ...(estado ?? {}),
    fase: "eligiendo",
    modelos: modelos.length ? modelos : elegidos,
    at: new Date().toISOString(),
  });
  await anotar("info", "webhook", "atajo de fotos", {
    fotos: enviadas, via: botonId ? "boton" : "texto", ms: { total: Date.now() - inicio },
  }, waId, cliente.tenantId);
  return true;
}
