// WhatsApp Cloud API: comprobar que el webhook viene de Meta y enviar mensajes.
import { db, secreto } from "./base.ts";
import type { Cliente } from "./cliente.ts";

const GRAPH = () => Deno.env.get("WHATSAPP_GRAPH_VERSION") || "v22.0";

// Meta firma cada POST con el App Secret. Sin esta comprobación cualquiera podría escribirle a
// nuestro webhook y hacer hablar al asistente en nombre de cualquier número.
export async function firmaValida(cuerpo: string, cabecera: string | null): Promise<boolean> {
  const esperado = (cabecera || "").trim();
  if (!esperado.startsWith("sha256=")) return false;

  const clave = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secreto("META_APP_SECRET")),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const firma = await crypto.subtle.sign("HMAC", clave, new TextEncoder().encode(cuerpo));
  const calculado = "sha256=" +
    Array.from(new Uint8Array(firma)).map((b) => b.toString(16).padStart(2, "0")).join("");

  // Comparación de tiempo constante: no se filtra por dónde dejan de coincidir.
  if (calculado.length !== esperado.length) return false;
  let diferencia = 0;
  for (let i = 0; i < calculado.length; i += 1) {
    diferencia |= calculado.charCodeAt(i) ^ esperado.charCodeAt(i);
  }
  return diferencia === 0;
}

// Cómo está el número en Meta: su nombre para mostrar y si fue aprobado, la calidad que le
// pone WhatsApp y cuántos mensajes al día le dejan iniciar. Nada de esto se ve desde la Suite y
// es justo lo que se mira cuando algo deja de enviarse: un nombre rechazado o la calidad en rojo
// explican un bloqueo que desde aquí parece un error nuestro.
//
// Es solo lectura. Si el token no alcanza o Meta responde mal, se devuelve el motivo en vez de
// reventar: el panel enseña el aviso y lo demás sigue funcionando.
export type EstadoCanal = {
  ok: boolean;
  motivo?: string;
  numero?: string | null;
  nombre?: string | null;
  nombre_estado?: string | null;
  calidad?: string | null;
  plataforma?: string | null;
  limite_diario?: string | null;
  verificacion?: string | null;
};

// ¿Existen de verdad este número y este token, y van juntos?
//
// Se pregunta antes de dar de alta a un cliente, y la razón es que un token mal copiado no da
// ningún error: se guarda, y el bot de ese cliente nace muerto. Nadie se enteraría hasta que un
// consumidor le escriba y no le contesten, que es el peor momento posible para descubrirlo.
//
// Meta contesta esta pregunta sola: si el token no sirve para ese número, el GET falla. Y si el
// número que devuelve no es el que se pidió, el token es de OTRO número —un copiar y pegar entre
// dos clientes—, que es el error que un humano comete y ningún formulario detecta.
//
// Nunca desde el navegador: el navegador no debe hablar con Meta con el token de nadie. Y el token
// no se escribe en el motivo que se devuelve, porque ese motivo va a la bitácora.
// Tapa el token en un texto que va a salir de aquí. Se usa con lo que devuelve Meta, que en
// algunos errores de parámetro repite el valor recibido. Tapa también el trozo final, porque un
// mensaje puede traerlo recortado.
function sinElToken(texto: string, token: string): string {
  let limpio = String(texto ?? "");
  const trozos = [token, token.slice(0, 20), token.slice(-20)].filter((t) => t && t.length >= 12);
  for (const trozo of trozos) limpio = limpio.split(trozo).join("«el token»");
  return limpio;
}

