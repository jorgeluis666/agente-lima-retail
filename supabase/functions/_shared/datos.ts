// Lectura y escritura de lo que el asistente necesita saber y recordar.
import { anotar, db, lista } from "./base.ts";
import type { Cliente } from "./cliente.ts";
import { limpiarCobro } from "../_compartido/cobro.js";
import { documentosDe, ubicacionDe } from "../_compartido/ubidoc.js";

export type TipoReunion = {
  id: string;
  nombre: string;
  duracion_min: number;
  modalidad?: string;
  descripcion?: string;
  requisitos?: string[];
};

export type Config = {
  zona_horaria: string;
  horario: Record<string, [string, string][]>;
  tipos: TipoReunion[];
  duracion_default_min: number;
  granularidad_min: number;
  anticipacion_min: number;
  tope_dia: number;
  feriados: string[];
  calendar_id: string | null;
  bot_activo: boolean;
  // Con números dentro, el asistente solo contesta a esos. Vacío: contesta a todos.
  numeros_permitidos: string[];
  // Cuántas respuestas puede dar antes de dejar de informar y dedicarse a cerrar la reunión.
  // 0: sin tope, se comporta como siempre.
  tope_respuestas: number;
  // Respuesta gancho: contesta en corto, lo justo para que se vea que la agencia sabe del tema,
  // y propone la llamada. El detalle se ve en la reunión, no por WhatsApp.
  modo_gancho: boolean;
  largo_gancho: number;
  // Por qué la llamada le sirve más al cliente que seguir por chat. Sin esto, «eso lo vemos en la
  // reunión» suena a negativa: con el motivo, es una razón.
  motivo_reunion: string;
  // Quién dice ser el bot. Son las cuatro cosas que cambian de un cliente a otro, y vacías dejan
  // la frase que lleva el código, que es la de Lima Retail. Ver asistente.ts.
  negocio_nombre: string;
  negocio_servicios: string;
  asesor_nombre: string;
  cita_nombre: string;
  // El recordatorio antes de que caduque la ventana de 24 horas de WhatsApp.
  seguimiento_activo: boolean;
  seguimiento_horas: number;
  seguimiento_max: number;
  modelo_conversacion?: string;
  modelo_validacion?: string;
  // Cuántos productos devuelve una búsqueda del catálogo (negocios que venden). De 1 a 10.
  catalogo_limite: number;
  // Botones interactivos de WhatsApp cuando se ofrecen 2 o 3 modelos.
  usar_botones: boolean;
  // Desde cuántas opciones se pasa de botones (máximo 3) a una lista desplegable.
  umbral_lista: number;
  // Con exactamente dos modelos, añade el botón «Ver ambos».
  boton_ver_ambos: boolean;
  // Cuántos mensajes recientes ve el modelo (4 a 12). Menos historial = respuestas más rápidas.
  ventana_historial: number;
  // Prompt por módulos (ver _compartido/modulos.js): el módulo de cobro solo va cuando el cliente habla de pagar.
  // Apagado por defecto; se enciende por negocio.
  prompt_por_modulos?: boolean;
  // Pedir el nombre del cliente antes de enseñar nada (SQL 350). Apagado por defecto.
  pedir_nombre?: boolean;
  // Mandar las fotos apenas se sabe la talla, y la pregunta que sale después (SQL 460).
  fotos_al_saber_talla?: boolean;
  pregunta_tras_fotos?: string;
  // Descuento por llevar varios modelos (SQL 360): monto en soles (0 = apagado) y desde cuántos modelos distintos.
  descuento_combo_pen?: number;
  descuento_combo_min?: number;
  // Cómo lo pregunta este negocio; vacío = la frase genérica.
  pregunta_nombre?: string | null;
  // «Formato inteligente» (SQL 430): la IA propone el formato de la respuesta. Apagado por defecto.
  formato_ia?: boolean;
  formato_criterio?: string;
  // Ubicación de la tienda y PDF para mandar con el Formato inteligente (SQL 440). Sin datos: no se ofrecen.
  ubicacion?: { nombre: string; direccion: string; lat: number; lng: number } | null;
  documentos?: { nombre: string; cuando: string; ruta: string; archivo: string }[];
  // Qué módulos tiene encendidos el negocio. «cobro» apagado: el agente no lo carga ni ofrece el link de pago.
  modulos_activos?: string[];
  // Qué hacer con un «sí» que no dice cuál foto: mandar todas, mandar botones o preguntar el nombre.
  accion_si_foto: "fotos" | "botones" | "preguntar";
  // Cómo cobra el negocio (Yape, Plin, cuenta, abono). Ver _compartido/cobro.js. `{}` si no cargó nada.
  datos_cobro: Record<string, string>;
};

