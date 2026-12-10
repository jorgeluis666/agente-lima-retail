// La app del Agente. Estática: sin framework y sin compilación, igual que la Suite.
//
// Habla directo con Supabase y lo que decide qué ve cada quien son las políticas RLS, no este
// archivo. Esa es la idea de la que cuelga todo: la clave anónima es pública por diseño —está en
// lr-config.js, que cualquiera puede leer—, así que nada de lo que se escriba aquí protege un dato.
// Si una consulta de este archivo devolviera filas de otro cliente, el fallo estaría en la base.

"use strict";

(() => {
  const $ = (id) => document.getElementById(id);

  const pantallas = {
    arranque: $("arranque"),
    puerta: $("puerta"),
    sinNumero: $("sinNumero"),
    app: $("app"),
  };

  // Una sola pantalla visible. Centralizado aquí para que no haya dos sitios que escondan cosas y
  // acaben dejando dos visibles a la vez.
  function mostrar(cual) {
    for (const [nombre, nodo] of Object.entries(pantallas)) nodo.hidden = nombre !== cual;
  }

  function fallaArranque(texto) {
    mostrar("arranque");
    const nodo = $("arranqueError");
    nodo.textContent = texto;
    nodo.hidden = false;
    nodo.classList.add("aviso", "malo");
  }

  // ── La configuración ────────────────────────────────────────────────────
  const cfg = window.LR_AGENTE_CONFIG;
  if (!cfg || !cfg.url || !cfg.anonKey || cfg.anonKey.startsWith("PEGA")) {
    // Decirlo así y no dejar la puerta puesta: una pantalla de login que no responde manda a
    // cualquiera a buscar el fallo en la contraseña, que es donde no está.
    fallaArranque(
      "Falta la clave anónima en lr-config.js. Sin ella no hay a qué conectarse: " +
      "pégala y recarga.");
    return;
  }
  if (!window.supabase?.createClient) {
    fallaArranque("No cargó la librería de Supabase. Revisa la conexión y la CSP del index.html.");
    return;
  }

  const db = window.supabase.createClient(cfg.url, cfg.anonKey);

  // ── Estado ──────────────────────────────────────────────────────────────
  let sesion = null;
  let cuenta = null;         // { tenant_id, rol, nombre }
  let conversaciones = [];
  let elegida = null;        // wa_id
  let filtro = "todas";

  // ── Texto, sin HTML ─────────────────────────────────────────────────────
  // Todo lo que se pinta de una conversación lo escribió un desconocido por WhatsApp. Se pone
  // siempre con textContent y nunca con innerHTML: un lead puede mandar `<img onerror=…>` y aquí
  // no debe pasar nada por eso.
  function nodo(tag, clase, texto) {
    const n = document.createElement(tag);
    if (clase) n.className = clase;
    if (texto !== undefined && texto !== null) n.textContent = String(texto);
    return n;
  }

  function cuando(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    const ahora = new Date();
    const mismoDia = d.toDateString() === ahora.toDateString();
    return mismoDia
      ? d.toLocaleTimeString("es-PE", {hour: "2-digit", minute: "2-digit"})
      : d.toLocaleDateString("es-PE", {day: "2-digit", month: "short"});
  }

  // El hueco del aviso se queda siempre ocupado —`min-height` en la CSS— en vez de aparecer y
  // desaparecer. Si se colapsara, el botón saltaría hacia arriba justo cuando alguien va a volver a
  // pulsarlo tras un error, que es el peor momento para mover un botón de sitio.
  function avisar(texto, tono) {
    const n = $("avisoAuth");
    n.textContent = texto;
    n.className = "gate-aviso" + (tono === "bueno" ? " bueno" : "");
  }

  // ── La puerta: entrar y crear cuenta ────────────────────────────────────
  let modo = "entrar";

  // El mismo formulario sirve para entrar y para registrarse, y lo único que cambia es el texto del
  // botón y del enlace de abajo. Así la portada se queda igual que la de LR Suite: unas pestañas
  // encima del título romperían el formato, y este producto necesita las dos cosas donde la Suite
  // solo necesita una.
  function ponerModo(nuevo) {
    modo = nuevo;
    const entrar = modo === "entrar";
    $("botonAuth").textContent = entrar ? "Ingresar" : "Crear cuenta";
    $("enlaceModo").textContent = entrar ? "Crear una cuenta" : "Ya tengo cuenta";
    $("clave").autocomplete = entrar ? "current-password" : "new-password";
    $("ayudaClave").hidden = entrar;
    $("olvide").hidden = !entrar;
    avisar("");
  }

  $("enlaceModo").addEventListener("click", (ev) => {
    ev.preventDefault();
    ponerModo(modo === "entrar" ? "crear" : "entrar");
  });

  $("formAuth").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const correo = $("correo").value.trim();
    const clave = $("clave").value;

    if (!correo || !clave) return avisar("Falta el correo o la contraseña.");
    if (modo === "crear" && clave.length < 8) {
      return avisar("La contraseña necesita ocho caracteres o más.");
    }

    $("botonAuth").disabled = true;
    avisar("");
    try {
      if (modo === "entrar") {
        const {error} = await db.auth.signInWithPassword({email: correo, password: clave});
        if (error) throw error;
        // El cambio de sesión lo recoge onAuthStateChange, que es el único sitio que enruta.
      } else {
        // Crear la cuenta no habilita el agente: nace sin cliente asociado, así que no hay número
        // conectado y no se gasta ni un token en IA hasta que alguien le conecte uno. Es lo que
        // permite tener el registro abierto sin dejar una billetera abierta.
        const {data, error} = await db.auth.signUp({email: correo, password: clave});
        if (error) throw error;
        if (!data.session) {
          avisar("Te mandamos un correo para confirmar la cuenta. Ábrelo y vuelve a entrar.", "bueno");
          ponerModo("entrar");
        }
      }
    } catch (e) {
      avisar(mensajeDeError(e), "malo");
    } finally {
      $("botonAuth").disabled = false;
    }
  });

  // Supabase contesta en inglés. Se traducen los tres casos que de verdad pasan y el resto se
  // muestra tal cual: inventar una traducción genérica esconde el motivo real.
  function mensajeDeError(e) {
    const m = String(e?.message || e || "");
    if (/invalid login credentials/i.test(m)) return "Ese correo y esa contraseña no coinciden.";
    if (/user already registered/i.test(m)) return "Ya hay una cuenta con ese correo. Entra en vez de crearla.";
    if (/email not confirmed/i.test(m)) return "Falta confirmar la cuenta: busca el correo que te mandamos.";
    return m;
  }

  $("enlaceReset").addEventListener("click", async (ev) => {
    ev.preventDefault();
    const correo = $("correo").value.trim();
    if (!correo) return avisar("Escribe tu correo arriba y vuelve a pulsar.");
    const {error} = await db.auth.resetPasswordForEmail(correo);
    avisar(error ? mensajeDeError(error) : "Te mandamos un correo para cambiar la contraseña.",
      error ? "malo" : "bueno");
  });

  const salir = async () => { await db.auth.signOut(); };
  $("botonSalir").addEventListener("click", salir);
  $("botonSalirVacio").addEventListener("click", salir);

  $("botonConectar").addEventListener("click", () => {
    // Todavía no hay Embedded Signup, y prometer una ventana de Meta que no existe sería mentir en
    // la primera pantalla del producto. Cuando exista, esto la abre.
    $("notaConectar").textContent =
      "Anotado. Te escribimos al correo de tu cuenta para agendar los quince minutos.";
    $("notaConectar").className = "aviso bueno";
  });

  // ── De quién es esta sesión ─────────────────────────────────────────────
  async function cargarCuenta() {
    // Se piden solo las columnas que se usan: en el plan gratuito el tráfico de salida se cuida, y
    // un select('*') aquí se paga en cada recarga de cada cliente.
    const {data, error} = await db
      .from("lr_agente_miembros")
      .select("tenant_id, rol, lr_agente_tenants(nombre)")
      .limit(5);

    // Distinguir el error del vacío no es cosmético: si la consulta falla —falta la tabla, o la
    // política la bloquea— y lo tratamos como «no tiene cuenta», le decimos a un cliente que
    // conecte su número cuando lo que pasa es que la base está mal montada. Son dos problemas
    // distintos y cada uno se arregla en otro sitio.
    if (error) return {error};
    if (!data || !data.length) return {vacio: true};

    const fila = data[0];
    return {
      cuenta: {
        tenant_id: fila.tenant_id,
        rol: fila.rol,
        nombre: fila.lr_agente_tenants?.nombre || "Tu cuenta",
      },
      varias: data.length > 1,
    };
  }

  // ── La bandeja ──────────────────────────────────────────────────────────
  async function cargarConversaciones() {
    $("botonActualizar").disabled = true;
    try {
      // Sin `eq('tenant_id', …)` a propósito: lo filtra la política. Si algún día esta consulta
      // devolviera filas de otra cuenta, el fallo está en la base y hay que arreglarlo ahí, no
      // tapándolo con un filtro aquí que daría una falsa sensación de aislamiento.
      const {data, error} = await db
        .from("lr_suite_agenda_conversaciones")
        .select("wa_id, nombre, estado, etapa, resumen, atencion, mensajes_count, ultimo_mensaje_at")
        .order("ultimo_mensaje_at", {ascending: false})
        .limit(50);

      if (error) throw error;
      conversaciones = data || [];
      pintarLista();
      pintarResumen();
    } catch (e) {
      $("listaCuerpo").replaceChildren(
        nodo("div", "vacio-lista aviso malo", "No se pudo cargar: " + mensajeDeError(e)));
    } finally {
      $("botonActualizar").disabled = false;
    }
  }

  function visibles() {
    if (filtro === "atencion") return conversaciones.filter((c) => c.atencion);
    if (filtro === "humano") return conversaciones.filter((c) => c.estado === "humano");
    return conversaciones;
  }

  function pintarResumen() {
    const n = conversaciones.length;
    const atencion = conversaciones.filter((c) => c.atencion).length;
    const partes = [n === 1 ? "1 conversación" : `${n} conversaciones`];
    if (atencion) partes.push(`${atencion} requieren atención`);
    $("resumenBandeja").textContent = partes.join(" · ");
  }

  function pintarLista() {
    const lista = visibles();
    if (!lista.length) {
      // Vacío no es error, y el texto lo dice según por qué está vacío.
      $("listaCuerpo").replaceChildren(nodo("div", "vacio-lista suave",
        conversaciones.length
          ? "Ninguna conversación con ese filtro."
          : "Todavía no te ha escrito nadie. Cuando llegue el primer mensaje, aparece aquí."));
      return;
    }

    const trozos = lista.map((c) => {
      const fila = nodo("button", "conversacion" + (c.wa_id === elegida ? " elegida" : ""));
      fila.dataset.wa = c.wa_id;

      const arriba = nodo("div", "conversacion-fila");
      arriba.append(
        nodo("span", "conversacion-nombre", c.nombre || c.wa_id),
        nodo("span", "suave pequeno", cuando(c.ultimo_mensaje_at)));

      const abajo = nodo("div", "fila");
      abajo.style.marginTop = "6px";
      abajo.append(nodo("span", "etiqueta " + (c.estado === "humano" ? "humano" : "bot"),
        c.estado === "humano" ? "La atiendes tú" : "Contesta el asistente"));
      if (c.etapa && c.etapa !== "nuevo") abajo.append(nodo("span", "etiqueta", c.etapa));
      if (c.atencion) abajo.append(nodo("span", "etiqueta atencion", "Atención"));

      fila.append(arriba);
      if (c.resumen) fila.append(nodo("div", "conversacion-resumen", c.resumen));
      fila.append(abajo);
      return fila;
    });

    $("listaCuerpo").replaceChildren(...trozos);
  }

  $("listaCuerpo").addEventListener("click", (ev) => {
    const boton = ev.target.closest(".conversacion");
    if (boton) abrir(boton.dataset.wa);
  });

  for (const chip of document.querySelectorAll(".chip")) {
    chip.addEventListener("click", () => {
      for (const otro of document.querySelectorAll(".chip")) otro.classList.remove("activa");
      chip.classList.add("activa");
      filtro = chip.dataset.filtro;
      pintarLista();
    });
  }

  async function abrir(waId) {
    elegida = waId;
    pintarLista();
    const conv = conversaciones.find((c) => c.wa_id === waId);
    if (!conv) return;

    $("hiloVacio").hidden = true;
    $("hiloContenido").hidden = false;
    $("hiloNombre").textContent = conv.nombre || conv.wa_id;
    $("hiloMeta").textContent =
      [conv.wa_id, conv.etapa, `${conv.mensajes_count} mensajes`].filter(Boolean).join(" · ");
    $("botonTomar").textContent =
      conv.estado === "humano" ? "Devolver al asistente" : "Tomar la conversación";
    $("mensajes").replaceChildren(nodo("div", "suave pequeno", "Cargando…"));

    const {data, error} = await db
      .from("lr_suite_agenda_mensajes")
      .select("id, rol, texto, media_clase, creado_at")
      .eq("wa_id", waId)
      .order("creado_at", {ascending: true})
      .limit(200);

    if (error) {
      $("mensajes").replaceChildren(nodo("div", "aviso malo", mensajeDeError(error)));
      return;
    }

    const quien = {cliente: "Cliente", asistente: "Asistente", equipo: "Tu equipo"};
    const burbujas = (data || []).map((m) => {
      const b = nodo("div", "mensaje " + m.rol);
      b.append(nodo("div", "mensaje-quien", `${quien[m.rol] || m.rol} · ${cuando(m.creado_at)}`));
      // Una nota de voz o una foto no tiene texto: decirlo en vez de pintar una burbuja vacía.
      b.append(nodo("div", null, m.texto || (m.media_clase ? `[${m.media_clase}]` : "—")));
      return b;
    });

    $("mensajes").replaceChildren(...(burbujas.length
      ? burbujas
      : [nodo("div", "suave pequeno", "Sin mensajes todavía.")]));
    $("mensajes").scrollTop = $("mensajes").scrollHeight;
  }

  $("botonTomar").addEventListener("click", async () => {
    const conv = conversaciones.find((c) => c.wa_id === elegida);
    if (!conv) return;
    const nuevo = conv.estado === "humano" ? "bot" : "humano";

    $("botonTomar").disabled = true;
    const {error} = await db
      .from("lr_suite_agenda_conversaciones")
      .update({estado: nuevo})
      .eq("wa_id", conv.wa_id);
    $("botonTomar").disabled = false;

    if (error) return alert("No se pudo cambiar: " + mensajeDeError(error));
    conv.estado = nuevo;
    pintarLista();
    abrir(conv.wa_id);
  });

  $("botonActualizar").addEventListener("click", cargarConversaciones);

  // ── El enrutado, en un solo sitio ───────────────────────────────────────
  async function enrutar() {
    if (!sesion) { ponerModo("entrar"); mostrar("puerta"); return; }

    const r = await cargarCuenta();

    if (r.error) {
      // Aquí llega el caso de un proyecto recién creado sin el esquema aplicado, y conviene que lo
      // diga con esas palabras en vez de dejar a alguien buscando en el login.
      fallaArranque(
        "La sesión es válida pero no se pudo leer la cuenta: " + mensajeDeError(r.error) +
        " — si el proyecto es nuevo, falta aplicarle el esquema de producto/BBDD.");
      return;
    }

    if (r.vacio) { mostrar("sinNumero"); return; }

    cuenta = r.cuenta;
    $("cuentaNombre").textContent = cuenta.nombre;
    $("cuentaCorreo").textContent = sesion.user?.email || "";
    mostrar("app");
    await cargarConversaciones();
  }

  db.auth.onAuthStateChange((_evento, nueva) => {
    sesion = nueva;
    enrutar();
  });

  db.auth.getSession().then(({data}) => {
    sesion = data.session;
    enrutar();
  }).catch((e) => fallaArranque(mensajeDeError(e)));
})();