export async function comprobarNumeroEnMeta(
  phoneNumberId: string,
  token: string,
): Promise<{ ok: boolean; numero?: string; nombre?: string; motivo?: string }> {
  const id = String(phoneNumberId || "").trim();
  const clave = String(token || "").trim();
  if (!id || !clave) return { ok: false, motivo: "falta el número o el token" };

  try {
    const respuesta = await fetch(
      `https://graph.facebook.com/${GRAPH()}/${id}?fields=id,display_phone_number,verified_name`,
      { headers: { authorization: `Bearer ${clave}` } },
    );
    const cuerpo = await respuesta.json().catch(() => ({}));
    if (!respuesta.ok) {
      // El mensaje de Meta se devuelve porque es el que explica qué pasa —token vencido, sin
      // permisos, número que no existe—, pero pasado por el tapado de abajo: en algunos errores de
      // parámetro Meta repite el valor que recibió, y este motivo acaba en la bitácora, que sí se
      // puede leer. Sin esto, un error de Meta sería la única grieta por la que el token sale de la
      // tabla que nadie puede leer.
      return { ok: false, motivo: sinElToken(cuerpo?.error?.message || `HTTP ${respuesta.status}`, clave) };
    }
    if (String(cuerpo?.id || "") !== id) {
      return {
        ok: false,
        motivo: "ese token es de otro número: Meta responde por " + String(cuerpo?.id || "ninguno"),
      };
    }
    return {
      ok: true,
      numero: cuerpo.display_phone_number ?? undefined,
      nombre: cuerpo.verified_name ?? undefined,
    };
  } catch (error) {
    return { ok: false, motivo: String(error) };
  }
}

export async function estadoCanal(): Promise<EstadoCanal> {
  const campos = [
    "display_phone_number",
    "verified_name",
    "name_status",
    "quality_rating",
    "platform_type",
    "throughput",
    "code_verification_status",
  ].join(",");
  try {
    const respuesta = await fetch(
      `https://graph.facebook.com/${GRAPH()}/${secreto("WHATSAPP_PHONE_ID")}?fields=${campos}`,
      { headers: { authorization: `Bearer ${secreto("WHATSAPP_TOKEN")}` } },
    );
    const cuerpo = await respuesta.json().catch(() => ({}));
    if (!respuesta.ok) {
      return { ok: false, motivo: cuerpo?.error?.message || `HTTP ${respuesta.status}` };
    }
    return {
      ok: true,
      numero: cuerpo.display_phone_number ?? null,
      nombre: cuerpo.verified_name ?? null,
      nombre_estado: cuerpo.name_status ?? null,
      calidad: cuerpo.quality_rating ?? null,
      plataforma: cuerpo.platform_type ?? null,
      limite_diario: cuerpo.throughput?.level ?? null,
      verificacion: cuerpo.code_verification_status ?? null,
    };
  } catch (error) {
    return { ok: false, motivo: String(error) };
  }
}

export type Entrante = {
  waId: string;
  nombre: string | null;
  texto: string;
  waMessageId: string;
  // A qué número del negocio llegó. Es de donde sale de quién es la conversación (ver
  // _shared/cliente.ts), y hasta ahora se tiraba: con un solo número no hacía falta mirarlo.
  // Vacío cuando el aviso no lo trae, y entonces se atiende como Lima Retail, igual que siempre.
  phoneNumberId: string;
  // Si el cliente llegó tocando un anuncio de «Click to WhatsApp», Meta lo dice en el primer mensaje
  // (`referral`). Es lo único que permite saber qué anuncio trae ventas: se guarda y nada más.
  anuncio?: { adId: string; clid: string | null; titular: string | null };
  // Lo que vino que no es texto. La imagen y el sticker los lee el modelo; de los demás solo se
  // sabe que llegaron, y eso ya es más que el «(adjunto)» de antes.
  media?: {
    id: string;
    clase: "imagen" | "sticker" | "documento" | "audio" | "video" | "otro";
    mime: string;
    // El pie de foto, si lo escribió. En una imagen suele ser la mitad del mensaje.
    pie: string;
    // El nombre del archivo, en los documentos.
    archivo: string;
  };
};

// Cómo se nombra cada cosa cuando hay que escribirla en el hilo o contársela a alguien.
export const CLASE_TEXTO: Record<string, string> = {
  imagen: "una imagen",
  sticker: "un sticker",
  documento: "un documento",
  audio: "una nota de voz",
  video: "un video",
  otro: "un archivo",
};