export type Estandares = {
  tono: string;
  idioma: string;
  largo_max: number;
  siempre: string[];
  nunca: string[];
  limites: Record<string, unknown>;
  derivar_si: string[];
  requisitos_cita: string[];
  respuesta_segura: string;
  // Lo que recibe el cliente al pasar la conversación a una persona. Vacío: la frase del código.
  mensaje_traspaso: string;
  // Cómo abre una conversación nueva y ejemplos de cómo responder. Vacíos: no van al prompt.
  saludo: string;
  ejemplos: string;
};

export type Conocimiento = {
  tipo: string;
  titulo: string;
  contenido: string;
};

// Un ejemplo de la Afinación de criterio. La respuesta cruda no viaja: al prompt va la buena y la
// regla que la explica, nunca la que estuvo mal.
// Las reglas «siempre» y «nunca» que el dueño escribió para un módulo del prompt (ver
// _compartido/modulos.js). Salen de lr_agente_modulos_reglas, a lo sumo 10 por módulo.
export type ReglasDeModulo = { siempre: string[]; nunca: string[] };
export type ReglasPorModulo = Record<string, ReglasDeModulo>;

// Un tema propio del negocio (SQL 330): un nombre, las palabras del cliente que lo activan y sus reglas.
export type Tema = {
  id: string;
  nombre: string;
  palabras: string[];
  siempre: string[];
  nunca: string[];
  // Nota de voz del tema (SQL 370): ruta dentro del bucket «audios-agente». Sin ella, el tema no lleva audio.
  audio_ruta?: string | null;
};

export type Criterio = {
  pregunta: string;
  respuesta_pulida: string;
  criterio: string;
};

export type Conversacion = {
  wa_id: string;
  nombre: string | null;
  estado: "bot" | "humano";
  etapa: string;
  resumen: string;
  atencion: string | null;
  // La intención de compra, según el asistente en su último turno: verde (listo para cerrar o
  // agendar), amarillo (interesado) o gris (curioso o sin señal todavía).
  semaforo?: "verde" | "amarillo" | "gris";
  // Reserva propuesta y aún sin confirmar; vacío cuando no hay ninguna.
  reserva_pendiente?: Record<string, unknown>;
  // Lo que se ofreció y mostró en el último turno (ver _compartido/estadoconv.js). Vacío si no hay.
  estado_ia?: Record<string, any>;
};

export type Mensaje = {
  rol: "cliente" | "asistente" | "equipo";
  texto: string;
  wa_message_id?: string | null;
};

// La modalidad del negocio: «servicios» (agenda citas) o «ecommerce» (vende productos). Se lee en
// cada mensaje y nunca se guarda en el contexto de una conversación anterior: si el dueño cambia de
// modalidad, el siguiente mensaje ya se atiende con la nueva. Si no se puede leer, se asume
// «servicios», que es lo que hacían todas las cuentas antes de que existiera la columna.
export type Modo = "servicios" | "ecommerce";
export async function leerModo(cliente: Cliente): Promise<Modo> {
  try {
    const { data, error } = await db()
      .from("lr_agente_tenants")
      .select("modo_negocio")
      .eq("id", cliente.tenantId)
      .maybeSingle();
    if (error) return "servicios";
    return data?.modo_negocio === "ecommerce" ? "ecommerce" : "servicios";
  } catch {
    return "servicios";
  }
}

