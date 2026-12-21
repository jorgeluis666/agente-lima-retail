// Del mensaje interno del agente al payload de WhatsApp Cloud API, respetando los límites de Meta.
// El modelo nunca escribe el payload: el código lo arma desde {mensaje, tipo_sugerido, opciones, url_cta}.
// Función pura, sin dependencias: la usan Deno y Node.
//
// Límites de Meta: botones de respuesta, máximo 3 y título de 20 caracteres; lista, máximo 10 filas,
// título de 24, descripción de 72 y botón de 20; CTA con URL, texto de botón de 20; cuerpo de 1024.

export const LIMITES = {
  cuerpo: 1024, texto: 4000, tituloBoton: 20, botones: 3,
  tituloFila: 24, descripcionFila: 72, filas: 10, botonLista: 20, idBoton: 256, idFila: 200,
};

const corto = (t, n) => String(t ?? "").replace(/\s+/g, " ").trim().slice(0, n).trim();

function recortarTitulo(titulo, n) {
  const t = String(titulo ?? "").replace(/\s+/g, " ").trim();
  if (t.length <= n) return t;
  const c = t.slice(0, n);
  const corte = c.lastIndexOf(" ");
  return (corte > 6 ? c.slice(0, corte) : c).trim();
}

/** Opciones limpias: sin vacías, con ids únicos y títulos únicos dentro de `maxTitulo` caracteres. */
function limpiar(opciones, maxTitulo, maxId) {
  const ids = new Set(), titulos = new Set(), salida = [];
  for (const o of Array.isArray(opciones) ? opciones : []) {
    const id = String(o?.id ?? "").trim().slice(0, maxId);
    let titulo = recortarTitulo(o?.titulo, maxTitulo);
    if (!id || !titulo || ids.has(id)) continue;
    let n = 2;
    while (titulos.has(titulo.toLowerCase())) {
      const sufijo = ` ${n++}`;
      titulo = recortarTitulo(o.titulo, maxTitulo - sufijo.length) + sufijo;
    }
    ids.add(id); titulos.add(titulo.toLowerCase());
    salida.push({ id, titulo, descripcion: corto(o?.descripcion, LIMITES.descripcionFila) });
  }
  return salida;
}

const urlValida = (u) => {
  try { const x = new URL(String(u)); return x.protocol === "https:" && String(u).length <= 2000; } catch { return false; }
};

/**
 * @param {string} to       número del cliente
 * @param {{mensaje:string, tipo_sugerido?:string, opciones?:{id:string,titulo:string,descripcion?:string}[], url_cta?:{texto?:string,url:string}}} resp
 * @param {{botones_automaticos?:boolean, umbral_lista?:number, boton_ver_ambos?:boolean}} config
 * @returns {{payload: object, tipo: "texto"|"botones"|"lista"|"cta", opciones: object[]}}
 */