// Los que el modelo puede mirar. El resto se reconoce y se dice, pero no se lee.
const MIME_QUE_VE = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);
export function elModeloLoPuedeVer(media: Entrante["media"]): boolean {
  if (!media) return false;
  if (media.clase !== "imagen" && media.clase !== "sticker") return false;
  return MIME_QUE_VE.has(media.mime.toLowerCase().split(";")[0].trim());
}

// Bajar el archivo de Meta. Son dos llamadas: la primera da una URL temporal y la segunda la
// descarga con el mismo token. Va en base64 porque es lo que recibe el modelo.
//
// Tope de 4 MB: una foto de celular ronda los 2, y lo que pase de ahí es casi seguro algo que no
// vale lo que cuesta mirar. Si falla, se devuelve null y la conversación sigue sin la imagen.
const MEDIA_MAX = 4 * 1024 * 1024;

export async function descargarMediaBytes(
  cliente: Cliente,
  id: string,
): Promise<{ bytes: Uint8Array; mime: string } | null> {
  try {
    const ficha = await fetch(`https://graph.facebook.com/${GRAPH()}/${id}`, {
      headers: { authorization: `Bearer ${cliente.token}` },
    });
    if (!ficha.ok) return null;
    const datos = await ficha.json().catch(() => ({}));
    const url = String(datos?.url || "");
    const mime = String(datos?.mime_type || "").split(";")[0].trim();
    if (!url) return null;
    if (Number(datos?.file_size || 0) > MEDIA_MAX) return null;

    // La URL de descarga también exige el token: sin él Meta devuelve 401.
    const archivo = await fetch(url, {
      headers: { authorization: `Bearer ${cliente.token}` },
    });
    if (!archivo.ok) return null;
    const bytes = new Uint8Array(await archivo.arrayBuffer());
    if (bytes.byteLength > MEDIA_MAX) return null;
    return { bytes, mime };
  } catch {
    return null;
  }
}

export function aBase64(bytes: Uint8Array): string {
  let binario = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    binario += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(binario);
}

export async function descargarMedia(
  cliente: Cliente,
  id: string,
): Promise<{ base64: string; mime: string } | null> {
  const bajada = await descargarMediaBytes(cliente, id);
  return bajada ? { base64: aBase64(bajada.bytes), mime: bajada.mime } : null;
}

// Del payload de Meta solo nos interesan los mensajes de texto. Los estados de entrega
// (sent/delivered/read) y los adjuntos se ignoran, pero se reconocen para no tratarlos como error.
export function mensajesEntrantes(payload: unknown): Entrante[] {
  const salida: Entrante[] = [];
  const entradas = (payload as { entry?: unknown[] })?.entry;
  if (!Array.isArray(entradas)) return salida;

  for (const entrada of entradas) {
    const cambios = (entrada as { changes?: unknown[] })?.changes;
    if (!Array.isArray(cambios)) continue;
    for (const cambio of cambios) {
      const valor = (cambio as { value?: Record<string, unknown> })?.value ?? {};
      const contactos = Array.isArray(valor.contacts) ? valor.contacts : [];
      const mensajes = Array.isArray(valor.messages) ? valor.messages : [];
      // El número del negocio al que escribieron. Meta lo manda en cada cambio, no en cada
      // mensaje, así que se lee aquí y se copia en todos los mensajes de este cambio.
      const phoneNumberId = String(
        (valor.metadata as Record<string, any>)?.phone_number_id || "",
      ).trim();
      for (const mensaje of mensajes) {
        const m = mensaje as Record<string, any>;
        const waId = String(m.from || "").trim();
        const waMessageId = String(m.id || "").trim();
        if (!waId || !waMessageId) continue;

        const texto = m.type === "text"
          ? String(m.text?.body || "").trim()
          : m.type === "button"
          ? String(m.button?.text || "").trim()
          : m.type === "interactive"
          ? String(
            m.interactive?.button_reply?.title || m.interactive?.list_reply?.title || "",
          ).trim()
          : "";

        const nombre = String(
          (contactos[0] as Record<string, any>)?.profile?.name || "",
        ).trim() || null;

        // Lo que no es texto. Antes se ignoraba entero y el cliente recibía «solo puedo leer
        // mensajes de texto» incluso cuando había mandado una captura de su cuenta de anuncios,
        // que es justo lo que hay que mirar.
        const clases: Record<string, NonNullable<Entrante["media"]>["clase"]> = {
          image: "imagen",
          sticker: "sticker",
          document: "documento",
          audio: "audio",
          video: "video",
        };
        const clase = clases[String(m.type)] ?? null;
        const adjunto = clase ? (m[String(m.type)] as Record<string, any>) ?? {} : null;
        const media = clase && adjunto?.id
          ? {
            id: String(adjunto.id),
            clase,
            mime: String(adjunto.mime_type || ""),
            pie: String(adjunto.caption || "").trim(),
            archivo: String(adjunto.filename || "").trim(),
          }
          : undefined;

        // `source_type` es «ad» cuando viene de un anuncio (y «post» si viene de una publicación).
        const ref = m.referral as Record<string, any> | undefined;
        const anuncio = ref && String(ref.source_type) === "ad" && ref.source_id
          ? {
            adId: String(ref.source_id).slice(0, 40),
            clid: ref.ctwa_clid ? String(ref.ctwa_clid).slice(0, 300) : null,
            titular: ref.headline ? String(ref.headline).slice(0, 200) : null,
          }
          : undefined;

        salida.push({ waId, nombre, texto, waMessageId, phoneNumberId, media, anuncio });
      }
    }
  }
  return salida;
}