export async function leerConfig(cliente: Cliente): Promise<Config> {
  const { data, error } = await db()
    .from("lr_suite_agenda_config")
    .select("*")
    .eq("tenant_id", cliente.tenantId)
    .maybeSingle();
  if (error) throw new Error(`No se pudo leer la configuración: ${error.message}`);

  const fila = data ?? {};
  return {
    zona_horaria: fila.zona_horaria || "America/Lima",
    horario: (fila.horario ?? {}) as Config["horario"],
    tipos: Array.isArray(fila.tipos) ? (fila.tipos as TipoReunion[]) : [],
    duracion_default_min: Number(fila.duracion_default_min ?? 30),
    granularidad_min: Number(fila.granularidad_min ?? 30),
    anticipacion_min: Number(fila.anticipacion_min ?? 120),
    tope_dia: Number(fila.tope_dia ?? 4),
    feriados: lista(fila.feriados),
    // Sin respaldo de entorno, y es importante. En la Suite, si la fila no traía calendario se
    // usaba `GOOGLE_CALENDAR_ID`, que es el de la agencia: con un solo negocio, el correcto. Aquí
    // los secretos son del proyecto entero, así que ese respaldo metería las reuniones de todos los
    // clientes en el mismo calendario, y cada uno vería las citas de los demás.
    //
    // Sin calendario propio no se rompe nada: la cita se guarda en la agenda, el asistente la
    // confirma igual y lo único que no ocurre es el evento en Google. Que es mejor que el evento en
    // el Google de otro.
    calendar_id: fila.calendar_id || null,
    bot_activo: fila.bot_activo !== false,
    // Se normalizan a dígitos: en el panel se escriben como vengan y aquí se comparan igual que
    // los manda Meta, sin «+», espacios ni guiones.
    numeros_permitidos: lista(fila.numeros_permitidos).map((n) => n.replace(/\D/g, "")).filter(Boolean),
    tope_respuestas: Math.max(0, Number(fila.tope_respuestas ?? 0)),
    modo_gancho: fila.modo_gancho === true,
    // 320 caracteres son dos o tres frases de WhatsApp: suficiente para responder y proponer,
    // corto para que no quepa una explicación entera.
    largo_gancho: Math.max(80, Number(fila.largo_gancho ?? 320)),
    motivo_reunion: String(fila.motivo_reunion || "").trim(),
    negocio_nombre: String(fila.negocio_nombre || "").trim(),
    negocio_servicios: String(fila.negocio_servicios || "").trim(),
    asesor_nombre: String(fila.asesor_nombre || "").trim(),
    cita_nombre: String(fila.cita_nombre || "").trim(),
    seguimiento_activo: fila.seguimiento_activo === true,
    seguimiento_horas: Math.min(20, Math.max(1, Number(fila.seguimiento_horas ?? 4))),
    seguimiento_max: Math.min(5, Math.max(0, Number(fila.seguimiento_max ?? 1))),
    // El panel puede cambiar de modelo sin desplegar: Haiku para conversar, Sonnet si hace
    // falta más criterio. Si la fila no trae nada, mandan estos.
    modelo_conversacion: fila.modelo_conversacion || "claude-haiku-5-5",
    modelo_validacion: fila.modelo_validacion || "claude-haiku-5-5",
    catalogo_limite: Math.min(10, Math.max(1, Number(fila.catalogo_limite ?? 5))),
    usar_botones: fila.usar_botones !== false,
    umbral_lista: Math.min(10, Math.max(2, Math.trunc(Number(fila.umbral_lista ?? 4)) || 4)),
    boton_ver_ambos: fila.boton_ver_ambos !== false,
    prompt_por_modulos: fila.prompt_por_modulos === true,
    pedir_nombre: fila.pedir_nombre === true,
    fotos_al_saber_talla: fila.fotos_al_saber_talla === true,
    pregunta_tras_fotos: typeof fila.pregunta_tras_fotos === "string" ? fila.pregunta_tras_fotos.trim().slice(0, 200) : "",
    descuento_combo_pen: Math.max(0, Number(fila.descuento_combo_pen) || 0),
    descuento_combo_min: Math.min(10, Math.max(2, Math.trunc(Number(fila.descuento_combo_min)) || 2)),
    pregunta_nombre: typeof fila.pregunta_nombre === "string" ? fila.pregunta_nombre.slice(0, 200) : null,
    formato_ia: fila.formato_ia === true,
    formato_criterio: typeof fila.formato_criterio === "string" ? fila.formato_criterio.slice(0, 600) : "",
    ubicacion: ubicacionDe(fila),
    documentos: documentosDe(fila.documentos_ia, cliente.tenantId),
    modulos_activos: Array.isArray(fila.modulos_activos)
      ? fila.modulos_activos.map(String)
      : ["catalogo", "cobro", "pedido", "humano"],
    ventana_historial: Math.min(12, Math.max(4, Math.trunc(Number(fila.ventana_historial ?? 6)) || 6)),
    accion_si_foto: fila.accion_si_foto === "botones" || fila.accion_si_foto === "preguntar" ? fila.accion_si_foto : "fotos",
    datos_cobro: limpiarCobro(fila.datos_cobro) as Record<string, string>,
  };
}

