// Atajo para lo que no necesita al modelo de lenguaje:
//   · el clic en un botón o en una fila de lista (llega con su id: foto_<producto> o foto_ambos);
//   · un «sí», «dale» o «mándame» corto después de «¿quieres que te mande la foto?»;
//   · un nombre suelto de uno de los modelos mostrados.
// Las fotos salen directo. Así el modelo no puede volver a listar los mismos productos ni repetir la
// pregunta, y la respuesta tarda lo que tarda en bajar y subir las imágenes.
import { anotar } from "./base.ts";
import { enviarPayload, enviarTexto } from "./whatsapp.ts";
import { guardarEstadoIA, guardarMensajePropio, historial } from "./datos.ts";
import { enviarFotoProducto, prepararFotos, vistosEnTalla, type ContextoComercio } from "./comercio.ts";
import { enviarCarrusel } from "./carrusel.ts";
import { buildWhatsAppPayload } from "../_compartido/payloadwa.js";
import { elegirModelos, esAfirmacionCorta, opcionesDeModelos, vigente } from "../_compartido/estadoconv.js";
import { debePreguntarNombre, preguntaDeNombre } from "../_compartido/nombre.js";
import { tallaSola } from "../_compartido/fotostalla.js";

type Modelo = { id: string; nombre: string };
type Ajustes = {
  accion_si_foto: string;
  catalogo_limite: number;
  usar_botones: boolean;
  umbral_lista: number;
  boton_ver_ambos: boolean;
  pedir_nombre?: boolean;
  pregunta_nombre?: string | null;
  fotos_al_saber_talla?: boolean;
  pregunta_tras_fotos?: string;
};

const nombreCorto = (n: string) => {
  const p = n.trim().split(/\s+/);
  return p.length > 1 ? p.slice(1).join(" ") : n;
};

/**
 * «Pedir el nombre primero»: en una conversación nueva, la primera respuesta es solo la pregunta del nombre
 * (sin fotos ni precios todavía). Sale directo, sin modelo: es lo mismo siempre y no cuesta nada.
 * Devuelve true si la mandó. Se pregunta una sola vez; si el cliente no contesta el nombre, la venta sigue.
 */
export async function atajoDeNombre(
  ctx: ContextoComercio & { config: Ajustes },
  estado: Record<string, any> | undefined,
): Promise<boolean> {
  if (ctx.config.pedir_nombre !== true || ctx.prueba) return false;
  const cliente = ctx.cliente;
  const waId = ctx.conversacion.wa_id;
  const e = estado ?? {};
  if (e.nombre_cliente || e.nombre_preguntado === true) return false;
  const previos = await historial(cliente, waId, 20);
  const decision = debePreguntarNombre({
    activo: true,
    nombre: e.nombre_cliente,
    preguntado: e.nombre_preguntado,
    hayRespuestasPrevias: previos.some((m) => m.rol === "asistente"),
  });
  if (!decision) return false;
  const pregunta = preguntaDeNombre(ctx.config.pregunta_nombre);
  const id = await enviarTexto(cliente, waId, pregunta);
  await guardarMensajePropio(cliente, waId, pregunta, "asistente", id);
  await guardarEstadoIA(cliente, waId, { ...e, nombre_preguntado: true, at: new Date().toISOString() });
  await anotar("info", "webhook", "se pidió el nombre del cliente", {}, waId, cliente.tenantId);
  return true;
}

/**
 * «Mandar las fotos apenas se sabe la talla» (lo enciende el dueño): si el mensaje solo dice la talla, salen las
 * fotos de lo disponible y la pregunta del negocio, sin modelo. Sin nada en esa talla, contesta el modelo.
 */
export async function atajoDeTalla(
  ctx: ContextoComercio & { config: Ajustes },
  texto: string,
  estado: Record<string, any> | undefined,
): Promise<boolean> {
  if (ctx.config.fotos_al_saber_talla !== true || ctx.prueba) return false;
  const talla = tallaSola(texto);
  if (!talla) return false;
  // Las de esta talla ya salieron hace poco: no se repiten solas.
  if (estado?.fotos_talla === talla && vigente(estado)) return false;
  const cliente = ctx.cliente;
  const waId = ctx.conversacion.wa_id;
  const inicio = Date.now();
  const vistos = (await vistosEnTalla(ctx, talla)) as { producto_id: string; nombre: string }[];
  if (!vistos.length) return false;
  const cierre = ctx.config.pregunta_tras_fotos || "¿Cuál te gusta más?";
  // Con dos o más, un solo carrusel con la pregunta arriba. Con uno, con los botones apagados o si Meta no lo
  // acepta, las fotos salen una por una y la pregunta después.
  let enviados: Modelo[] = vistos.map((p) => ({ id: p.producto_id, nombre: p.nombre }));
  const idCarrusel = ctx.config.usar_botones ? await enviarCarrusel(ctx, cierre, enviados, vistos) : null;
  const enCarrusel = idCarrusel !== null;
  if (enCarrusel) {
    await guardarMensajePropio(cliente, waId, cierre, "asistente", idCarrusel || null);
  } else {
    await prepararFotos(ctx, enviados.map((m) => m.id));
    const salidas: Modelo[] = [];
    for (const m of enviados) {
      const r = (await enviarFotoProducto(ctx, { producto_id: m.id })) as { ok?: boolean };
      if (r?.ok) salidas.push(m);
    }
    if (!salidas.length) return false;
    enviados = salidas;
    const id = await enviarTexto(cliente, waId, cierre);
    await guardarMensajePropio(cliente, waId, cierre, "asistente", id);
  }
  await guardarEstadoIA(cliente, waId, {
    ...(estado ?? {}),
    fase: "eligiendo",
    modelos: enviados,
    vistos,
    talla,
    fotos_talla: talla,
    at: new Date().toISOString(),
  });
  await anotar("info", "webhook", "atajo de fotos por talla", {
    talla, fotos: enCarrusel ? 0 : enviados.length, carrusel: enCarrusel ? Math.min(enviados.length, 10) : 0, ms: { total: Date.now() - inicio },
  }, waId, cliente.tenantId);
  return true;
}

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

  // Dos o más modelos: un solo carrusel (una tarjeta por modelo, con foto, nombre, precio y «Me interesa») en vez de
  // varias fotos sueltas. Es lo mismo que ya hace el agente cuando nombra varios modelos. Si no se puede (botones
  // apagados, prueba, sin fotos, Meta lo rechaza) salen las fotos una por una, como siempre.
  if (elegidos.length >= 2 && ctx.config.usar_botones) {
    const cuerpoCarrusel = "Ahí los tienes. ¿Cuál te gusta más?";
    const idCarrusel = await enviarCarrusel(ctx, cuerpoCarrusel, elegidos.slice(0, 10), (Array.isArray(estado?.vistos) ? estado!.vistos : []) as Record<string, any>[]);
    if (idCarrusel !== null) {
      await guardar(cuerpoCarrusel, idCarrusel || null);
      await guardarEstadoIA(cliente, waId, {
        ...(estado ?? {}),
        fase: "eligiendo",
        modelos: modelos.length ? modelos : elegidos,
        at: new Date().toISOString(),
      });
      await anotar("info", "webhook", "atajo de fotos", {
        fotos: 0, carrusel: Math.min(elegidos.length, 10), via: botonId ? "boton" : "texto", ms: { total: Date.now() - inicio },
      }, waId, cliente.tenantId);
      return true;
    }
  }

  let enviadas = 0;
  await prepararFotos(ctx, elegidos.slice(0, 3).map((m) => m.id));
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