// ── Plantillas ─────────────────────────────────────────────────────────────
// Pasadas 24 horas desde el último mensaje del cliente, WhatsApp no deja enviar texto libre: solo
// una plantilla aprobada. Hasta ahora la Suite no sabía enviarlas, así que una conversación que
// se enfriaba quedaba muerta —el equipo escribía, Meta lo rechazaba y el aviso no explicaba por
// qué—. Esto es lo que faltaba para reabrirlas.
//
// La lista no se escribe a mano en el código: se le pregunta a Meta. Una plantilla aprobada hoy
// puede estar pausada mañana por calidad, y una lista fija enseñaría como disponible algo que el
// envío va a rechazar.

// Las plantillas viven en la cuenta de WhatsApp (la WABA), no en el número, y el identificador de
// la cuenta no se puede deducir del número con una llamada fiable. Se saca de tres sitios, en
// este orden: el secreto, si alguien lo puso; lo que se aprendió de un webhook —cada aviso de
// Meta trae la WABA en entry[].id— y quedó guardado; o preguntándole al número, que en algunas
// versiones del Graph lo devuelve. Lo que se averigua se guarda para no volver a averiguarlo.
export function wabaDeWebhook(payload: unknown): string {
  const entradas = (payload as { entry?: { id?: unknown }[] })?.entry;
  if (!Array.isArray(entradas)) return "";
  return String(entradas[0]?.id || "").trim();
}

// ⚠️ De aquí en adelante, hasta el final de las plantillas, hay código que NO está portado al
// producto: `wabaId`, `plantillas`, `plantillasTodas`, `crearPlantilla`, `estadoCanal` y
// `comprobarNumeroEnMeta` siguen leyendo los secretos de entorno `WHATSAPP_*`, que son del proyecto
// entero y aquí no identifican a nadie.
//
// No se borra porque es lo que hará falta cuando el panel del cliente enseñe sus plantillas y el
// estado de su número, y entonces habrá que pasarle el `Cliente` a cada una, igual que se hizo con
// el camino del mensaje. No se usa desde el webhook: si alguna se llamara hoy, reventaría con
// «Falta el secreto WHATSAPP_PHONE_ID», que es un fallo ruidoso y por tanto el correcto.
async function wabaId(): Promise<string> {
  const delSecreto = (Deno.env.get("WHATSAPP_WABA_ID") || "").trim();
  if (delSecreto) return delSecreto;

  const { data } = await db()
    .from("lr_suite_agenda_config")
    .select("waba_id")
    .eq("app_id", "lr-suite-agenda")
    .maybeSingle();
  const guardado = String(data?.waba_id || "").trim();
  if (guardado) return guardado;

  try {
    const respuesta = await fetch(
      `https://graph.facebook.com/${GRAPH()}/${secreto("WHATSAPP_PHONE_ID")}?fields=whatsapp_business_account`,
      { headers: { authorization: `Bearer ${secreto("WHATSAPP_TOKEN")}` } },
    );
    const cuerpo = await respuesta.json().catch(() => ({}));
    // Aquí LR Suite aprovechaba para guardarlo. En el producto no se puede: `guardarWaba` escribe
    // ahora en la fila del número, y esta función —que es de la parte sin portar— no sabe de qué
    // cliente está hablando. Se devuelve sin guardar; quien lo guarda es el webhook, que sí lo sabe.
    return String(cuerpo?.whatsapp_business_account?.id || "").trim();
  } catch {
    return "";
  }
}