// La cuenta de Google que conectó el cliente, si conectó alguna. Devuelve `null` cuando no hay, y
// eso NO es un error: el agente agenda igual, la cita se guarda y se confirma, y lo único que no
// ocurre es el evento en Google. Un cliente sin Calendar es un cliente normal.
//
// El refresh token vive en `lr_agente_google`, cerrada a cualquier sesión de navegador. Aquí se lee
// con `service_role`, que es el único que puede.
export async function leerGoogle(cliente: Cliente): Promise<{ refreshToken: string } | null> {
  const { data, error } = await db()
    .from("lr_agente_google")
    .select("refresh_token, activo")
    .eq("tenant_id", cliente.tenantId)
    .maybeSingle();

  // Un fallo leyendo esto no puede tumbar la conversación: se anota y se sigue sin Calendar, que
  // es exactamente lo mismo que le pasa a quien no lo ha conectado.
  if (error) {
    await anotar("error", "calendar", "no se pudo leer la cuenta de Google del cliente", {
      error: error.message,
    }, null, cliente.tenantId);
    return null;
  }
  if (!data?.activo || !data?.refresh_token) return null;
  return { refreshToken: String(data.refresh_token) };
}

export async function leerEstandares(cliente: Cliente): Promise<Estandares> {
  const { data, error } = await db()
    .from("lr_suite_agenda_estandares")
    .select("*")
    .eq("tenant_id", cliente.tenantId)
    .maybeSingle();
  if (error) throw new Error(`No se pudieron leer los estándares: ${error.message}`);

  const fila = data ?? {};
  return {
    tono: fila.tono || "",
    idioma: fila.idioma || "es-PE",
    largo_max: Number(fila.largo_max ?? 700),
    siempre: lista(fila.siempre),
    nunca: lista(fila.nunca),
    limites: (fila.limites ?? {}) as Record<string, unknown>,
    derivar_si: lista(fila.derivar_si),
    requisitos_cita: lista(fila.requisitos_cita),
    respuesta_segura: fila.respuesta_segura || "Lo reviso con el equipo y te confirmo en un momento.",
    mensaje_traspaso: String(fila.mensaje_traspaso || "").trim(),
    saludo: String(fila.saludo || "").trim(),
    ejemplos: String(fila.ejemplos || "").trim(),
  };
}

export async function leerConocimiento(cliente: Cliente): Promise<Conocimiento[]> {
  const { data, error } = await db()
    .from("lr_suite_agenda_conocimiento")
    .select("tipo, titulo, contenido")
    .eq("tenant_id", cliente.tenantId)
    .eq("activo", true)
    .order("tipo", { ascending: true })
    .order("orden", { ascending: true });
  if (error) throw new Error(`No se pudo leer el conocimiento: ${error.message}`);
  return (data ?? []) as Conocimiento[];
}