export function buildWhatsAppPayload(to, resp, config = {}) {
  const base = { messaging_product: "whatsapp", recipient_type: "individual", to };
  const mensaje = String(resp?.mensaje ?? "").trim();
  const sugerido = ["auto", "texto", "botones", "lista", "cta"].includes(resp?.tipo_sugerido) ? resp.tipo_sugerido : "auto";
  const automaticos = config.botones_automaticos !== false;
  const umbral = Math.max(1, Math.trunc(Number(config.umbral_lista ?? 4)) || 4);
  const cta = resp?.url_cta && urlValida(resp.url_cta.url) ? resp.url_cta : null;

  const comoTexto = () => ({
    payload: {
      ...base, type: "text",
      text: { preview_url: false, body: (mensaje + (cta ? `${mensaje ? "\n\n" : ""}${cta.url}` : "")).slice(0, LIMITES.texto) },
    },
    tipo: "texto", opciones: [],
  });

  if (!automaticos || sugerido === "texto") return comoTexto();
  // Un cuerpo que no cabe en un mensaje interactivo sale como texto: recortarlo cambiaría lo que se dice.
  if (mensaje.length > LIMITES.cuerpo) return comoTexto();

  if (cta && sugerido !== "botones" && sugerido !== "lista") {
    return {
      payload: {
        ...base, type: "interactive",
        interactive: {
          type: "cta_url",
          body: { text: mensaje || "Aquí está tu link:" },
          action: { name: "cta_url", parameters: { display_text: corto(cta.texto || "Abrir link", LIMITES.tituloBoton), url: cta.url } },
        },
      },
      tipo: "cta", opciones: [],
    };
  }

  // Ver ambos: con exactamente dos opciones de foto y el ajuste encendido.
  let ops = limpiar(resp?.opciones, LIMITES.tituloFila, LIMITES.idFila);
  if (!ops.length) return comoTexto();
  if (ops.length === 2 && config.boton_ver_ambos !== false && ops.every((o) => o.id.startsWith("foto_")) &&
      !ops.some((o) => o.id === "foto_ambos")) {
    ops = [...ops, { id: "foto_ambos", titulo: "Ver ambos", descripcion: "" }];
  }

  const quiereLista = sugerido === "lista" || ops.length >= umbral || ops.length > LIMITES.botones;
  if (!quiereLista || (sugerido === "botones" && ops.length <= LIMITES.botones)) {
    const botones = limpiar(ops, LIMITES.tituloBoton, LIMITES.idBoton).slice(0, LIMITES.botones);
    return {
      payload: {
        ...base, type: "interactive",
        interactive: {
          type: "button",
          body: { text: mensaje || "Elige una opción:" },
          action: { buttons: botones.map((b) => ({ type: "reply", reply: { id: b.id, title: b.titulo } })) },
        },
      },
      tipo: "botones", opciones: botones,
    };
  }

  const filas = limpiar(ops.filter((o) => o.id !== "foto_ambos" || ops.length <= LIMITES.filas), LIMITES.tituloFila, LIMITES.idFila).slice(0, LIMITES.filas);
  return {
    payload: {
      ...base, type: "interactive",
      interactive: {
        type: "list",
        body: { text: mensaje || "Elige una opción:" },
        action: {
          button: "Ver opciones",
          sections: [{
            title: "Opciones",
            rows: filas.map((f) => ({ id: f.id, title: f.titulo, ...(f.descripcion ? { description: f.descripcion } : {}) })),
          }],
        },
      },
    },
    tipo: "lista", opciones: filas,
  };
}

/**
 * Carrusel de WhatsApp (mensaje interactivo «carousel»): de 2 a 10 tarjetas con foto, nombre y precio, y un botón
 * de respuesta rápida por tarjeta. Las fotos van como enlace (la API del carrusel las pide así).
 * Devuelve null si no se puede armar: el que llama usa entonces la lista de siempre.
 * @param {string} to
 * @param {string} cuerpo texto principal (hasta 1024 caracteres)
 * @param {{id:string, nombre:string, precio?:string, url:string}[]} tarjetas
 */
export function armarCarrusel(to, cuerpo, tarjetas) {
  const texto = String(cuerpo ?? "").trim();
  if (!texto || texto.length > LIMITES.cuerpo) return null;
  const buenas = (Array.isArray(tarjetas) ? tarjetas : []).filter((t) => t && t.id && t.nombre && urlValida(t.url)).slice(0, 10);
  if (buenas.length < 2) return null;
  return {
    messaging_product: "whatsapp", recipient_type: "individual", to, type: "interactive",
    interactive: {
      type: "carousel",
      body: { text: texto },
      action: {
        cards: buenas.map((t, i) => ({
          card_index: i,
          type: "cta_url",
          header: { type: "image", image: { link: t.url } },
          body: { text: (corto(t.nombre, 100) + (t.precio ? "\n" + corto(t.precio, 30) : "")).slice(0, 160) },
          action: { buttons: [{ type: "quick_reply", quick_reply: { id: ("elijo_" + t.id).slice(0, 256), title: "Me interesa" } }] },
        })),
      },
    },
  };
}