// La lista sin filtrar, con el estado de cada una tal como lo ve Meta. `plantillas()` solo
// devuelve las aprobadas, que es lo correcto para ofrecer un envío; pero cuando la lista sale
// vacía hay que poder distinguir «no hay ninguna» de «las hay y están en revisión o pausadas»,
// que llevan a sitios opuestos: esperar o volver a crearlas.
export async function plantillasTodas(): Promise<
  { ok: boolean; motivo?: string; lista: { nombre: string; idioma: string; estado: string; categoria: string }[] }
> {
  const waba = await wabaId();
  if (!waba) return { ok: false, lista: [], motivo: "No se sabe a qué cuenta de WhatsApp pertenece el número." };
  try {
    const respuesta = await fetch(
      `https://graph.facebook.com/${GRAPH()}/${waba}/message_templates?fields=name,language,status,category&limit=200`,
      { headers: { authorization: `Bearer ${secreto("WHATSAPP_TOKEN")}` } },
    );
    const cuerpo = await respuesta.json().catch(() => ({}));
    if (!respuesta.ok) return { ok: false, lista: [], motivo: cuerpo?.error?.message || `HTTP ${respuesta.status}` };
    return {
      ok: true,
      lista: (Array.isArray(cuerpo.data) ? cuerpo.data : []).map((p: Record<string, unknown>) => ({
        nombre: String(p.name || ""),
        idioma: String(p.language || ""),
        estado: String(p.status || ""),
        categoria: String(p.category || ""),
      })),
    };
  } catch (error) {
    return { ok: false, lista: [], motivo: String(error) };
  }
}