// Los ejemplos de la Afinación de criterio, en el orden en que los puso el equipo.
//
// Se topa en 12: cada ejemplo son tres párrafos dentro del prompt de cada mensaje, y una lista
// que crece sin freno encarecería todas las conversaciones por una corrección de hace meses. Si
// hay más, los primeros doce son los que el equipo dejó arriba.
// Las reglas por módulo del negocio. Igual que los criterios, esto no tumba la conversación: si la
// tabla no existe todavía (SQL 320) o falla, el agente contesta como antes de tenerlas.
export async function leerReglasModulos(cliente: Cliente): Promise<ReglasPorModulo> {
  const { data, error } = await db()
    .from("lr_agente_modulos_reglas")
    .select("modulo, tipo, texto")
    .eq("tenant_id", cliente.tenantId)
    .order("orden", { ascending: true })
    .order("creado_at", { ascending: true })
    .limit(80);
  if (error) {
    await anotar("error", "datos", "no se pudieron leer las reglas por módulo", {
      error: error.message,
    }, null, cliente.tenantId);
    return {};
  }
  const salida: ReglasPorModulo = {};
  for (const f of (data ?? []) as { modulo: string; tipo: string; texto: string }[]) {
    const texto = String(f.texto ?? "").trim();
    if (!texto || (f.tipo !== "siempre" && f.tipo !== "nunca")) continue;
    (salida[f.modulo] ??= { siempre: [], nunca: [] })[f.tipo].push(texto);
  }
  return salida;
}

// Los temas propios del negocio. Igual que las reglas por módulo, esto no tumba la conversación: si la
// tabla no existe todavía (SQL 330) o falla, el agente contesta como antes de tenerlos.
export async function leerTemas(cliente: Cliente): Promise<Tema[]> {
  const pedir = (columnas: string) =>
    db().from("lr_agente_temas").select(columnas).eq("tenant_id", cliente.tenantId)
      .order("orden", { ascending: true }).order("creado_at", { ascending: true }).limit(5);
  let { data, error } = await pedir("id, nombre, palabras, siempre, nunca, audio_ruta");
  // Sin el SQL 370 no existe la columna de audio: los temas se leen igual, sin nota de voz.
  if (error) ({ data, error } = await pedir("id, nombre, palabras, siempre, nunca"));
  if (error) {
    await anotar("error", "datos", "no se pudieron leer los temas propios", {
      error: error.message,
    }, null, cliente.tenantId);
    return [];
  }
  const limpia = (v: unknown) => (Array.isArray(v) ? v : []).map((x) => String(x ?? "").trim()).filter(Boolean);
  return ((data ?? []) as unknown as Record<string, unknown>[]).map((f) => ({
    id: String(f.id),
    nombre: String(f.nombre ?? "").trim(),
    palabras: limpia(f.palabras),
    siempre: limpia(f.siempre),
    nunca: limpia(f.nunca),
    audio_ruta: typeof f.audio_ruta === "string" && f.audio_ruta ? f.audio_ruta : null,
  })).filter((t) => t.nombre && t.palabras.length && (t.siempre.length || t.nunca.length));
}

// Notas de voz de los momentos fijos (SQL 410): { catalogo: {ruta}, cobro: {ruta} }. Si la tabla no existe
// todavía o falla, no hay audios de momento y el agente contesta como siempre.
export type AudiosDeMomentos = Record<string, { ruta: string; nombre: string | null }>;
export async function leerAudiosDeMomentos(cliente: Cliente): Promise<AudiosDeMomentos> {
  const { data, error } = await db().from("lr_agente_momentos_audios")
    .select("momento, audio_ruta, audio_nombre").eq("tenant_id", cliente.tenantId);
  if (error) return {};
  const salida: AudiosDeMomentos = {};
  for (const f of (data ?? []) as unknown as Record<string, unknown>[]) {
    if (typeof f.momento === "string" && typeof f.audio_ruta === "string" && f.audio_ruta) {
      salida[f.momento] = { ruta: f.audio_ruta, nombre: typeof f.audio_nombre === "string" ? f.audio_nombre : null };
    }
  }
  return salida;
}