// Crear una plantilla en la cuenta del número, sin pasar por el Administrador de Meta.
//
// Hace falta porque las plantillas son de la cuenta, y la del agente no es la misma donde se
// cargaron las de reactivación: ahí no hay ninguna aprobada y sin plantilla no sale ninguna tanda.
// Crearlas a mano en el Administrador es catorce formularios y, cuando una cuenta tiene los
// mensajes de marketing en solicitud pendiente, la pantalla ni siquiera deja elegir esa categoría.
// La API sí.
//
// El campo que casi nadie documenta es `example`: Meta rechaza una plantilla con variables si no
// se le enseña con qué se van a rellenar. Va una muestra por cada {{n}}, en orden.
export async function crearPlantilla(p: {
  nombre: string;
  idioma: string;
  categoria: string;
  cuerpo: string;
  pie?: string;
  botones?: string[];
  ejemplo?: string[];
}): Promise<{ ok: boolean; id?: string; estado?: string; motivo?: string }> {
  const waba = await wabaId();
  if (!waba) return { ok: false, motivo: "No se sabe a qué cuenta de WhatsApp pertenece el número." };

  const variables = cuentaVariables(p.cuerpo);
  if (variables > 0 && (p.ejemplo || []).filter((v) => String(v || "").trim()).length < variables) {
    return { ok: false, motivo: `Esa plantilla tiene ${variables} variable(s) y Meta exige una muestra de cada una.` };
  }

  const componentes: Record<string, unknown>[] = [{
    type: "BODY",
    text: p.cuerpo,
    ...(variables > 0 ? { example: { body_text: [(p.ejemplo || []).slice(0, variables)] } } : {}),
  }];
  if (p.pie) componentes.push({ type: "FOOTER", text: p.pie });
  const botones = (p.botones || []).map((t) => String(t || "").trim()).filter(Boolean).slice(0, 3);
  if (botones.length) {
    componentes.push({ type: "BUTTONS", buttons: botones.map((text) => ({ type: "QUICK_REPLY", text })) });
  }

  const respuesta = await fetch(
    `https://graph.facebook.com/${GRAPH()}/${waba}/message_templates`,
    {
      method: "POST",
      headers: {
        // Crear una plantilla es una acción del equipo de Lima Retail sobre su propia cuenta de
        // WhatsApp, así que sigue con el token de entorno. Lo que pasó a ser por cliente es el
        // envío (enviarTexto, enviarMedia, enviarPlantilla) y la bajada de adjuntos, que son el
        // camino del mensaje. Las plantillas de cada cliente vienen con su panel.
        authorization: `Bearer ${secreto("WHATSAPP_TOKEN")}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        name: p.nombre,
        language: p.idioma || "es",
        category: (p.categoria || "MARKETING").toUpperCase(),
        components: componentes,
      }),
    },
  );
  const cuerpo = await respuesta.json().catch(() => ({}));
  if (!respuesta.ok) {
    return { ok: false, motivo: cuerpo?.error?.error_user_msg || cuerpo?.error?.message || `HTTP ${respuesta.status}` };
  }
  return { ok: true, id: String(cuerpo?.id || ""), estado: String(cuerpo?.status || "") };
}

// La cuenta de WhatsApp a la que pertenece el número, aprendida del propio aviso de Meta.
//
// En LR Suite esto escribía en `lr_suite_agenda_config` filtrando por `app_id = 'lr-suite-agenda'`,
// que es la fila de Lima Retail. Con un solo negocio es correcto; aquí habría estampado el
// identificador de WhatsApp del primer cliente que escribiera sobre la fila plantilla, y de ahí lo
// habría leído el panel de todos los demás.
//
// La WABA es del número, así que va donde está el número: `lr_agente_numeros`, que ya tiene la
// columna. Solo se escribe si estaba vacía, igual que antes: es un dato que se aprende una vez, no
// algo que haya que refrescar en cada mensaje.
export async function guardarWaba(cliente: Cliente, id: string): Promise<void> {
  const limpio = String(id || "").trim();
  if (!limpio) return;
  await db()
    .from("lr_agente_numeros")
    .update({ waba_id: limpio })
    .eq("phone_number_id", cliente.phoneNumberId)
    .is("waba_id", null);
}

export type Plantilla = {
  nombre: string;
  idioma: string;
  categoria: string;
  estado: string;
  encabezado: string;
  cuerpo: string;
  pie: string;
  // Cuántas {{n}} hay que rellenar en el cuerpo. El panel pide una caja por cada una.
  variables: number;
};

function cuentaVariables(texto: string): number {
  const marcas = texto.match(/\{\{\s*(\d+)\s*\}\}/g) || [];
  const numeros = marcas.map((m) => Number(m.replace(/\D/g, "")));
  return numeros.length ? Math.max(...numeros) : 0;
}

export async function plantillas(): Promise<{ ok: boolean; motivo?: string; lista: Plantilla[] }> {
  const waba = await wabaId();
  if (!waba) {
    return {
      ok: false,
      lista: [],
      motivo:
        "No se sabe a qué cuenta de WhatsApp pertenece el número. Se aprende sola con el primer " +
        "mensaje que entre, o se puede poner el secreto WHATSAPP_WABA_ID.",
    };
  }
  try {
    const respuesta = await fetch(
      `https://graph.facebook.com/${GRAPH()}/${waba}/message_templates` +
        `?fields=name,language,status,category,components&limit=200`,
      { headers: { authorization: `Bearer ${secreto("WHATSAPP_TOKEN")}` } },
    );
    const cuerpo = await respuesta.json().catch(() => ({}));
    if (!respuesta.ok) {
      return { ok: false, lista: [], motivo: cuerpo?.error?.message || `HTTP ${respuesta.status}` };
    }
    const lista: Plantilla[] = (Array.isArray(cuerpo.data) ? cuerpo.data : [])
      // Solo las aprobadas: ofrecer una pausada o en revisión es ofrecer un envío que falla.
      .filter((p: Record<string, any>) => String(p.status || "").toUpperCase() === "APPROVED")
      .map((p: Record<string, any>) => {
        const partes = Array.isArray(p.components) ? p.components : [];
        const de = (tipo: string) =>
          String(
            partes.find((c: Record<string, any>) => String(c.type || "").toUpperCase() === tipo)?.text || "",
          );
        const texto = de("BODY");
        return {
          nombre: String(p.name || ""),
          idioma: String(p.language || ""),
          categoria: String(p.category || ""),
          estado: String(p.status || ""),
          encabezado: de("HEADER"),
          cuerpo: texto,
          pie: de("FOOTER"),
          variables: cuentaVariables(texto),
        };
      })
      .sort((a: Plantilla, b: Plantilla) => a.nombre.localeCompare(b.nombre));
    return { ok: true, lista };
  } catch (error) {
    return { ok: false, lista: [], motivo: String(error) };
  }
}

// El texto que de verdad va a recibir el cliente, con las variables ya puestas. Se guarda esto en
// el hilo y no «(plantilla lr_lead_nuevo_a)»: quien abra la conversación mañana tiene que leer lo
// que se envió, no el nombre técnico de lo que se envió.
export function plantillaRellenada(plantilla: Plantilla, variables: string[]): string {
  const partes = [plantilla.encabezado, plantilla.cuerpo, plantilla.pie].filter(Boolean);
  return partes
    .join("\n\n")
    .replace(/\{\{\s*(\d+)\s*\}\}/g, (marca, n) => variables[Number(n) - 1] ?? marca);
}

export async function enviarPlantilla(
  cliente: Cliente,
  waId: string,
  nombre: string,
  idioma: string,
  variables: string[],
): Promise<string | null> {
  const componentes = variables.length
    ? [{
      type: "body",
      parameters: variables.map((v) => ({ type: "text", text: String(v).slice(0, 1000) })),
    }]
    : [];
  const respuesta = await fetch(
    `https://graph.facebook.com/${GRAPH()}/${cliente.phoneNumberId}/messages`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${cliente.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: waId,
        type: "template",
        template: {
          name: nombre,
          language: { code: idioma || "es" },
          ...(componentes.length ? { components: componentes } : {}),
        },
      }),
    },
  );

  const cuerpo = await respuesta.json().catch(() => ({}));
  if (!respuesta.ok) {
    const detalle = cuerpo?.error?.message || `HTTP ${respuesta.status}`;
    throw new Error(`WhatsApp rechazó la plantilla: ${detalle}`);
  }
  return cuerpo?.messages?.[0]?.id ?? null;
}

// Mensaje con botones de respuesta rápida (máximo 3, título de hasta 20 caracteres). Solo se puede
// mandar dentro de las 24 horas de la última respuesta del cliente, que es siempre el caso aquí:
// se manda en respuesta a un mensaje suyo. Lo que el cliente pulsa llega como un mensaje de texto
// con el título del botón (ver mensajesEntrantes), así que no hace falta otro camino de entrada.
export async function enviarBotones(
  cliente: Cliente,
  waId: string,
  cuerpo: string,
  botones: { id: string; title: string }[],
): Promise<string | null> {
  const lista = botones.slice(0, 3).map((b) => ({
    type: "reply",
    reply: { id: b.id.slice(0, 256), title: b.title.slice(0, 20) },
  }));
  const respuesta = await fetch(
    `https://graph.facebook.com/${GRAPH()}/${cliente.phoneNumberId}/messages`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${cliente.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: waId,
        type: "interactive",
        interactive: { type: "button", body: { text: cuerpo.slice(0, 1024) }, action: { buttons: lista } },
      }),
    },
  );
  const salida = await respuesta.json().catch(() => ({}));
  if (!respuesta.ok) {
    throw new Error(`WhatsApp rechazó los botones: ${salida?.error?.message || `HTTP ${respuesta.status}`}`);
  }
  return salida?.messages?.[0]?.id ?? null;
}