export async function leerCriterios(cliente: Cliente): Promise<Criterio[]> {
  const { data, error } = await db()
    .from("lr_suite_agenda_criterio")
    .select("pregunta, respuesta_pulida, criterio")
    .eq("tenant_id", cliente.tenantId)
    .eq("activo", true)
    .order("orden", { ascending: true })
    .limit(12);
  // A diferencia del conocimiento, esto no tumba la conversación: son ejemplos, no datos. Si la
  // tabla falla, el asistente contesta como antes de tenerlos.
  if (error) {
    await anotar("error", "datos", "no se pudieron leer los ejemplos de criterio", {
      error: error.message,
    }, null, cliente.tenantId);
    return [];
  }
  return (data ?? []) as Criterio[];
}

// Crea la conversación la primera vez que escribe un número.
export async function abrirConversacion(
  cliente: Cliente,
  waId: string,
  nombre: string | null,
): Promise<Conversacion> {
  const { data, error } = await db()
    .from("lr_suite_agenda_conversaciones")
    .upsert(
      {
        tenant_id: cliente.tenantId,
        wa_id: waId,
        ...(nombre ? { nombre } : {}),
        ultimo_mensaje_at: new Date().toISOString(),
      },
      // La clave es la de la tabla desde la migración del multicliente: la misma persona
      // escribiéndole a dos negocios son dos conversaciones, no una.
      { onConflict: "tenant_id,wa_id", ignoreDuplicates: false },
    )
    .select("*")
    .single();
  if (error) throw new Error(`No se pudo abrir la conversación: ${error.message}`);
  return data as Conversacion;
}

// De qué anuncio llegó este cliente. Nunca debe tumbar la atención: si falla, se anota y se sigue.
export async function registrarOrigenAnuncio(
  cliente: Cliente,
  waId: string,
  anuncio: { adId: string; clid: string | null; titular: string | null },
): Promise<void> {
  try {
    const { error } = await db().rpc("lr_agente_registrar_origen", {
      p_tenant: cliente.tenantId, p_wa: waId, p_ad: anuncio.adId, p_clid: anuncio.clid, p_titular: anuncio.titular,
    });
    if (error) console.error("[origen-anuncio]", error.message);
  } catch (e) {
    console.error("[origen-anuncio]", e);
  }
}

// El adjunto de un mensaje, cuando no es solo texto. ruta es la del bucket privado «wa-media»;
// null significa «llegó pero no se pudo guardar», y el hilo lo dirá en vez de ofrecer un enlace
// roto. Ver _shared/media.ts.
export type Adjunto = {
  clase: string;
  ruta: string | null;
  mime?: string;
  archivo?: string;
  bytes?: number;
};

const columnasMedia = (media?: Adjunto | null) =>
  media
    ? {
      media_clase: media.clase,
      media_ruta: media.ruta,
      media_mime: media.mime || null,
      media_archivo: media.archivo || null,
      media_bytes: media.bytes ?? null,
    }
    : {};

// Idempotencia: si el wa_message_id ya estaba, Meta está reintentando el mismo webhook.
export async function guardarMensajeCliente(
  cliente: Cliente,
  waId: string,
  texto: string,
  waMessageId: string,
  media?: Adjunto | null,
): Promise<boolean> {
  const { error } = await db().from("lr_suite_agenda_mensajes").insert({
    tenant_id: cliente.tenantId,
    wa_id: waId,
    rol: "cliente",
    texto,
    wa_message_id: waMessageId,
    ...columnasMedia(media),
  });
  if (!error) {
    // Cuándo habló el cliente por última vez. El seguimiento mide la ventana de 24 h de Meta desde
    // aquí, y no desde `ultimo_mensaje_at`, que también se mueve cuando contesta el asistente.
    await db()
      .from("lr_suite_agenda_conversaciones")
      .update({ ultimo_cliente_at: new Date().toISOString() })
      .eq("tenant_id", cliente.tenantId)
      .eq("wa_id", waId);
    return true;
  }
  if (error.code === "23505") return false; // unique_violation: ya lo habíamos contestado
  throw new Error(`No se pudo guardar el mensaje: ${error.message}`);
}

export async function guardarMensajePropio(
  cliente: Cliente,
  waId: string,
  texto: string,
  rol: "asistente" | "equipo",
  waMessageId: string | null = null,
  enviadoPor: string | null = null,
  media?: Adjunto | null,
) {
  await db().from("lr_suite_agenda_mensajes").insert({
    tenant_id: cliente.tenantId,
    wa_id: waId,
    rol,
    texto,
    wa_message_id: waMessageId,
    enviado_por: enviadoPor,
    ...columnasMedia(media),
  });
  await db()
    .from("lr_suite_agenda_conversaciones")
    .update({ ultimo_mensaje_at: new Date().toISOString() })
    .eq("tenant_id", cliente.tenantId)
    .eq("wa_id", waId);
}

export async function historial(cliente: Cliente, waId: string, limite = 20): Promise<Mensaje[]> {
  const { data, error } = await db()
    .from("lr_suite_agenda_mensajes")
    .select("rol, texto, wa_message_id")
    .eq("tenant_id", cliente.tenantId)
    .eq("wa_id", waId)
    .order("creado_at", { ascending: false })
    .limit(limite);
  if (error) throw new Error(`No se pudo leer el historial: ${error.message}`);
  return ((data ?? []) as Mensaje[]).reverse();
}

// El estado va en su propia escritura y no junto con las demás marcas: si la columna todavía no
// existe, lo único que se pierde es el estado, no la etiqueta de atención ni el semáforo.
export async function guardarEstadoIA(cliente: Cliente, waId: string, estado: Record<string, unknown>) {
  const { error } = await db()
    .from("lr_suite_agenda_conversaciones")
    .update({ estado_ia: estado })
    .eq("tenant_id", cliente.tenantId)
    .eq("wa_id", waId);
  if (error) {
    await anotar("error", "datos", "no se pudo guardar el estado de la conversación", {
      error: error.message,
    }, waId, cliente.tenantId);
  }
}

export async function marcarConversacion(
  cliente: Cliente,
  waId: string,
  cambios: Partial<Pick<Conversacion, "etapa" | "resumen" | "atencion" | "estado" | "nombre" | "semaforo">> & {
    semaforo_at?: string;
  },
) {
  await db()
    .from("lr_suite_agenda_conversaciones")
    .update(cambios)
    .eq("tenant_id", cliente.tenantId)
    .eq("wa_id", waId);
}

export async function anotarRevision(
  cliente: Cliente,
  waId: string,
  borrador: string,
  enviado: string,
  veredicto: "aprobado" | "corregido" | "frenado",
  observaciones: string[],
  intentos: number,
  modelo: string,
) {
  await db().from("lr_suite_agenda_revisiones").insert({
    tenant_id: cliente.tenantId,
    wa_id: waId,
    borrador,
    enviado,
    veredicto,
    observaciones,
    intentos,
    modelo,
  });
}

// ── Aquí terminaba el ACRM ─────────────────────────────────────────────────
// En LR Suite, a partir de esta línea venían cinco funciones que daban de alta el lead en el CRM de
// la agencia, le anotaban cada mensaje en su hilo y leían de qué anuncio venía: `claveAcrm`,
// `asegurarLeadAcrm`, `anotarEnAcrm`, `anotarDelEquipoEnAcrm` y `leerLead`.
//
// No se portan, y conviene decir por qué, porque «lo quitamos para simplificar» sería mentira. El
// ACRM es el embudo comercial de Lima Retail: etapas, atribución de anuncios, marcador del equipo.
// Es una herramienta de agencia, y el negocio que contrata el producto ni la necesita ni debería
// verla.
//
// Lo que sí vendemos —el «lead único» de cada plan— no se pierde con esto: ya existe, y es una fila
// de `lr_suite_agenda_conversaciones`, que desde el multicliente es una por (tenant_id, wa_id).
// Contarlos de ahí no cuesta una tabla más, y es exactamente lo que dice el plan que compró.
//
// El asistente también sobrevive sin `leerLead`: `ctx.lead` es opcional, y cuando no hay lead el
// bloque del anuncio sale vacío. En el producto nunca lo hay, así que no se pasa.