export async function enviarTexto(cliente: Cliente, waId: string, texto: string): Promise<string | null> {
  const respuesta = await fetch(
    `https://graph.facebook.com/${GRAPH()}/${cliente.phoneNumberId}/messages`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${cliente.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: waId,
        type: "text",
        text: { preview_url: false, body: texto.slice(0, 4000) },
      }),
    },
  );

  const cuerpo = await respuesta.json().catch(() => ({}));
  if (!respuesta.ok) {
    const detalle = cuerpo?.error?.message || `HTTP ${respuesta.status}`;
    throw new Error(`WhatsApp rechazó el mensaje: ${detalle}`);
  }
  return cuerpo?.messages?.[0]?.id ?? null;
}

// ── Mandar un archivo ──────────────────────────────────────────────────────
// Son dos pasos y en este orden: primero el archivo se sube a Meta, que devuelve un id, y después
// se manda un mensaje que apunta a ese id. No se puede enviar una URL nuestra: la del bucket es
// firmada y privada, y Meta tendría que poder abrirla.
//
// El id vale 30 días del lado de Meta, pero no se guarda: la copia buena es la del bucket.
export async function subirMediaAMeta(
  cliente: Cliente,
  bytes: Uint8Array,
  mime: string,
  nombre: string,
): Promise<string> {
  const formulario = new FormData();
  formulario.append("messaging_product", "whatsapp");
  formulario.append("type", mime);
  formulario.append(
    "file",
    // `bytes` es un Uint8Array y un Blob lo acepta; lo que no encaja es el tipo del búfer que
    // lleva dentro (ArrayBufferLike, que podría ser compartido). En Deno nunca lo es.
    new Blob([bytes as unknown as BlobPart], { type: mime || "application/octet-stream" }),
    nombre || "archivo",
  );

  const respuesta = await fetch(
    `https://graph.facebook.com/${GRAPH()}/${cliente.phoneNumberId}/media`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${cliente.token}` },
      body: formulario,
    },
  );
  const cuerpo = await respuesta.json().catch(() => ({}));
  if (!respuesta.ok || !cuerpo?.id) {
    const detalle = cuerpo?.error?.message || `HTTP ${respuesta.status}`;
    throw new Error(`WhatsApp no aceptó el archivo: ${detalle}`);
  }
  return String(cuerpo.id);
}

// El nombre del campo que lleva el adjunto es el propio tipo del mensaje, y cada tipo admite cosas
// distintas: pie de foto en imagen y video, nombre de archivo en documento, y el sticker no admite
// ninguna de las dos.
const TIPO_WA: Record<string, string> = {
  imagen: "image",
  sticker: "sticker",
  audio: "audio",
  video: "video",
  documento: "document",
  otro: "document",
};

export async function enviarMedia(
  cliente: Cliente,
  waId: string,
  clase: string,
  mediaId: string,
  pie = "",
  archivo = "",
): Promise<string | null> {
  const tipo = TIPO_WA[clase] || "document";
  const adjunto: Record<string, unknown> = { id: mediaId };
  if (pie && (tipo === "image" || tipo === "video" || tipo === "document")) {
    adjunto.caption = pie.slice(0, 1000);
  }
  if (tipo === "document" && archivo) adjunto.filename = archivo.slice(0, 240);

  const respuesta = await fetch(
    `https://graph.facebook.com/${GRAPH()}/${cliente.phoneNumberId}/messages`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${cliente.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: waId,
        type: tipo,
        [tipo]: adjunto,
      }),
    },
  );
  const cuerpo = await respuesta.json().catch(() => ({}));
  if (!respuesta.ok) {
    const detalle = cuerpo?.error?.message || `HTTP ${respuesta.status}`;
    throw new Error(`WhatsApp rechazó el archivo: ${detalle}`);
  }
  return cuerpo?.messages?.[0]?.id ?? null;
}
