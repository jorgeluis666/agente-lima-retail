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

  // ── Dónde se guarda la sesión ───────────────────────────────────────────
  //
  // Esto existe por un caso real, reproducido en el Chrome de la empresa: la librería entraba bien,
  // guardaba la sesión, y el valor no quedaba. Sin error. Escribir otras claves sí funcionaba, así
  // que no era el almacenamiento entero: algo —una extensión -- descartaba justo esa. El efecto era
  // de los peores: entrabas, la sesión se perdía en el acto y la pantalla volvía a la puerta sin
  // decir nada. Clavado a equivocarse de contraseña, y no lo era.
  //
  // Así que no nos fiamos de que escribir haya funcionado: se relee. Si no quedó, se sigue en
  // memoria —la sesión dura lo que dure la pestaña, pero se puede trabajar— y se avisa, porque una
  // sesión que no sobrevive a recargar es algo que la persona tiene que saber de antemano.
  //
  // Dos defensas antes de rendirse a la memoria, y la franja amarilla solo sale si fallan las dos:
  //
  //  1. La clave. La librería guarda por omisión en `sb-<proyecto>-auth-token`, y justo ese patrón
  //     es el que las extensiones de bloqueo descartan. Con una clave propia, que no se parece a
  //     nada de eso, lo normal es que se guarde sin más.
  //  2. Otro almacén. Si localStorage no la retiene, se prueba sessionStorage: la sesión sobrevive
  //     a recargar la pestaña aunque no a cerrar el navegador, que es mucho mejor que nada.
  const CLAVE_SESION = "lr_agente_s";
  let enMemoria = null;

  // Escribe y relee: que setItem no lance no quiere decir que el valor haya quedado.
  function guardarEn(almacenNavegador, k, v) {
    try {
      almacenNavegador.setItem(k, v);
      return almacenNavegador.getItem(k) === v;
    } catch { return false; }
  }

  function leerDe(almacenNavegador, k) {
    try { return almacenNavegador.getItem(k); } catch { return null; }
  }

  const almacen = {
    getItem(k) {
      if (enMemoria && enMemoria.has(k)) return enMemoria.get(k);
      return leerDe(window.localStorage, k) ?? leerDe(window.sessionStorage, k);
    },
    setItem(k, v) {
      if (guardarEn(window.localStorage, k, v)) return;
      if (guardarEn(window.sessionStorage, k, v)) return;
      if (!enMemoria) {
        enMemoria = new Map();
        avisarAlmacenBloqueado();
      }
      enMemoria.set(k, v);
    },
    removeItem(k) {
      if (enMemoria) enMemoria.delete(k);
      for (const a of [window.localStorage, window.sessionStorage]) {
        try { a.removeItem(k); } catch { /* nada que hacer */ }
      }
    },
  };

  function avisarAlmacenBloqueado() {
    const n = $("avisoAlmacen");
    if (!n) return;
    n.hidden = false;
    // La franja es `position: fixed` y se pone encima de todo, así que tapaba el título de la
    // bandeja y el botón de actualizar. Se le hace sitio empujando la página hacia abajo, y la
    // altura se mide en vez de escribirla: con la pantalla estrecha el texto ocupa dos líneas y un
    // valor fijo volvería a tapar justo lo mismo.
    // Además del relleno, se publica la altura como --franja: la disposición mide 100vh y, sin
    // restársela, la página crece justo lo que mide la franja y aparece una barra de scroll aunque
    // todo quepa.
    const hacerSitio = () => {
      document.body.style.paddingTop = n.offsetHeight + "px";
      document.body.style.setProperty("--franja", n.offsetHeight + "px");
    };
    hacerSitio();
    window.addEventListener("resize", hacerSitio);
  }

  // Lo que trae el enlace del correo, leído ANTES de crear el cliente: él limpia la dirección al procesarla.
  // Un enlace de «olvidé mi contraseña» deja entrar con una sesión de recuperación; sin esto el dueño quedaba
  // dentro sin ver el formulario para cambiarla. Uno vencido o ya usado llega como error en la dirección.
  const URL_AL_ABRIR = location.hash + "&" + location.search;
  let irAClaveNueva = /type=recovery/.test(URL_AL_ABRIR);
  const enlaceVencido = /error_code=otp_expired|error_description=.*(expired|invalid)/i.test(URL_AL_ABRIR);

  const db = window.supabase.createClient(cfg.url, cfg.anonKey, {
    auth: {storage: almacen, storageKey: CLAVE_SESION, persistSession: true, autoRefreshToken: true, detectSessionInUrl: true},
  });

  // ── Estado ──────────────────────────────────────────────────────────────
  let sesion = null;
  let cuenta = null;         // { tenant_id, rol, nombre }
  let conversaciones = [];
  let elegida = null;        // wa_id
  let correoSesion = "";     // el de la cuenta, para enseñarlo en la cabecera
  let filtro = "todas";

  // ── Texto, sin HTML ─────────────────────────────────────────────────────
  // Todo lo que se pinta de una conversación lo escribió un desconocido por WhatsApp. Se pone
  // siempre con textContent y nunca con innerHTML: un lead puede mandar `<img onerror=…>` y aquí
  // no debe pasar nada por eso.
  // Las pastillas de ajuste rápido: las mismas claves que AJUSTES_IA de _compartido/campos-ia.js (el servidor pone la instrucción).
  const PASTILLAS_IA = {
    casual: "Hacer más casual", formal: "Más formal", calido: "Más cálido", directo: "Más directo",
    consultivo: "Más consultivo", corto: "Acortar frases", claro: "Mejorar claridad",
    estandar: "Sugerir reglas estándar", mas: "Añadir más palabras", menos: "Quitar las muy generales",
  };
  const PASTILLAS_POR_CAMPO = {
    saludo: ["casual", "calido", "corto", "formal"], tono: ["casual", "consultivo", "directo"],
    servicios: ["corto", "claro"], siempre: ["estandar", "claro", "corto"], nunca: ["estandar", "claro", "corto"],
    respuesta_segura: ["calido", "corto"], derivar: ["claro", "corto"], regla_siempre: ["claro", "corto", "casual"],
    regla_derivar: ["claro", "corto"], regla_nunca: ["claro", "corto"], tema_palabras: ["mas", "menos"], criterio: ["casual", "calido", "corto"],
    cobro_abono: ["claro", "corto"], cobro_otros: ["claro", "corto"], nombre_producto: ["corto", "claro"],
    descripcion_producto: ["corto", "claro", "calido"], entrega_producto: ["claro", "corto"], motivo_cita: ["calido", "corto"],
  };
  const PASTILLAS_DE_TONO = ["casual", "calido", "formal", "directo", "consultivo"];
  let contadorIA = 0;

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
  // `limpiarAviso` existe por un fallo que costó un usuario: al crear la cuenta se mostraba
  // «te mandamos un correo» y acto seguido se llamaba a `ponerModo("entrar")`, que lo borraba. El
  // formulario volvía solo a «Ingresar» sin decir nada, y desde fuera eso es «le doy a crear y me
  // devuelve acá». No se arregla cambiando el orden de dos líneas: así el siguiente que las
  // reordene lo rompe otra vez sin enterarse.
  function ponerModo(nuevo, limpiarAviso = true) {
    modo = nuevo;
    const entrar = modo === "entrar";
    $("botonAuth").textContent = entrar ? "Ingresar" : "Crear cuenta";
    $("enlaceModo").textContent = entrar ? "Crear una cuenta" : "Ya tengo cuenta";
    $("clave").autocomplete = entrar ? "current-password" : "new-password";
    $("ayudaClave").hidden = entrar;
    $("olvide").hidden = !entrar;
    ponerOjo(false);
    if (limpiarAviso) avisar("");
  }

  $("enlaceModo").addEventListener("click", (ev) => {
    ev.preventDefault();
    ponerModo(modo === "entrar" ? "crear" : "entrar");
  });

  // Ver lo que se está escribiendo. Sirve para las dos cosas que pasan aquí: comprobar una
  // contraseña larga antes de pulsar, y al crear la cuenta, escribirla bien a la primera —que es
  // justo donde no hay campo de confirmación y un error se descubre al día siguiente—.
  function ponerOjo(mostrar) {
    const campo = $("clave");
    const boton = $("verClave");
    campo.type = mostrar ? "text" : "password";
    $("ojoAbierto").hidden = mostrar;
    $("ojoCerrado").hidden = !mostrar;

    const etiqueta = mostrar ? "Ocultar la contraseña" : "Mostrar la contraseña";
    boton.setAttribute("aria-pressed", String(mostrar));
    boton.setAttribute("aria-label", etiqueta);
    boton.title = etiqueta;
  }

  $("verClave").addEventListener("click", () => {
    const campo = $("clave");
    // Cambiar el `type` manda el cursor al final en casi todos los navegadores, y eso se nota
    // cuando alguien está corrigiendo una letra en medio. Se guarda y se devuelve.
    // `selectionStart` es null en un campo de contraseña en algunos navegadores, de ahí la guarda.
    const donde = typeof campo.selectionStart === "number" ? campo.selectionStart : null;

    ponerOjo(campo.type === "password");

    campo.focus();
    if (donde !== null) {
      try { campo.setSelectionRange(donde, donde); } catch { /* el navegador no lo permite */ }
    }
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
        const {data, error} = await db.auth.signInWithPassword({email: correo, password: clave});
        if (error) throw error;
        // Sin error y sin sesión no debería pasar, y por eso mismo se dice. Un botón que se apaga y
        // se enciende sin cambiar nada ni explicar nada es lo que deja a alguien pulsando una y
        // otra vez sin saber si el fallo es suyo. Si esto aparece, el problema no es la contraseña.
        if (!data?.session) {
          avisar("Entraste pero no se guardó la sesión. Si tienes las cookies o el " +
                 "almacenamiento bloqueados para este sitio, es eso.", "malo");
        }
        // Lo demás lo recoge onAuthStateChange, que es quien enruta.
      } else {
        // Crear la cuenta no habilita el agente: nace sin cliente asociado, así que no hay número
        // conectado y no se gasta ni un token en IA hasta que alguien le conecte uno. Es lo que
        // permite tener el registro abierto sin dejar una billetera abierta.
        const {data, error} = await db.auth.signUp({email: correo, password: clave});
        if (error) throw error;
        if (!data.session) {
          // Se vacía la contraseña: el formulario cambia a «Ingresar» y dejarla escrita hace que
          // parezca que no pasó nada. Y el correo va en el mensaje porque el error más común aquí
          // es una errata al escribirlo, y así se ve antes de ponerse a esperar un correo que no
          // va a llegar.
          $("clave").value = "";
          ponerModo("entrar", false);
          avisar("Cuenta creada. Te mandamos un correo a " + correo +
                 " para confirmarla: ábrelo y vuelve a entrar aquí.", "bueno");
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
    // Este salió en la primera prueba real. El servicio de correo que Supabase trae de serie es el
    // de desarrollo y tiene un límite bajísimo por hora; en cuanto se agota, nadie más puede
    // registrarse. No es un fallo de quien lo intenta, así que no se le puede dejar un mensaje en
    // inglés que parezca culpa suya.
    if (/rate limit|too many requests/i.test(m)) {
      // «En un rato» no dice nada y deja a alguien reintentando cada dos minutos. El servicio de
      // correo que Supabase trae de serie admite 2 envíos por hora en TODO el proyecto, así que la
      // espera es esa y conviene decirla. Cuando haya un SMTP propio, este mensaje sobra.
      return "Ahora mismo no podemos mandar el correo de confirmación: el servicio de correo " +
             "admite pocos envíos por hora y se agotaron. Vuelve a intentarlo dentro de una hora, " +
             "o escríbenos y te creamos la cuenta nosotros. Tu cuenta NO quedó creada.";
    }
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

  for (const id of ["botonSalir", "botonSalirBarra"]) {
    $(id).addEventListener("click", async () => { await db.auth.signOut(); });
  }

  // ── Los dos pasos: plan y número ────────────────────────────────────────

  const soles = (n) => "S/ " + n.toLocaleString("es-PE");
  const millones = (n) => (n / 1000000).toLocaleString("es-PE") + " millones de Tokens Lima Retail al mes";

  // El ciclo de pago que está elegido. Solo es lo que se enseña y lo que se manda como clave: el
  // importe que se cobra lo vuelve a calcular el servidor.
  let cicloElegido = "mensual";
  const ciclos = () => window.LR_AGENTE_CICLOS || [{clave: "mensual", nombre: "Mensual", meses: 1, pagas: 1}];
  const importeDe = (plan, ciclo) => Math.round(plan.precio * ciclo.pagas);
  const CADA = {1: " al mes", 3: " cada 3 meses", 12: " al año"};

  function pintarCiclos() {
    const caja = $("ciclos");
    caja.textContent = "";
    for (const c of ciclos()) {
      const b = nodo("button", "chip" + (c.clave === cicloElegido ? " activa" : ""), c.nombre);
      b.type = "button";
      b.setAttribute("role", "radio");
      b.setAttribute("aria-checked", String(c.clave === cicloElegido));
      b.addEventListener("click", () => { cicloElegido = c.clave; pintarCiclos(); pintarPlanes(); });
      caja.appendChild(b);
    }
  }

  // Se pinta con createElement y textContent, nunca con innerHTML, igual que el resto: aquí los
  // datos vienen de la configuración y no de un desconocido, pero la regla no admite excepciones
  // cómodas o deja de ser una regla.
  function pintarPlanes() {
    const caja = $("planes");
    caja.textContent = "";
    const planes = window.LR_AGENTE_PLANES || [];
    const ciclo = ciclos().find((c) => c.clave === cicloElegido) || ciclos()[0];

    if (!planes.length) {
      caja.appendChild(nodo("p", "aviso malo", "Falta la lista de planes en lr-config.js."));
      return;
    }
    if (!$("ciclos").children.length) pintarCiclos();

    for (const p of planes) {
      const tarjeta = nodo("div", "plan");
      tarjeta.appendChild(nodo("div", "plan-nombre", p.nombre));

      const total = importeDe(p, ciclo);
      const precio = nodo("div", "plan-precio", soles(total));
      precio.appendChild(nodo("small", null, CADA[ciclo.meses] || ""));
      tarjeta.appendChild(precio);
      if (ciclo.meses > 1) {
        const ahorro = p.precio * ciclo.meses - total;
        tarjeta.appendChild(nodo("div", "plan-ahorro",
          "Equivale a " + soles(Math.round(total / ciclo.meses)) + " al mes · ahorras " + soles(ahorro)));
      }

      const topes = nodo("ul", "plan-topes");
      topes.appendChild(nodo("li", null, "Tu vendedor IA atendiendo 24/7"));
      topes.appendChild(nodo("li", null, "Memoria de tus clientes"));
      topes.appendChild(nodo("li", null, millones(p.tokens)));
      topes.appendChild(nodo("li", null, "Hasta " + p.leads.toLocaleString("es-PE") + " clientes nuevos al mes"));
      tarjeta.appendChild(topes);

      const boton = nodo("button", "boton primario", "Activar " + p.nombre);
      boton.addEventListener("click", () => irAPagar(p, boton));
      tarjeta.appendChild(boton);

      caja.appendChild(tarjeta);
    }

    $("avisoPlanes").hidden = true;
  }

  // ── Ir a pagar ──────────────────────────────────────────────────────────
  //
  // Aquí había un diálogo que pedía confirmar el correo antes de abrir el enlace de pago. Era la
  // única defensa que teníamos: los enlaces `mpago.la` no podían llevar una referencia, así que el
  // cobro se emparejaba por el correo del pagador, y pagar con el Mercado Pago personal habiéndose
  // registrado con el del negocio —el caso normal, no el raro— acababa en dinero cobrado y cuenta
  // sin activar.
  //
  // Ya no hace falta. La suscripción la crea el servidor con el `tenant_id` dentro, así que da
  // igual con qué correo se pague.
  //
  // Lo único que manda el navegador es la clave del plan: ni el precio, ni el correo, ni la cuenta.
  // Si el importe saliera de aquí, se podría contratar «escala» por un sol cambiando un número en
  // las herramientas de desarrollo, y el cobro saldría perfecto.
  async function irAPagar(p, boton) {
    const aviso = $("avisoPlanes");
    const textoOriginal = boton.textContent;
    boton.disabled = true;
    boton.textContent = "Preparando el pago…";
    aviso.hidden = true;

    try {
      const {data: {session}} = await db.auth.getSession();
      const r = await fetch(cfg.url + "/functions/v1/crear-suscripcion", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + (session?.access_token || ""),
          "content-type": "application/json",
        },
        body: JSON.stringify({plan: p.clave, ciclo: cicloElegido}),
      });
      const respuesta = await r.json().catch(() => ({}));

      if (respuesta.init_point) {
        // En esta misma pestaña, no en una nueva. `window.open` después de un `await` ya no cuenta
        // como gesto del usuario y el bloqueador de ventanas se lo come sin decir nada: el botón
        // parecería roto. Mercado Pago devuelve al cliente aquí cuando acaba.
        window.location.assign(respuesta.init_point);
        return;
      }

      aviso.hidden = false;
      aviso.textContent = respuesta.error ||
        "No pudimos iniciar el pago ahora. Inténtalo en unos minutos.";
    } catch {
      aviso.hidden = false;
      aviso.textContent = "No pudimos iniciar el pago ahora. Inténtalo en unos minutos.";
    } finally {
      boton.disabled = false;
      boton.textContent = textoOriginal;
    }
  }

  // ── «Ya pagué, verificar mi plan» ───────────────────────────────────────
  //
  // Le pregunta al servidor, que es quien tiene el token de Mercado Pago. El navegador no decide
  // nada aquí: manda su sesión y pinta lo que le contesten.
  $("botonVerificar").addEventListener("click", async () => {
    const boton = $("botonVerificar");
    const nota = $("notaVerificar");
    boton.disabled = true;
    nota.className = "suave pequeno";
    nota.textContent = "Comprobando con Mercado Pago…";

    try {
      const {data: {session}} = await db.auth.getSession();
      const r = await fetch(cfg.url + "/functions/v1/verificar-suscripcion", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + (session?.access_token || ""),
          "content-type": "application/json",
        },
      });
      const respuesta = await r.json().catch(() => ({}));

      if (respuesta.estado === "activo") {
        nota.className = "suave pequeno";
        nota.textContent = "Listo, plan " + respuesta.plan + " activo.";
        // Y se vuelve a leer la cuenta, que es lo que mueve la pantalla al paso 2. Repintarla a
        // mano desde la respuesta sería fiarse de ella en vez de la base, que es quien manda.
        await enrutar();
        return;
      }

      nota.className = "aviso malo";
      nota.textContent = respuesta.error || respuesta.mensaje ||
        "No pudimos comprobarlo ahora. Inténtalo en un rato.";
    } catch {
      nota.className = "aviso malo";
      nota.textContent = "No pudimos comprobarlo ahora. Inténtalo en un rato.";
    } finally {
      boton.disabled = false;
    }
  });

  // ── Código de cortesía ──────────────────────────────────────────────────
  //
  // Lo que se escribe aquí solo viaja a `canjear-cupon`. Qué plan da, por cuántos días y con qué
  // topes lo decide el cupón en la base; esta página no puede ni leerlos.
  $("formCupon").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const codigo = $("cuponCodigo").value.trim();
    const nota = $("cuponNota");
    const boton = $("cuponBoton");
    if (!codigo) {
      nota.className = "pequeno aviso malo";
      nota.textContent = "Escribe tu código.";
      return;
    }
    boton.disabled = true;
    nota.className = "pequeno suave";
    nota.textContent = "Comprobando tu código…";
    try {
      const {data: {session}} = await db.auth.getSession();
      const r = await fetch(cfg.url + "/functions/v1/canjear-cupon", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + (session?.access_token || ""),
          "content-type": "application/json",
        },
        body: JSON.stringify({codigo}),
      });
      const respuesta = await r.json().catch(() => ({}));
      if (r.ok && respuesta.ok) {
        nota.className = "pequeno suave";
        nota.textContent = "¡Listo! Tu código está activo. Ahora conecta tu WhatsApp.";
        $("cuponCodigo").value = "";
        // Se vuelve a leer la cuenta: es lo que habilita el paso 2, no esta respuesta.
        await enrutar();
        return;
      }
      nota.className = "pequeno aviso malo";
      nota.textContent = respuesta.error || "No pudimos aplicar el código. Inténtalo de nuevo.";
    } catch {
      nota.className = "pequeno aviso malo";
      nota.textContent = "No pudimos aplicar el código. Inténtalo de nuevo.";
    } finally {
      boton.disabled = false;
    }
  });

  // ── Conectar el número: Embedded Signup de Meta ─────────────────────────
  //
  // Tres piezas, y las tres tienen que encajar o no hay número conectado:
  //
  //   1. El SDK de Facebook, que se carga cuando alguien pulsa y no antes: es un script de otro
  //      dominio y no hay razón para pedírselo a quien solo viene a leer su bandeja.
  //   2. `FB.login` con el `config_id`, que abre la ventana donde el cliente entra con SU cuenta.
  //      Devuelve un `code` de un solo uso. Aquí no se canjea: hacerlo exigiría el secreto de la
  //      app en el navegador, y en el navegador no hay secretos.
  //   3. Un `message` que Meta manda aparte con el `phone_number_id` y el `waba_id`. No viene en la
  //      respuesta del login, así que hay que estar escuchando ANTES de abrir la ventana.

  const META_VERSION = "v21.0";
  let sdkPedido = null;
  let datosDelAlta = null;   // lo que llega por `message`, que no viene en la respuesta del login

  function cargarSdkDeMeta(appId) {
    if (sdkPedido) return sdkPedido;
    sdkPedido = new Promise((resolver, rechazar) => {
      const s = document.createElement("script");
      s.src = "https://connect.facebook.net/en_US/sdk.js";
      s.async = true;
      s.crossOrigin = "anonymous";
      s.onload = () => {
        window.FB.init({appId, autoLogAppEvents: true, xfbml: false, version: META_VERSION});
        resolver(window.FB);
      };
      // Un bloqueador de rastreadores se come este script sin decir nada, y entonces el botón se
      // queda pensando para siempre. Mejor decirlo.
      s.onerror = () => rechazar(new Error("bloqueado"));
      document.head.appendChild(s);
    });
    return sdkPedido;
  }

  window.addEventListener("message", (ev) => {
    if (!/^https:\/\/(www|web)\.facebook\.com$/.test(ev.origin) &&
        ev.origin !== "https://facebook.com") return;
    try {
      const d = typeof ev.data === "string" ? JSON.parse(ev.data) : ev.data;
      if (d?.type !== "WA_EMBEDDED_SIGNUP") return;
      if (d.event === "FINISH" || d.event === "FINISH_ONLY_WABA") {
        datosDelAlta = {
          phone_number_id: d.data?.phone_number_id || "",
          waba_id: d.data?.waba_id || "",
        };
      }
    } catch { /* un mensaje que no es nuestro; no es un error */ }
  });

  function notaConectar(texto, tono) {
    for (const id of ["notaConectar"]) {
      const n = $(id);
      n.textContent = texto;
      n.className = tono === "malo" ? "aviso malo" : "suave pequeno";
    }
    // La tarjeta de Configuración dice lo mismo, para que no haya que adivinar en cuál de las dos
    // pasó algo.
    $("estadoWhatsAppNota").textContent = texto || $("estadoWhatsAppNota").textContent;
  }

  async function conectarNumero() {
    const meta = window.LR_AGENTE_CONFIG?.meta;
    if (!meta?.appId || !meta?.configId) {
      // Decirlo en vez de abrir una ventana de Meta que no existe. Un botón que promete una
      // pantalla y no la da deja a la persona pensando que el fallo es suyo.
      return notaConectar("La conexión con Meta todavía no está configurada en este sitio.", "malo");
    }
    if (!sesion?.access_token) return notaConectar("Entra de nuevo.", "malo");

    $("botonConectar").disabled = true;
    $("botonConectarConfig").disabled = true;
    notaConectar("Abriendo la ventana de Meta…");
    datosDelAlta = null;

    try {
      const FB = await cargarSdkDeMeta(meta.appId);

      const respuesta = await new Promise((resolver) => {
        FB.login(resolver, {
          config_id: meta.configId,
          response_type: "code",
          override_default_response_type: true,
          extras: {setup: {}, featureType: "", sessionInfoVersion: "3"},
        });
      });

      const code = respuesta?.authResponse?.code;
      if (!code) {
        // Cancelar no es un fallo: es alguien que cerró la ventana. No se le riñe por eso.
        return notaConectar("No se completó la conexión. Puedes intentarlo cuando quieras.");
      }
      if (!datosDelAlta?.phone_number_id || !datosDelAlta?.waba_id) {
        return notaConectar(
          "Meta no nos dijo qué número elegiste. Vuelve a intentarlo y llega hasta el final.", "malo");
      }

      notaConectar("Conectando tu número…");
      const r = await fetch(cfg.url + "/functions/v1/conectar-whatsapp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Authorization: "Bearer " + sesion.access_token,
        },
        body: JSON.stringify({code, ...datosDelAlta}),
      });
      const cuerpo = await r.json().catch(() => ({}));
      if (!r.ok || !cuerpo.ok) throw new Error(cuerpo.error || "No se pudo conectar el número.");

      notaConectar(cuerpo.aviso || "Listo: tu número está conectado.");
      // Se vuelve a leer la cuenta en vez de dar por hecho que ya está: lo que manda es la base.
      await enrutar();
    } catch (e) {
      notaConectar(
        e.message === "bloqueado"
          ? "No se pudo cargar la ventana de Meta. Suele ser un bloqueador de anuncios: desactívalo para este sitio."
          : mensajeDeError(e),
        "malo");
    } finally {
      $("botonConectar").disabled = false;
      ponerEstadoWhatsApp(cuenta);
    }
  }

  $("botonConectar").addEventListener("click", conectarNumero);

  // Qué paso toca. El plan manda: sin plan activo no se conecta ningún número, porque el número es
  // justo donde empieza a correr el gasto.
  // Los tres pasos del Home, de uno en uno. Un paso hecho no se enseña (no hay nada que hacer en él)
  // y los dos que dependen del plan no se pueden abrir hasta tenerlo. Quedan abiertos el 2 y el 3 a
  // la vez cuando el plan está listo, porque no dependen el uno del otro: la persona elige. Por
  // omisión se enseña el primero que falte.
  let actElegido = null;

  function ponerPasosActivacion(planActivo, conNumero) {
    const paso = {
      plan:         {hecho: planActivo,        bloqueado: false,        seccion: "pasoPlan"},
      numero:       {hecho: conNumero,         bloqueado: !planActivo,  seccion: "pasoNumero"},
      personalidad: {hecho: personalidadHecha, bloqueado: !planActivo,  seccion: "pasoPersonalidad"},
    };
    const abierto = (k) => !paso[k].hecho && !paso[k].bloqueado;
    const orden = ["plan", "numero", "personalidad"];
    const ahora = actElegido && abierto(actElegido) ? actElegido : (orden.find(abierto) || null);

    for (const k of orden) $(paso[k].seccion).hidden = k !== ahora;
    for (const b of document.querySelectorAll("#actPasos [data-act]")) {
      const k = b.dataset.act;
      b.dataset.estado = paso[k].hecho ? "hecho" : paso[k].bloqueado ? "bloqueado" : k === ahora ? "actual" : "pendiente";
      b.disabled = paso[k].hecho || paso[k].bloqueado;
      if (k === ahora) b.setAttribute("aria-current", "step"); else b.removeAttribute("aria-current");
    }
  }

  for (const b of document.querySelectorAll("#actPasos [data-act]")) {
    b.addEventListener("click", () => { actElegido = b.dataset.act; ponerActivacion(cuenta); });
  }

  function ponerActivacion(c) {
    const planActivo = !!(c && c.planAlDia);
    const conNumero = !!(c && c.numero_conectado);

    $("activacion").hidden = planActivo && conNumero && personalidadHecha;
    // La pregunta de la modalidad se hace mientras la cuenta se está montando. Una vez conectado el
    // número ya no estorba: se cambia después desde Configuración.
    $("tarjetaModo").hidden = !c || conNumero;

    // Mientras falte el plan o el número no puede entrar ni un mensaje, así que la bandeja no está
    // vacía: está de adorno. Y con los filtros puestos encima parece que algo se está filtrando.
    // Se esconde entera, y lo que queda en pantalla son los dos pasos que sí hay que dar.
    $("bandeja").hidden = !(planActivo && conNumero);
    ponerBotonActualizar();
    $("botonConectar").disabled = !planActivo;

    $("notaConectar").className = "suave pequeno";
    $("notaConectar").textContent = planActivo
      ? ""
      : "Se habilita en cuanto el plan esté activo.";

    if (!planActivo) pintarPlanes();

    // El paso 3 se habilita con el plan. `inert` y no solo la opacidad: un paso a medio apagar que
    // se puede tabular y rellenar es peor que uno claramente cerrado.
    $("pasoPlan").dataset.estado = planActivo ? "hecho" : "ahora";
    $("pasoNumero").dataset.estado = conNumero ? "hecho" : planActivo ? "ahora" : "espera";
    $("pasoPersonalidad").dataset.estado = personalidadHecha ? "hecho" : planActivo ? "ahora" : "espera";
    ponerPasosActivacion(planActivo, conNumero);
    $("asistente").inert = !planActivo;
    if (planActivo && !personalidadHecha) abrirAsistente();

    // El paso 2 se esconde entero cuando ya está hecho, así que el estado del número tiene que
    // vivir también donde se pueda consultar siempre.
    ponerEstadoWhatsApp(c);
  }

  // ── Las dos vistas ──────────────────────────────────────────────────────
  // El `hidden` lo gobierna una sola función, igual que con las tres pantallas: dos sitios que
  // esconden cosas acaban dejando las dos visibles a la vez, y eso ya pasó una vez.
  let vistaActual = "conversaciones";

  // La vista y el estado de la cuenta deciden los dos, así que deciden en el mismo sitio. Repartir
  // esto entre `mostrarVista` y `ponerActivacion` es como se acaba con un botón de actualizar
  // encima de una bandeja escondida.
  function ponerBotonActualizar() {
    const listo = !!(cuenta && cuenta.planAlDia && cuenta.numero_conectado);
    $("botonActualizar").hidden = vistaActual !== "agente" || !listo;
  }

  // Un módulo = una vista, un título y, si hace falta, algo que cargar la primera vez. Tenerlo en
  // una tabla y no en una cadena de `if` es lo que hace que añadir el quinto módulo sea una línea.
  const MODULOS = {
    negocio:  {vista: "vistaNegocio",  titulo: "Mi negocio",        cargar: () => cargarNegocio()},
    agente:   {vista: "vistaAgente",   titulo: "Bandeja de entrada"},
    agenda:   {vista: "vistaAgenda",   titulo: "Agenda",            cargar: () => cargarAgenda()},
    productos:  {vista: "vistaProductos",  titulo: "Mis Productos", cargar: () => cargarProductos()},
    resultados: {vista: "vistaResultados", titulo: "Ventas", cargar: () => cargarVentas()},
    anuncios:   {vista: "vistaAnuncios",   titulo: "Anuncios", cargar: () => cargarAnuncios()},
    mejora:   {vista: "vistaMejora",   titulo: "Mejora tu Agente",  cargar: () => cargarConfig()},
    usuarios: {vista: "vistaUsuarios", titulo: "Usuarios y Claves", cargar: () => cargarUsuarios()},
    superadmin: {vista: "vistaSuperAdmin", titulo: "Super Admin", cargar: () => cargarAdmin()},
  };
  const cargados = new Set();

  // Qué módulos son de qué modalidad. Lo que no está aquí se ve siempre: Agente WhatsApp, Mejora tu
  // Agente y Usuarios y Claves. Esto es comodidad de pantalla: lo que de verdad manda es el
  // servidor (el webhook y las herramientas vuelven a mirar la modalidad en cada mensaje).
  const MODULO_SOLO = {
    agenda: "servicios",
    productos: "ecommerce",
    resultados: "ecommerce",
    anuncios: "ecommerce",
  };
  const modoActual = () => (cuenta && cuenta.modo === "ecommerce" ? "ecommerce" : "servicios");

  function aplicarModo() {
    for (const a of document.querySelectorAll(".lateral nav .modulo[data-solo]")) {
      a.hidden = a.dataset.solo !== modoActual();
    }
    // El número de pedidos esperando se ve en el menú sin tener que entrar.
    if (modoActual() === "ecommerce" && typeof contarPendientes === "function") contarPendientes().catch(() => {});
    ponerPasoCobro();
  }

  function mostrarVista(cual) {
    // Sin una dirección conocida se abre «Mi negocio», pero solo cuando la cuenta ya está lista: si falta
    // pagar o conectar el número, lo que hay que ver son esos pasos, que viven en la bandeja.
    if (!Object.hasOwn(MODULOS, cual)) {
      cual = cuenta && cuenta.planAlDia && cuenta.numero_conectado ? "negocio" : "agente";
    }
    // Escribir #agenda en la barra de un negocio que vende productos (o al revés) no abre nada.
    if (MODULO_SOLO[cual] && MODULO_SOLO[cual] !== modoActual()) cual = "agente";
    // Quien no es super admin no llega a esa vista ni escribiendo #superadmin en la barra.
    if (cual === "superadmin" && !soyAdmin) cual = "agente";
    for (const [nombre, modulo] of Object.entries(MODULOS)) {
      $(modulo.vista).hidden = nombre !== cual;
    }
    for (const a of document.querySelectorAll(".lateral nav .modulo")) {
      a.classList.toggle("activo", a.dataset.vista === cual);
    }
    $("tituloBandeja").textContent = MODULOS[cual].titulo;
    // El resumen de la bandeja solo tiene sentido sobre la bandeja.
    $("resumenFila").hidden = cual !== "agente";
    vistaActual = cual;
    // En la bandeja el scroll es de cada columna, no de toda la página: la cabecera y el menú se quedan quietos.
    document.body.classList.toggle("solo-bandeja", cual === "agente");
    ponerBotonActualizar();

    // Cada módulo se pide una sola vez por sesión. Lo que cambie al guardar lo recarga quien guarda.
    if (MODULOS[cual].cargar && !cargados.has(cual)) {
      cargados.add(cual);
      MODULOS[cual].cargar();
    }
  }

  for (const a of document.querySelectorAll(".lateral nav .modulo")) {
    a.addEventListener("click", (ev) => {
      ev.preventDefault();
      location.hash = "#" + a.dataset.vista;
      mostrarVista(a.dataset.vista);
    });
  }
  window.addEventListener("hashchange", () => {
    mostrarVista(location.hash.replace(/^#/, ""));
  });

  // ── El medidor del ciclo ────────────────────────────────────────────────

  const miles = (n) => Number(n || 0).toLocaleString("es-PE");

  // El color de la barra es el aviso, y por eso los umbrales están aquí y no en la hoja de estilos:
  // al 80 % todavía da tiempo a renovar; al 100 % el agente ya no contesta.
  function pintarBarra(id, usado, limite) {
    const tope = Number(limite || 0);
    const pct = tope > 0 ? Math.min(100, (Number(usado || 0) / tope) * 100) : 0;
    const barra = $(id);
    barra.style.width = pct.toFixed(1) + "%";
    barra.className = "barra-dentro" + (pct >= 100 ? " lleno" : pct >= 80 ? " cerca" : "");
  }

  // El botón de soporte por WhatsApp. El número viene de lr-config.js y, si no hay, o no parece un
  // número, no se dibuja: un botón que abre un chat con nadie es peor que no tenerlo. Al mensaje se
  // le añade el negocio y el correo para que soporte sepa de quién viene sin preguntarlo. Todo va
  // por encodeURIComponent y por el atributo href, nunca por innerHTML.
  function pintarSoporte() {
    const a = $("botonSoporte");
    const conf = cfg.soporte || {};
    const numero = String(conf.whatsapp || "").replace(/\D/g, "");
    if (numero.length < 8 || numero.length > 15) { a.hidden = true; return; }
    const quien = [cuenta?.nombre, correoSesion].filter(Boolean).join(" · ");
    const texto = (conf.mensaje || "Hola, necesito ayuda.") + (quien ? " (" + quien + ")" : "");
    a.href = "https://wa.me/" + numero + "?text=" + encodeURIComponent(texto);
    a.hidden = false;
  }

  async function cargarMedidor() {
    const caja = $("medidor");
    if (!cuenta) { caja.hidden = true; return; }

    // Una sola llamada, y no devuelve el costo en dólares: eso es nuestro, no suyo.
    const {data, error} = await db.rpc("lr_agente_mi_consumo");
    const fila = Array.isArray(data) ? data[0] : data;
    if (error || !fila) {
      // Sin medidor se puede trabajar, así que no se interrumpe nada: se esconde y se deja dicho
      // en la consola, que es donde se mira cuando alguien pregunta por qué no sale.
      caja.hidden = true;
      if (error) console.warn("No se pudo leer el consumo:", error.message);
      return;
    }

    caja.hidden = false;
    $("medidaLeadsCifra").textContent = miles(fila.leads) + " / " + miles(fila.limite_leads);
    pintarBarra("medidaLeadsBarra", fila.leads, fila.limite_leads);
    // Para el dueño es un porcentaje que queda, no una cifra de tokens: «82 % disponible» se
    // entiende sin saber qué es un token. Las cifras exactas quedan en el texto que sale al pasar el
    // mouse. La barra enseña lo que queda, y se pone ámbar cuando baja del 20 %.
    const tope = Number(fila.limite_tokens || 0);
    const quedan = Math.max(0, tope - Number(fila.tokens || 0));
    const libre = tope > 0 ? Math.max(0, Math.min(100, Math.round((quedan / tope) * 100))) : 0;
    $("medidaTokensCifra").textContent = libre + " % disponible";
    $("medidaTokensCifra").title = miles(quedan) + " de " + miles(tope) + " Tokens LR disponibles";
    const barraTokens = $("medidaTokensBarra");
    barraTokens.style.width = libre + "%";
    barraTokens.className = "barra-dentro" + (libre === 0 ? " lleno" : libre <= 20 ? " cerca" : "");

    const fin = fila.periodo_fin ? new Date(fila.periodo_fin) : null;
    $("medidaCorte").textContent = fin
      ? fin.toLocaleDateString("es-PE", {day: "2-digit", month: "short"})
      : "—";
    // «Se renueva» solo es verdad si hay una suscripción cobrando. Un cupón, una prueba o un plan
    // activado a mano no se renuevan: vencen, y el cliente tiene que verlo así. Si no se puede
    // averiguar, se queda lo de siempre: es peor decir «Vence» de alguien que sí renueva.
    let renueva = true;
    if (fin && cuenta.tenant_id) {
      try {
        const r = await db.from("lr_agente_tenants").select("mp_preapproval_id")
          .eq("id", cuenta.tenant_id).maybeSingle();
        if (!r.error && r.data) renueva = !!r.data.mp_preapproval_id && cuenta.plan !== "prueba";
      } catch { /* se queda en «Se renueva» */ }
    }
    $("medidaCorteNombre").textContent = renueva ? "Se renueva" : "Vence";
    if (fin) {
      const dias = Math.ceil((fin.getTime() - Date.now()) / 86400000);
      $("medidaCorteNota").textContent = dias > 1 ? "en " + dias + " días"
        : dias === 1 ? "mañana"
        : dias === 0 ? "hoy"
        : "vencido";
    } else {
      $("medidaCorteNota").textContent = "";
    }
  }

  // ── La configuración ────────────────────────────────────────────────────
  // Nada de esto filtra por `tenant_id` en el navegador. Un `select` devuelve una fila porque lo
  // decide la política RLS; poner aquí el filtro daría una falsa sensación de aislamiento y, el día
  // que la política fallara, lo estaría tapando.

  let configCargada = false;
  let configFila = null;       // la fila de lr_suite_agenda_config, para saber por dónde escribir
  let estandaresFila = null;
  let criteriosOriginales = []; // los ids que había al cargar, para saber cuáles se borraron

  const lineas = (t) => String(t || "").split("\n").map((s) => s.trim()).filter(Boolean);
  const comas = (t) => String(t || "").split(",").map((s) => s.trim()).filter(Boolean);
  // `lista` a secas ya existe más abajo dentro de pintarLista, y dos cosas distintas con
  // el mismo nombre en el mismo archivo se confunden a la primera lectura.
  const aLista = (v) => Array.isArray(v) ? v.map(String) : [];

  // Días ISO, que es como los guarda la base: { "1": [["09:00","13:00"]], … }, 1 lunes … 7 domingo.
  const DIAS = [["1", "Lunes"], ["2", "Martes"], ["3", "Miércoles"], ["4", "Jueves"],
                ["5", "Viernes"], ["6", "Sábado"], ["7", "Domingo"]];

  function franja(desde, hasta) {
    const caja = nodo("span", "franja");
    const a = nodo("input");
    a.type = "time"; a.className = "desde"; a.value = desde || "09:00";
    const b = nodo("input");
    b.type = "time"; b.className = "hasta"; b.value = hasta || "18:00";
    const quitar = nodo("button", "boton pequeno", "×");
    quitar.type = "button";
    quitar.title = "Quitar esta franja";
    quitar.addEventListener("click", () => caja.remove());
    caja.append(a, nodo("span", "horario-sep", "a"), b, quitar);
    return caja;
  }

  function pintarHorario(horario) {
    const caja = $("cfgHorario");
    caja.textContent = "";
    for (const [clave, nombre] of DIAS) {
      // Un día puede tener más de una franja —mañana y tarde—, y el editor las pinta todas. Con un
      // solo par de horas por día, guardar le borraría la tarde a quien cierra al mediodía, sin
      // avisar y sin forma de recuperarla.
      const franjas = Array.isArray(horario?.[clave]) ? horario[clave] : [];
      const dia = nodo("div", "horario-dia");
      dia.dataset.dia = clave;
      dia.dataset.cerrado = franjas.length ? "no" : "si";

      const etiqueta = nodo("label");
      const abierto = nodo("input");
      abierto.type = "checkbox";
      abierto.className = "dia-abierto";
      abierto.checked = franjas.length > 0;
      etiqueta.append(abierto, nodo("span", null, nombre));

      const cajaFranjas = nodo("div", "fila franjas");
      for (const par of (franjas.length ? franjas : [["09:00", "18:00"]])) {
        cajaFranjas.appendChild(franja(par[0], par[1]));
      }

      const anadir = nodo("button", "boton pequeno");
      anadir.append(iconoSvg(TRAZO_MAS, 14), "Añadir franja");
      anadir.type = "button";
      anadir.addEventListener("click", () => cajaFranjas.appendChild(franja("15:00", "19:00")));

      abierto.addEventListener("change", () => {
        dia.dataset.cerrado = abierto.checked ? "no" : "si";
      });

      dia.append(etiqueta, cajaFranjas, anadir);
      caja.appendChild(dia);
    }
  }

  function leerHorario() {
    const fuera = {};
    for (const dia of $("cfgHorario").children) {
      if (!dia.querySelector(".dia-abierto").checked) continue;
      const franjas = [...dia.querySelectorAll(".franja")]
        .map((f) => [f.querySelector(".desde").value, f.querySelector(".hasta").value])
        .filter(([a, b]) => a && b && a < b);
      if (franjas.length) fuera[dia.dataset.dia] = franjas;
    }
    return fuera;
  }

  function filaCriterio(c) {
    const caja = nodo("details", "criterio");
    caja.open = !c?.id;
    if (c?.id) caja.dataset.id = String(c.id);

    // Cada columna lleva su etiqueta, aunque se repita en cada fila. Con los dos cuadros llenos y
    // sin etiqueta no hay forma de saber cuál es la pregunta y cuál la respuesta, y en el móvil,
    // donde se apilan, menos todavía.
    const etiquetado = (clase, titulo, texto, ejemplo) => {
      const l = nodo("label", null, titulo);
      const t = nodo("textarea", clase);
      t.rows = 2;
      t.placeholder = ejemplo;
      t.value = texto || "";
      l.appendChild(t);
      return l;
    };

    const quitar = nodo("button", "boton pequeno sin-marco quitar-icono");
    quitar.append(iconoSvg(TRAZO_PAPELERA, 18));
    quitar.title = "Quitar esta pregunta";
    quitar.setAttribute("aria-label", "Quitar esta pregunta");
    quitar.type = "button";
    // El botón vive en la cabecera plegable: que no la abra ni la cierre al pulsarlo.
    quitar.addEventListener("click", (ev) => { ev.preventDefault(); ev.stopPropagation(); caja.remove(); });

    const titulo = nodo("span", "criterio-titulo");
    const cabeza = nodo("summary", "criterio-cab");
    cabeza.append(titulo, quitar);
    const cuerpo = nodo("div", "criterio-cuerpo");
    cuerpo.append(
      etiquetado("crit-pregunta", "Lo que te preguntan", c?.pregunta,
        "¿Cuánto cuesta la primera consulta?"),
      etiquetado("crit-respuesta", "Lo que quieres que conteste", c?.respuesta_pulida,
        "La primera consulta es gratuita y dura 30 minutos."));
    caja.append(cabeza, cuerpo);
    const pregunta = caja.querySelector(".crit-pregunta");
    const rotular = () => { titulo.textContent = pregunta.value.trim() || "Pregunta nueva"; };
    pregunta.addEventListener("input", rotular);
    rotular();
    adjuntarBotonIA(caja.querySelector(".crit-respuesta"), {
      campo: "criterio",
      contexto: () => "Pregunta del cliente: " + (caja.querySelector(".crit-pregunta")?.value.trim() || "(todavía sin escribir)"),
    });
    return caja;
  }

  function pintarCriterios(filas) {
    const caja = $("cfgCriterios");
    caja.textContent = "";
    if (!filas.length) {
      // Un vacío con ilustración: invita a dictar la primera o a escribirla, en vez de un texto gris suelto.
      const vacio = nodo("div", "criterios-vacio vacio-grande");
      const dibujo = nodo("span", "vacio-ilustracion");
      dibujo.append(iconoSvg(TRAZO_BURBUJA, 34));
      vacio.append(dibujo, nodo("p", "vacio-titulo", "Aún no tienes preguntas"),
        nodo("p", "vacio-texto", "Dicta la primera con tu voz o añádela a mano."));
      caja.appendChild(vacio);
      return;
    }
    for (const c of filas) caja.appendChild(filaCriterio(c));
  }

  // ── Preguntas por responder ── sugerencias de preguntas sin contestar; la respuesta entra como criterio y se
  // guarda con «Guardar». «No aplica» se recuerda en este navegador.
  const claveDescartadas = (tenant) => "preguntas-no-aplica:" + tenant;

  async function pintarPreguntas() {
    const caja = $("pregPendientes");
    caja.hidden = true;
    if (!cuenta || !window.LR_AGENTE_PREGUNTAS) return;
    const tenant = cuenta.tenant_id;
    const r = await db.from("lr_suite_agenda_solicitudes").select("detalle, creado_at")
      .eq("tenant_id", tenant).eq("tipo", "consulta").order("creado_at", {ascending: false}).limit(30);
    if (cuenta?.tenant_id !== tenant) return;
    let descartadas = [];
    try { descartadas = JSON.parse(localStorage.getItem(claveDescartadas(tenant)) || "[]"); } catch { /* sin memoria */ }
    const escrito = [...$("formConfig").querySelectorAll("input[type=text], input:not([type]), textarea")]
      // La lista de lo que se deriva y las palabras clave nombran un tema sin contestarlo.
      .filter((e) => !e.closest("#pregPendientes") && !e.closest("#cfgDerivarSiFilas") && !e.matches("#cfgDerivarSi, #asDerivar, .tema-nombre, .tema-palabras")).map((e) => e.value).join("\n");
    const lista = window.LR_AGENTE_PREGUNTAS.pendientes({
      textos: escrito,
      preguntas: [...$("cfgCriterios").querySelectorAll(".crit-pregunta")].map((e) => e.value),
      consultas: r.data || [],
      descartadas,
    });
    $("pregLista").textContent = "";
    for (const p of lista) $("pregLista").appendChild(tarjetaPregunta(p, tenant));
    $("pregTitulo").textContent = "Preguntas por responder (" + lista.length + ")";
    $("pregNota").textContent = r.error ? "No se pudieron leer las consultas de tus clientes: " + mensajeDeError(r.error) : "";
    caja.hidden = !lista.length && !r.error;
  }

  function tarjetaPregunta(p, tenant) {
    const caja = nodo("details", "diag-fila preg-fila");
    const cab = nodo("summary");
    cab.append(nodo("b", "", p.pregunta), nodo("span", "etiqueta", p.origen === "cliente" ? "Te la preguntaron" : "Frecuente"));
    const texto = nodo("textarea");
    texto.rows = 2;
    texto.placeholder = "Lo que quieres que conteste tu agente";
    texto.setAttribute("aria-label", "Respuesta para: " + p.pregunta);
    // Escribir aquí no es un cambio del formulario: lo es al agregar la respuesta.
    for (const tipo of ["input", "change"]) texto.addEventListener(tipo, (ev) => ev.stopPropagation());
    const agregar = nodo("button", "boton primario pequeno", "Agregar respuesta");
    const no = nodo("button", "boton pequeno", "No aplica");
    agregar.type = no.type = "button";
    agregar.addEventListener("click", () => {
      const respuesta = texto.value.trim();
      if (!respuesta) { texto.focus(); return; }
      const lista = $("cfgCriterios");
      lista.querySelector(".criterios-vacio")?.remove();
      const fila = filaCriterio({pregunta: p.pregunta, respuesta_pulida: respuesta});
      fila.open = false;
      lista.appendChild(fila);
      cvAvisarCambio(lista);
      caja.remove();
      $("pregNota").textContent = "Agregada. Pulsa «Guardar» para que tu agente la use.";
    });
    no.addEventListener("click", () => {
      try {
        const antes = JSON.parse(localStorage.getItem(claveDescartadas(tenant)) || "[]");
        localStorage.setItem(claveDescartadas(tenant), JSON.stringify([...antes, p.pregunta].slice(-200)));
      } catch { /* sin memoria: vuelve a salir */ }
      caja.remove();
    });
    const fila = nodo("div", "acciones-linea");
    fila.append(agregar, no);
    caja.append(cab, texto, fila);
    return caja;
  }

  function notaConfig(texto, tono) {
    const n = $("notaConfig");
    n.textContent = texto;
    n.className = "pequeno" + (tono ? " " + tono : "");
  }

  async function cargarConfig() {
    notaConfig("Cargando…");
    formSinGuardar = false;
    $("avisoCambios").hidden = true;
    try {
      const [cfg, est, cri] = await Promise.all([
        db.from("lr_suite_agenda_config").select("*").maybeSingle(),
        db.from("lr_suite_agenda_estandares").select("*").maybeSingle(),
        db.from("lr_suite_agenda_criterio").select("*").order("orden").order("id"),
      ]);
      if (cfg.error) throw cfg.error;
      if (est.error) throw est.error;
      if (cri.error) throw cri.error;

      configFila = cfg.data || null;
      estandaresFila = est.data || null;
      const c = configFila || {};
      const e = estandaresFila || {};

      $("cfgBotActivo").checked = c.bot_activo === true;
      ponerTextoInterruptor();
      // Sin fila todavía, o con la columna vacía, vale lo de partida: activado y a las 2 horas.
      $("cfgSeguimientoActivo").checked = c.seguimiento_activo !== false;
      $("cfgSeguimientoHoras").value = String(c.seguimiento_horas === 4 ? 4 : 2);
      ponerTextoSeguimiento();
      $("cfgNegocioNombre").value = c.negocio_nombre || "";
      $("cfgAsesorNombre").value = c.asesor_nombre || "";
      $("cfgNegocioServicios").value = c.negocio_servicios || "";
      $("cfgCitaNombre").value = c.cita_nombre || "";
      $("cfgMotivoReunion").value = c.motivo_reunion || "";
      ponerCobro(c.datos_cobro);
      ponerCombo();
      ponerPasoCobro();
      ponerVelocidad(c);

      $("cfgSaludo").value = e.saludo || "";
      $("cfgTono").value = e.tono || "";
      $("cfgSiempre").value = aLista(e.siempre).join("\n");
      $("cfgNunca").value = aLista(e.nunca).join("\n");
      $("cfgRespuestaSegura").value = e.respuesta_segura || "";
      $("cfgDerivarSi").value = aLista(e.derivar_si).join("\n");

      $("cfgZona").value = c.zona_horaria || "America/Lima";
      $("cfgDuracion").value = c.duracion_default_min ?? 30;
      $("cfgAnticipacion").value = c.anticipacion_min ?? 120;
      $("cfgTopeDia").value = c.tope_dia ?? 4;
      $("cfgFeriados").value = aLista(c.feriados).join(", ");
      pintarHorario(c.horario);

      criteriosOriginales = (cri.data || []).map((f) => f.id);
      pintarCriterios(cri.data || []);
      await cargarReglasModulos();

      configCargada = true;
      notaConfig(configFila ? "" : "Esta cuenta todavía no tenía configuración: al guardar se crea.");
      pintarPreguntas().catch(() => { $("pregPendientes").hidden = true; });
    } catch (err) {
      notaConfig("No se pudo cargar: " + mensajeDeError(err), "malo");
    }
  }

  // «Cómo cobras»: se ve solo en negocios que venden productos y solo si la base ya tiene la columna
  // (250-cobro.sql). Sin ella el paso se esconde y NO se manda al guardar: escribir una columna que no
  // existe rompería el guardado de toda la configuración.
  const CAMPOS_COBRO_PANTALLA = {yape: "cfgCobroYape", plin: "cfgCobroPlin", banco: "cfgCobroBanco", abono: "cfgCobroAbono", link: "cfgCobroLink", otros: "cfgCobroOtros"};
  const cobroDisponible = () => !!configFila && Object.hasOwn(configFila, "datos_cobro");

  function ponerCobro(datos) {
    const d = datos && typeof datos === "object" ? datos : {};
    for (const [clave, id] of Object.entries(CAMPOS_COBRO_PANTALLA)) $(id).value = d[clave] || "";
  }

  function leerCobro() {
    const salida = {};
    for (const [clave, id] of Object.entries(CAMPOS_COBRO_PANTALLA)) {
      const v = $(id).value.replace(/\s+/g, " ").trim();
      if (v) salida[clave] = v;
    }
    // Un link de pago que no empieza con https no es un link: se avisa en vez de guardarlo en silencio.
    if (salida.link && !/^https:\/\/\S+$/i.test(salida.link)) {
      throw new Error("El link de pago tiene que empezar con https:// y no llevar espacios. Pégalo completo o déjalo vacío.");
    }
    return salida;
  }

  // ── Cobro con Mercado Pago ─────────────────────────────────────────────────
  // Estados: «plataforma» (cobra con la cuenta de Lima Retail: la demo), «propia» (el negocio conectó la
  // suya) o ninguno (todavía no cobra por link). Los tokens nunca llegan aquí: solo el estado.
  async function llamarMercadoPago(accion) {
    const r = await fetch(cfg.url + "/functions/v1/conectar-mercadopago", {
      method: "POST",
      headers: {"content-type": "application/json", Authorization: "Bearer " + sesion.access_token},
      body: JSON.stringify({accion}),
    });
    const datos = await r.json().catch(() => ({}));
    if (!r.ok || !datos.ok) throw new Error(datos.error || "No se pudo completar la acción.");
    return datos;
  }

  // «Oferta por llevar varios modelos» (SQL 360): solo en negocios que venden y si la base ya tiene la columna.
  const comboDisponible = () => !!configFila && Object.hasOwn(configFila, "descuento_combo_pen");
  let cobroPorLink = false;   // la oferta no se ofrece mientras el link de Mercado Pago no la incluya
  function ponerCombo() {
    const ver = modoActual() === "ecommerce" && comboDisponible();
    $("bloqueCombo").hidden = !ver;
    if (!ver) return;
    const monto = Number(configFila.descuento_combo_pen) || 0;
    $("cfgComboActivo").checked = monto > 0;
    $("cfgComboMonto").value = monto > 0 ? String(monto) : "";
    $("cfgComboMin").value = String(Math.min(5, Math.max(2, Number(configFila.descuento_combo_min) || 2)));
    $("cfgComboCampos").hidden = !$("cfgComboActivo").checked;
    $("cfgComboAviso").hidden = !cobroPorLink;
  }
  $("cfgComboActivo").addEventListener("change", () => { $("cfgComboCampos").hidden = !$("cfgComboActivo").checked; });

  async function pintarCobroMp() {
    const caja = $("cobroMp");
    if (modoActual() !== "ecommerce") { caja.hidden = true; return; }
    let estado = null;
    try {
      const {data, error} = await db.rpc("lr_agente_mi_cobro_mp");
      if (!error) estado = data;
    } catch { /* sin estado: se muestra como «no conectado» */ }
    caja.hidden = false;
    const modo = estado?.modo || null;
    const activo = estado?.activo === true;
    cobroPorLink = activo;
    ponerCombo();
    $("cobroMpConectar").hidden = modo === "propia" && activo;
    $("cobroMpDesconectar").hidden = !(modo === "propia" && activo);
    $("cobroMpConectar").textContent = modo === "propia" ? "Volver a conectar mi Mercado Pago" : "Conectar mi Mercado Pago";
    $("cobroMpTexto").textContent =
      modo === "propia" && activo
        ? "Conectado. Tus clientes pagan con un link de Mercado Pago (Yape o tarjeta) y el dinero llega a tu cuenta. El pedido se confirma solo cuando el pago se acredita."
        : (modo === "plataforma" || modo === "plataforma_prueba") && activo
          ? "Estás cobrando con la cuenta de Lima Retail (modo demostración). Tus clientes pagan con un link y el pedido se confirma solo cuando el pago se acredita."
          : "Conecta tu cuenta de Mercado Pago para que el agente le pase a tu cliente un link de pago (Yape o tarjeta) y confirme el pedido apenas se acredite. Mientras tanto, el agente da los datos de abajo.";
  }

  $("cobroMpConectar").addEventListener("click", async () => {
    const nota = $("cobroMpNota");
    nota.textContent = "Un momento…";
    try {
      const datos = await llamarMercadoPago("iniciar");
      if (!datos.disponible) {
        nota.textContent = "La conexión con Mercado Pago estará disponible muy pronto. Mientras tanto, usa los datos de abajo.";
        return;
      }
      location.href = datos.url;
    } catch (e) {
      nota.textContent = e.message;
    }
  });

  $("cobroMpDesconectar").addEventListener("click", async () => {
    if (!confirm("¿Desconectar tu Mercado Pago? El agente dejará de enviar links de pago.")) return;
    const nota = $("cobroMpNota");
    try {
      await llamarMercadoPago("desconectar");
      nota.textContent = "Desconectado.";
      await pintarCobroMp();
    } catch (e) {
      nota.textContent = e.message;
    }
  });

  // La vuelta de Mercado Pago trae ?mp=ok o ?mp=error; se avisa una vez y se limpia la dirección.
  (function recogerVueltaDeMercadoPago() {
    const params = new URLSearchParams(location.search);
    const mp = params.get("mp");
    if (!mp) return;
    history.replaceState(null, "", location.pathname + location.hash);
    window.addEventListener("load", () => {
      $("cobroMpNota").textContent = mp === "ok"
        ? "Listo: tu Mercado Pago quedó conectado."
        : "No se pudo conectar tu Mercado Pago. Inténtalo de nuevo.";
    });
  })();

  function ponerPasoCobro() {
    pintarCobroMp();
    const ver = modoActual() === "ecommerce" && cobroDisponible();
    $("pasoCobroBoton").hidden = !ver;
    $("pasoProductosEnlace").hidden = modoActual() !== "ecommerce";
    if (!ver && $("pasoCobroBoton").classList.contains("activo")) verPasoConfig("identidad");
  }

  // ── Velocidad y botones, y diagnóstico ──────────────────────────────────
  // Solo para negocios que venden y solo si la base ya tiene las columnas (270 y 280).
  const velocidadDisponible = () => !!configFila && Object.hasOwn(configFila, "ventana_historial") &&
    Object.hasOwn(configFila, "umbral_lista");
  const ACCIONES_SI = ["fotos", "botones", "preguntar"];

  // Prompt por módulos (SQL 310): solo se enseña a quien administra y si la base ya tiene la columna.
  const modulosDisponible = () => !!configFila && Object.hasOwn(configFila, "prompt_por_modulos");
  function ponerInterruptorModulos() {
    const ver = soyAdmin && modoActual() === "ecommerce" && modulosDisponible();
    $("bloqueModulosAdmin").hidden = !ver;
    if (ver) $("cfgPromptModulos").checked = configFila.prompt_por_modulos === true;
  }

  // «Pedir el nombre primero» (SQL 350): solo en negocios que venden y si la base ya tiene la columna.
  const nombreDisponible = () => !!configFila && Object.hasOwn(configFila, "pedir_nombre");
  function ponerNombre() {
    const ver = modoActual() === "ecommerce" && nombreDisponible();
    $("bloqueNombre").hidden = !ver;
    if (!ver) return;
    $("cfgPedirNombre").checked = configFila.pedir_nombre === true;
    $("cfgPreguntaNombre").value = configFila.pregunta_nombre || "";
    $("cfgPreguntaNombreCaja").hidden = !$("cfgPedirNombre").checked;
  }
  $("cfgPedirNombre").addEventListener("change", () => { $("cfgPreguntaNombreCaja").hidden = !$("cfgPedirNombre").checked; });

  // «Fotos apenas se sabe la talla» (SQL 460): solo en negocios que venden y si la base ya tiene la columna.
  const fotosTallaDisponible = () => !!configFila && Object.hasOwn(configFila, "fotos_al_saber_talla");
  function ponerFotosTalla() {
    const ver = modoActual() === "ecommerce" && fotosTallaDisponible();
    $("bloqueFotosTalla").hidden = !ver;
    if (!ver) return;
    $("cfgFotosTalla").checked = configFila.fotos_al_saber_talla === true;
    $("cfgPreguntaFotos").value = configFila.pregunta_tras_fotos || "";
    $("cfgPreguntaFotosCaja").hidden = !$("cfgFotosTalla").checked;
  }
  $("cfgFotosTalla").addEventListener("change", () => { $("cfgPreguntaFotosCaja").hidden = !$("cfgFotosTalla").checked; });

  // «Formato inteligente» (SQL 430): solo en negocios que venden y si la base ya tiene las columnas.
  const formatoDisponible = () => !!configFila && Object.hasOwn(configFila, "formato_ia");
  function ponerFormatoIA() {
    const ver = modoActual() === "ecommerce" && formatoDisponible();
    $("bloqueFormatoIA").hidden = !ver;
    if (!ver) return;
    $("cfgFormatoIA").checked = configFila.formato_ia === true;
    $("cfgFormatoCriterio").value = configFila.formato_criterio || "";
    $("cfgFormatoCriterioCaja").hidden = !$("cfgFormatoIA").checked;
  }
  $("cfgFormatoIA").addEventListener("change", () => { $("cfgFormatoCriterioCaja").hidden = !$("cfgFormatoIA").checked; });

  // Ubicación de la tienda y PDF para mandar con el Formato inteligente (SQL 440). Los PDF se suben al elegirlos, a la
  // carpeta del negocio; solo quedan en la configuración al pulsar «Guardar», y los que se dejan de usar se borran después.
  const BUCKET_DOCUMENTOS = "documentos-agente";
  const TOPE_DOC = 5 * 1024 * 1024;
  const MAX_DOCS = 5;
  let docsPorBorrar = [];
  let docsGuardados = [];
  const ubiDocDisponible = () => !!configFila && Object.hasOwn(configFila, "documentos_ia");

  function docsNota(texto, malo) { const n = $("cfgDocsNota"); n.className = "suave" + (malo ? " malo" : ""); n.textContent = texto; }

  // Quita un archivo: si ya estaba guardado en la configuración se borra al guardar; si se subió hace un momento, ya.
  function soltarDoc(ruta) {
    if (!ruta) return;
    if (docsGuardados.includes(ruta)) docsPorBorrar.push(ruta);
    else db.storage.from(BUCKET_DOCUMENTOS).remove([ruta]);
  }

  function filaDoc(d) {
    const fila = nodo("div", "doc-fila");
    fila.dataset.ruta = d?.ruta || "";
    fila.dataset.archivo = d?.archivo || "";
    const nombre = nodo("input", "doc-nombre");
    nombre.type = "text"; nombre.maxLength = 80; nombre.placeholder = "Nombre. Ej.: Tabla de tallas"; nombre.value = d?.nombre || "";
    nombre.setAttribute("aria-label", "Nombre del documento");
    const cuando = nodo("input", "doc-cuando");
    cuando.type = "text"; cuando.maxLength = 160; cuando.placeholder = "Cuándo enviarlo. Ej.: Si preguntan por tallas"; cuando.value = d?.cuando || "";
    cuando.setAttribute("aria-label", "Cuándo enviar el documento");
    const estado = nodo("span", "suave pequeno doc-estado");
    const pintarEstado = () => { estado.textContent = fila.dataset.ruta ? "Archivo: " + (fila.dataset.archivo || "documento.pdf") : "Sin archivo todavía."; };
    pintarEstado();
    const elegir = nodo("input");
    elegir.type = "file"; elegir.accept = ".pdf,application/pdf";
    const subir = nodo("label", "boton pequeno doc-subir", "Subir PDF ");
    subir.append(elegir);
    elegir.addEventListener("change", async () => {
      const f = elegir.files?.[0];
      elegir.value = "";
      if (!f) return;
      if (!/\.pdf$/i.test(f.name)) { docsNota("Ese archivo no es un PDF.", true); return; }
      if (f.size > TOPE_DOC) { docsNota("El PDF pesa más de 5 MB. Comprímelo y vuelve a subirlo.", true); return; }
      if (f.size < 100) { docsNota("El archivo está vacío.", true); return; }
      docsNota("Subiendo…");
      const ruta = cuenta.tenant_id + "/docs/" + crypto.randomUUID() + ".pdf";
      const r = await db.storage.from(BUCKET_DOCUMENTOS).upload(ruta, f, {contentType: "application/pdf", upsert: false});
      if (r.error) { docsNota("No se pudo subir: " + mensajeDeError(r.error), true); return; }
      soltarDoc(fila.dataset.ruta);
      fila.dataset.ruta = ruta;
      fila.dataset.archivo = f.name.slice(0, 120);
      if (!nombre.value.trim()) nombre.value = f.name.replace(/\.pdf$/i, "").slice(0, 80);
      pintarEstado();
      docsNota("Listo. Pulsa «Guardar» para dejarlo en tu agente.");
      $("cfgDocs").dispatchEvent(new Event("input", {bubbles: true}));
    });
    const quitar = nodo("button", "boton pequeno", "Quitar");
    quitar.type = "button";
    quitar.addEventListener("click", () => {
      soltarDoc(fila.dataset.ruta);
      fila.remove();
      $("botonAnadirDoc").hidden = false;
      docsNota("");
      $("cfgDocs").dispatchEvent(new Event("input", {bubbles: true}));
    });
    const lineaArchivo = nodo("div", "doc-archivo");
    lineaArchivo.append(estado, subir, quitar);
    fila.append(nombre, cuando, lineaArchivo);
    return fila;
  }

  function ponerUbiDocs() {
    const ver = modoActual() === "ecommerce" && ubiDocDisponible();
    $("bloqueUbiDocs").hidden = !ver;
    if (!ver) return;
    $("cfgUbiNombre").value = configFila.ubicacion_nombre || "";
    $("cfgUbiDireccion").value = configFila.ubicacion_direccion || "";
    const lat = configFila.ubicacion_lat, lng = configFila.ubicacion_lng;
    $("cfgUbiCoords").value = lat != null && lng != null ? Number(lat) + ", " + Number(lng) : "";
    const docs = Array.isArray(configFila.documentos_ia) ? configFila.documentos_ia : [];
    docsGuardados = docs.map((d) => d.ruta).filter(Boolean);
    docsPorBorrar = [];
    $("cfgDocs").replaceChildren(...docs.slice(0, MAX_DOCS).map(filaDoc));
    $("botonAnadirDoc").hidden = docs.length >= MAX_DOCS;
    docsNota("");
  }
  $("botonAnadirDoc").addEventListener("click", () => {
    if ($("cfgDocs").children.length >= MAX_DOCS) return;
    const f = filaDoc(null);
    $("cfgDocs").appendChild(f);
    $("botonAnadirDoc").hidden = $("cfgDocs").children.length >= MAX_DOCS;
    f.querySelector(".doc-nombre").focus();
  });

  // «-12.046400, -77.042800» (así lo da Google Maps). Vacío = sin ubicación. Lanza si hay algo pero no son dos números válidos.
  function leerCoordenadas() {
    const texto = $("cfgUbiCoords").value.trim();
    if (!texto) return {lat: null, lng: null};
    const n = texto.match(/-?\d+(?:\.\d+)?/g) || [];
    const lat = Number(n[0]), lng = Number(n[1]);
    if (n.length !== 2 || !(lat >= -90 && lat <= 90) || !(lng >= -180 && lng <= 180)) {
      throw new Error("Las coordenadas deben ser dos números, como los da Google Maps: -12.046400, -77.042800.");
    }
    return {lat, lng};
  }

  function leerDocs() {
    const docs = [];
    for (const f of $("cfgDocs").children) {
      const nombre = f.querySelector(".doc-nombre").value.replace(/\s+/g, " ").trim().slice(0, 80);
      const cuando = f.querySelector(".doc-cuando").value.replace(/\s+/g, " ").trim().slice(0, 160);
      const ruta = f.dataset.ruta || "";
      if (!nombre && !ruta) continue;
      if (!nombre || !ruta) throw new Error("Cada documento necesita un nombre y su archivo PDF.");
      if (docs.some((d) => d.nombre.toLowerCase() === nombre.toLowerCase())) throw new Error("Dos documentos tienen el mismo nombre: «" + nombre + "».");
      docs.push({nombre, cuando, ruta, archivo: f.dataset.archivo || ""});
    }
    return docs;
  }

  function ponerVelocidad(c) {
    $("cfgUsarBotones").checked = c.usar_botones !== false;
    $("cfgUmbralLista").value = String(Math.min(6, Math.max(2, Number(c.umbral_lista) || 4)));
    $("cfgVerAmbos").checked = c.boton_ver_ambos !== false;
    const v = Math.min(12, Math.max(4, Number(c.ventana_historial) || 6));
    $("cfgVentana").value = String(v);
    $("cfgVentanaValor").textContent = String(v);
    $("cfgAccionSi").value = ACCIONES_SI.includes(c.accion_si_foto) ? c.accion_si_foto : "fotos";
    ponerEstadoVelocidad();
    ponerInterruptorModulos();
    ponerNombre();
    ponerFotosTalla();
    ponerFormatoIA();
    ponerUbiDocs();
    const ver = modoActual() === "ecommerce" && velocidadDisponible();
    $("pasoVelocidadBoton").hidden = !ver;
    $("pasoDiagnosticoBoton").hidden = !ver;
    for (const b of [$("pasoVelocidadBoton"), $("pasoDiagnosticoBoton")]) {
      if (!ver && b.classList.contains("activo")) verPasoConfig("identidad");
    }
  }

  // Sin botones automáticos, todo sale como texto: lo que depende de ellos se apaga.
  function ponerEstadoVelocidad() {
    const on = $("cfgUsarBotones").checked;
    $("cfgUmbralLista").disabled = !on;
    $("cfgVerAmbos").disabled = !on;
  }
  $("cfgUsarBotones").addEventListener("change", ponerEstadoVelocidad);
  $("cfgVentana").addEventListener("input", () => { $("cfgVentanaValor").textContent = $("cfgVentana").value; });

  function leerVelocidad() {
    const accion = $("cfgAccionSi").value;
    return {
      usar_botones: $("cfgUsarBotones").checked,
      umbral_lista: Math.min(6, Math.max(2, Number($("cfgUmbralLista").value) || 4)),
      boton_ver_ambos: $("cfgVerAmbos").checked,
      ventana_historial: Math.min(12, Math.max(4, Math.trunc(Number($("cfgVentana").value)) || 6)),
      accion_si_foto: ACCIONES_SI.includes(accion) ? accion : "fotos",
    };
  }

  // Diagnóstico: las últimas respuestas del agente con sus tiempos. Salen de la bitácora por una
  // función que solo devuelve las del negocio de quien mira y nunca el contenido de los mensajes.
  let diagFilas = [];
  let diagFiltro = "todas";
  const tiempo = (ms) => ms == null ? "—" : ms >= 1000 ? (ms / 1000).toFixed(1) + " s" : Math.round(ms) + " ms";

  // «Mejoras sugeridas»: solo Super Admin. La base lo vuelve a comprobar; aquí solo se decide si se enseña.
  const MEJORA_TIPOS = {panel: "Ajuste del panel", codigo: "Cambio de código", datos: "Falta un dato"};

  async function cargarMejoras() {
    $("diagMejoras").hidden = !soyAdmin || !cuenta;
    if (!soyAdmin || !cuenta) return;
    const tenant = cuenta.tenant_id;
    const r = await db.rpc("lr_agente_mis_mejoras", {p_tenant: tenant});
    if (cuenta?.tenant_id !== tenant) return;
    const lista = $("diagMejorasLista");
    lista.textContent = "";
    if (r.error) {
      $("diagMejorasNota").textContent = "No se pudo cargar: " + mensajeDeError(r.error);
      return;
    }
    const {ultimo, mejoras = []} = r.data || {};
    $("diagMejorasNota").textContent = !ultimo ? "Todavía no hay ningún análisis."
      : "Último análisis: " + new Date(ultimo.creado_at).toLocaleString("es-PE", {day: "2-digit", month: "short",
          hour: "2-digit", minute: "2-digit", timeZone: "America/Lima"}) + " · " + ultimo.respuestas + " respuestas · US$ " +
        Number(ultimo.costo_usd).toFixed(3) + (mejoras.length ? "" : " · sin mejoras que proponer");
    for (const m of mejoras) lista.appendChild(tarjetaMejora(m));
  }

  function tarjetaMejora(m) {
    // Plegada: se ve el título y se abre para leer el detalle y marcarla.
    const caja = nodo("details", "diag-fila diag-mejora");
    const cab = nodo("summary");
    cab.append(nodo("b", "", m.titulo), nodo("span", "etiqueta", MEJORA_TIPOS[m.tipo] || m.tipo));
    if (m.estado === "hecha") cab.appendChild(nodo("span", "etiqueta", "Hecha"));
    caja.appendChild(cab);
    for (const [rotulo, valor] of [["Problema", m.problema], ["Evidencia", m.evidencia], ["Propuesta", m.propuesta], ["Ganancia estimada", m.ganancia]]) {
      if (valor) caja.appendChild(nodo("div", "diag-desglose pequeno", rotulo + ": " + valor));
    }
    if (m.estado === "hecha") {
      caja.appendChild(nodo("div", "diag-desglose suave pequeno", m.despues_ms == null
        ? "Tiempo típico: todavía no hay respuestas nuevas para comparar."
        : "Tiempo típico: antes " + tiempo(m.antes_ms) + " · después " + tiempo(m.despues_ms)));
      return caja;
    }
    const botones = nodo("div", "diag-filtros");
    for (const [estado, rotulo] of [["hecha", "Hecha"], ["descartada", "Descartar"]]) {
      const b = nodo("button", "boton secundario", rotulo);
      b.type = "button";
      b.addEventListener("click", async () => {
        b.disabled = true;
        const r = await db.rpc("lr_agente_mejora_marcar", {p_id: m.id, p_estado: estado});
        if (r.error) {
          $("diagMejorasNota").textContent = "No se pudo guardar: " + mensajeDeError(r.error);
          b.disabled = false;
          return;
        }
        cargarMejoras();
      });
      botones.appendChild(b);
    }
    caja.appendChild(botones);
    return caja;
  }

  async function analizarAhora() {
    if (!cuenta) return;
    const boton = $("diagAnalizar");
    boton.disabled = true;
    $("diagMejorasNota").textContent = "Analizando… puede tardar un minuto.";
    try {
      const {data: {session}} = await db.auth.getSession();
      const r = await fetch(cfg.url + "/functions/v1/analizar-respuestas", {
        method: "POST",
        headers: {Authorization: "Bearer " + (session?.access_token || ""), "content-type": "application/json"},
        body: JSON.stringify({tenant_id: cuenta.tenant_id}),
      });
      const datos = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(datos.error || "No se pudo analizar (código " + r.status + ").");
      await cargarMejoras();
    } catch (e) {
      $("diagMejorasNota").textContent = e.message;
    } finally {
      boton.disabled = false;
    }
  }
  $("diagAnalizar").addEventListener("click", analizarAhora);

  async function cargarDiagnostico() {
    if (!cuenta) return;
    cargarMejoras();
    $("diagNota").textContent = "Cargando…";
    const r = await db.rpc("lr_agente_mis_respuestas", {p_tenant: cuenta.tenant_id, p_limite: 200});
    if (r.error) {
      $("diagNota").textContent = "No se pudo cargar: " + mensajeDeError(r.error);
      return;
    }
    diagFilas = Array.isArray(r.data) ? r.data : [];
    pintarDiagnostico();
  }

  // Las fases que se miden, en el orden en que ocurren, y los tramos del «previo».
  const DIAG_FASES = [["previo", "Previo (lecturas)"], ["modelo", "Modelo"], ["herramientas", "Herramientas (catálogo y fotos)"],
    ["revisor", "Revisor"], ["envio", "Envío"], ["consumo", "Registro de consumo"], ["total", "Total"]];
  const DIAG_TRAMOS = {conversacion: "abrir la conversación", config: "configuración", plan: "plan y tokens", descarga: "descargar el adjunto",
    voz: "voz a texto", adjunto: "guardar el adjunto", guardar: "guardar el mensaje", lecturas: "lecturas del negocio", modo: "modalidad",
    atajos: "atajos", audios: "notas de voz de temas", catalogo: "catálogo y cobro", historial: "historial"};

  // Promedio por fase de un grupo de respuestas (solo las que pasaron por el modelo) y cuántas salieron en 8 s o menos.
  function diagPromedios(filas) {
    const r = {n: filas.length, rapidas: filas.filter((f) => Number(f.ms?.total) <= 8000).length};
    for (const [k] of DIAG_FASES) {
      const v = filas.map((f) => Number(f.ms?.[k])).filter((x) => Number.isFinite(x));
      r[k] = v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
    }
    return r;
  }

  // Compara las 50 respuestas más nuevas con las 50 anteriores: así se ve si un cambio movió cada fase.
  function pintarDiagResumen() {
    const caja = $("diagResumen");
    caja.textContent = "";
    const modelo = diagFilas.filter((f) => f.evento === "respondido" && f.ms && Number.isFinite(Number(f.ms.total)));
    const nuevas = modelo.slice(0, 50);
    const viejas = modelo.slice(50, 100);
    if (nuevas.length < 5) {
      caja.appendChild(nodo("p", "pequeno suave", "El resumen aparece cuando haya al menos 5 respuestas con modelo."));
      return;
    }
    const a = diagPromedios(nuevas);
    const b = viejas.length >= 5 ? diagPromedios(viejas) : null;
    const tabla = nodo("table");
    tabla.appendChild(nodo("caption", "pequeno suave",
      "Promedio por fase. Compara las " + a.n + " respuestas más nuevas con las " + (b ? b.n + " anteriores" : "anteriores (todavía no hay suficientes)") + "."));
    const cab = nodo("tr");
    for (const t of ["Fase", "Últimas " + a.n, b ? "Anteriores " + b.n : "Anteriores", "Cambio"]) cab.appendChild(nodo("th", "", t));
    tabla.appendChild(nodo("thead")).appendChild(cab);
    const cuerpo = nodo("tbody");
    for (const [k, nombre] of DIAG_FASES) {
      const fila = nodo("tr");
      fila.append(nodo("td", "", nombre), nodo("td", "", tiempo(a[k])), nodo("td", "", b ? tiempo(b[k]) : "—"));
      const d = b && a[k] != null && b[k] != null ? a[k] - b[k] : null;
      fila.appendChild(nodo("td", "", d == null ? "—" : (d <= -50 ? "−" : d >= 50 ? "+" : "") + (Math.abs(d) < 50 ? "igual" : tiempo(Math.abs(d)))));
      (k === "total" ? tabla.appendChild(nodo("tfoot")) : cuerpo).appendChild(fila);
    }
    const pct = (x) => Math.round((x.rapidas / x.n) * 100) + " %";
    const rapidas = nodo("tr");
    rapidas.append(nodo("td", "", "Respuestas en 8 s o menos"), nodo("td", "", pct(a)), nodo("td", "", b ? pct(b) : "—"), nodo("td", "", ""));
    cuerpo.appendChild(rapidas);
    tabla.insertBefore(cuerpo, tabla.querySelector("tfoot"));
    caja.appendChild(tabla);
  }

  // Lo que más pesa dentro de cada fase, en una línea: «Previo: catálogo y cobro 2.1 s · lecturas del negocio 1.3 s».
  function diagDetalle(m) {
    const lineas = [];
    const tramos = Object.entries(m.previo_detalle || {}).filter(([, v]) => Number(v) >= 100).sort((x, y) => y[1] - x[1]).slice(0, 4);
    if (tramos.length) lineas.push("Previo: " + tramos.map(([k, v]) => (DIAG_TRAMOS[k] || String(k)) + " " + tiempo(v)).join(" · "));
    if (m.vueltas) lineas.push("Modelo: " + m.vueltas + (m.vueltas === 1 ? " llamada" : " llamadas") + (m.llamada_ahorrada ? " (se ahorró la segunda)" : "") + (m.reintento_corto ? " · corrección corta" : ""));
    if (Array.isArray(m.herramientas_detalle) && m.herramientas_detalle.length) {
      lineas.push("Herramientas: " + m.herramientas_detalle.map((h) => String(h.n) + " " + tiempo(h.ms)).join(" · "));
    }
    if (m.revisor_omitido) lineas.push("Revisor: se saltó (respuesta de conversación)");
    else if (m.revisor_llamadas) lineas.push("Revisor: " + m.revisor_llamadas + (m.revisor_llamadas === 1 ? " llamada" : " llamadas"));
    return lineas;
  }

  const DIAG_PAGINA = 8;
  let diagVer = DIAG_PAGINA;

  function pintarDiagnostico() {
    pintarDiagResumen();
    const caja = $("diagLista");
    caja.textContent = "";
    const filas = diagFilas.filter((f) => diagFiltro === "todas" || (f.etiquetas || []).includes(diagFiltro));
    $("diagNota").textContent = diagFilas.length
      ? filas.length + " de " + diagFilas.length + " respuestas"
      : "Todavía no hay respuestas registradas con tiempos.";
    // Solo las más nuevas a la vista: la lista completa hacía la página interminable.
    const resto = Math.max(0, filas.length - diagVer);
    $("diagVerMas").hidden = !resto;
    $("diagVerMas").textContent = "Ver más (" + resto + ")";
    for (const f of filas.slice(0, diagVer)) {
      const fila = nodo("div", "diag-fila");
      const cab = nodo("div", "diag-cab");
      const cuando = new Date(f.creado_at);
      cab.appendChild(nodo("span", "diag-cuando", cuando.toLocaleString("es-PE", {
        day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "America/Lima",
      })));
      cab.appendChild(nodo("span", "diag-cliente", "…" + String(f.wa_id || "").slice(-4)));
      const m = f.ms || {};
      cab.appendChild(nodo("b", "diag-total", tiempo(m.total)));
      for (const et of f.etiquetas || []) {
        cab.appendChild(nodo("span", "etiqueta atencion",
          et === "lenta" ? "Lenta" : "Repetición"));
      }
      fila.appendChild(cab);
      fila.appendChild(nodo("div", "diag-desglose suave pequeno",
        f.evento === "respondido"
          ? "Previo " + tiempo(m.previo) + " · Modelo " + tiempo(m.modelo) + " · Herramientas (catálogo y fotos) " +
            tiempo(m.herramientas) + " · Revisor " + tiempo(m.revisor) + " · Envío " + tiempo(m.envio) +
            (Number.isFinite(Number(m.consumo)) ? " · Registro de consumo " + tiempo(m.consumo) : "")
          : "Atajo: sin modelo ni revisor"));
      if (f.evento === "respondido") {
        for (const linea of diagDetalle(m)) fila.appendChild(nodo("div", "diag-desglose suave pequeno", linea));
      }
      if (Array.isArray(f.modulos)) {
        fila.appendChild(nodo("div", "diag-desglose suave pequeno",
          "Instrucciones: " + f.modulos.map((x) => x === "cobro" ? "cobro" : x === "catalogo" ? "catálogo" :
            String(x).startsWith("tema:") ? "tema «" + String(x).slice(5) + "»" : String(x)).join(" + ") +
          (f.prompt_chars ? " · " + Number(f.prompt_chars).toLocaleString("es-PE") + " caracteres" : "")));
      }
      caja.appendChild(fila);
    }
  }

  for (const b of document.querySelectorAll("#diagFiltros [data-diag]")) {
    b.addEventListener("click", () => {
      diagFiltro = b.dataset.diag;
      diagVer = DIAG_PAGINA;
      for (const o of document.querySelectorAll("#diagFiltros [data-diag]")) {
        const on = o === b;
        o.classList.toggle("activa", on);
        o.setAttribute("aria-pressed", String(on));
      }
      pintarDiagnostico();
    });
  }
  $("diagActualizar").addEventListener("click", cargarDiagnostico);
  $("diagVerMas").addEventListener("click", () => { diagVer += DIAG_PAGINA; pintarDiagnostico(); });

  function ponerTextoInterruptor() {
    $("cfgBotActivoTexto").textContent = $("cfgBotActivo").checked
      ? "El agente contesta solo"
      : "Apagado: las conversaciones te llegan a ti";
  }
  $("cfgBotActivo").addEventListener("change", ponerTextoInterruptor);

  function ponerTextoSeguimiento() {
    const activo = $("cfgSeguimientoActivo").checked;
    $("cfgSeguimientoTexto").textContent = activo
      ? "Activado: escribe una vez a quien deja en visto"
      : "Apagado: no se escribe a quien deja en visto";
    $("cfgSeguimientoHorasCaja").hidden = !activo;
  }
  $("cfgSeguimientoActivo").addEventListener("change", ponerTextoSeguimiento);

  $("botonAnadirCriterio").addEventListener("click", () => {
    const caja = $("cfgCriterios");
    const vacio = caja.querySelector(".criterios-vacio");
    if (vacio) vacio.remove();
    const fila = filaCriterio(null);
    caja.appendChild(fila);
    fila.querySelector("textarea").focus();
  });

  // ── Plantillas de venta por rubro ───────────────────────────────────────
  //
  // Rellenan los mismos campos de siempre —no hay un guardado aparte— con un texto que lleva
  // espacios entre [CORCHETES] para los datos del negocio. Mientras quede alguno, guardar se niega:
  // ver `guardarConfigCompleta`.
  const PLANTILLAS = window.LR_AGENTE_PLANTILLAS || [];
  const CAMPOS_PLANTILLA = {
    cfg: {servicios: "cfgNegocioServicios", tono: "cfgTono", saludo: "cfgSaludo", cita: "cfgCitaNombre",
      motivo: "cfgMotivoReunion", siempre: "cfgSiempre", nunca: "cfgNunca", derivar: "cfgDerivarSi"},
    as: {servicios: "asServicios", tono: "asTono", saludo: "asSaludo", cita: "asCitaNombre",
      motivo: "asMotivo", siempre: "asSiempre", nunca: "asNunca", derivar: "asDerivar"},
  };
  // Un espacio sin llenar es texto entre corchetes sin una sola minúscula: [NOMBRE DE TU EMPRESA].
  const ESPACIO_SIN_LLENAR = /\[[^a-záéíóúñ\]\n]{3,}\]/g;

  function espaciosSinLlenar() {
    const vistos = new Set();
    for (const id of Object.values(CAMPOS_PLANTILLA.cfg)) {
      for (const m of ($(id).value.match(ESPACIO_SIN_LLENAR) || [])) vistos.add(m);
    }
    return [...vistos];
  }

  function aplicarPlantilla(p, prefijo, caja, nota) {
    const ids = CAMPOS_PLANTILLA[prefijo];
    const ya = $(ids.servicios).value.trim();
    if (ya && !/\[[^a-záéíóúñ\]\n]{3,}\]/.test(ya) &&
        !confirm("Esto reemplaza lo que ya escribiste en «Qué vendes», «Cómo habla» y las reglas. ¿Quieres usar la plantilla?")) {
      return;
    }
    $(ids.servicios).value = p.servicios;
    $(ids.tono).value = p.tono;
    $(ids.saludo).value = p.saludo;
    $(ids.cita).value = p.cita;
    $(ids.motivo).value = p.motivo;
    $(ids.siempre).value = p.siempre.join("\n");
    $(ids.nunca).value = p.nunca.join("\n");
    $(ids.derivar).value = p.derivar.join("\n");
    for (const o of caja.children) o.classList.toggle("activa", o.dataset.clave === p.clave);
    if (nota) {
      nota.textContent = "Listo: completa lo que está entre [corchetes] con los datos de tu negocio " +
        "(nombre, horarios, ubicación, productos y precios).";
    }
  }

  function pintarPlantillas(cajaId, prefijo, notaId) {
    const caja = $(cajaId);
    caja.textContent = "";
    for (const p of PLANTILLAS) {
      const b = nodo("button", "chip", p.nombre);
      b.type = "button";
      b.title = p.descripcion;
      b.dataset.clave = p.clave;
      b.addEventListener("click", () => aplicarPlantilla(p, prefijo, caja, notaId ? $(notaId) : null));
      caja.appendChild(b);
    }
  }
  pintarPlantillas("cfgPlantillas", "cfg", "cfgPlantillaNota");

  // Lo que se guarda, leído de los campos de «Mejora tu Agente». Lo usan dos sitios —el botón
  // «Guardar» de esa zona y el final del asistente del paso 3— y por eso es una función y no el
  // cuerpo de un manejador: dos copias del guardado acabarían escribiendo cosas distintas. Lanza
  // si algo falla; quien llama decide qué decirle a la persona.
  async function guardarConfigCompleta() {
    const sinLlenar = espaciosSinLlenar();
    if (sinLlenar.length) {
      // Lo que queda entre corchetes sería lo que el agente le diría a un cliente, literal.
      throw new Error("Te faltan completar estos espacios: " + sinLlenar.join(", ") +
        ". Escribe tus datos en su lugar, o bórralos, y vuelve a guardar.");
    }
    // Las reglas por tema se validan antes de escribir nada.
    const reglasNuevas = reglasDisponible ? leerReglasModulos() : null;
    const temasNuevos = temasDisponible ? leerTemas() : null;
    const campos = {
      bot_activo: $("cfgBotActivo").checked,
      seguimiento_activo: $("cfgSeguimientoActivo").checked,
      seguimiento_horas: $("cfgSeguimientoHoras").value === "4" ? 4 : 2,
      negocio_nombre: $("cfgNegocioNombre").value.trim(),
      asesor_nombre: $("cfgAsesorNombre").value.trim(),
      negocio_servicios: $("cfgNegocioServicios").value.trim(),
      cita_nombre: $("cfgCitaNombre").value.trim(),
      motivo_reunion: $("cfgMotivoReunion").value.trim(),
      zona_horaria: $("cfgZona").value.trim() || "America/Lima",
      duracion_default_min: Number($("cfgDuracion").value) || 30,
      anticipacion_min: Number($("cfgAnticipacion").value) || 0,
      tope_dia: Number($("cfgTopeDia").value) || 4,
      feriados: comas($("cfgFeriados").value),
      horario: leerHorario(),
    };
    if (cobroDisponible()) campos.datos_cobro = leerCobro();
    // Solo si la base ya tiene las columnas (270 y 280): escribir una que no existe rompería el guardado entero.
    if (velocidadDisponible()) Object.assign(campos, leerVelocidad());
    // Solo si lo está viendo quien administra: el que no lo ve no lo cambia por accidente.
    if (!$("bloqueModulosAdmin").hidden) campos.prompt_por_modulos = $("cfgPromptModulos").checked;
    if (!$("bloqueCombo").hidden) {
      const quiere = $("cfgComboActivo").checked;
      const monto = quiere ? Number($("cfgComboMonto").value.trim().replace(",", ".")) : 0;
      if (quiere && !(monto > 0 && monto <= 99999)) throw new Error("Escribe cuántos soles se descuentan por llevar varios modelos.");
      campos.descuento_combo_pen = Math.round(monto * 100) / 100;
      campos.descuento_combo_min = Number($("cfgComboMin").value) || 2;
    }
    if (!$("bloqueFormatoIA").hidden) {
      campos.formato_ia = $("cfgFormatoIA").checked;
      campos.formato_criterio = $("cfgFormatoCriterio").value.replace(/\s+/g, " ").trim().slice(0, 600);
    }
    let docsNuevos = null;
    if (!$("bloqueUbiDocs").hidden) {
      const {lat, lng} = leerCoordenadas();
      docsNuevos = leerDocs();
      campos.ubicacion_nombre = $("cfgUbiNombre").value.replace(/\s+/g, " ").trim().slice(0, 120);
      campos.ubicacion_direccion = $("cfgUbiDireccion").value.replace(/\s+/g, " ").trim().slice(0, 300);
      campos.ubicacion_lat = lat;
      campos.ubicacion_lng = lng;
      campos.documentos_ia = docsNuevos;
    }
    if (!$("bloqueFotosTalla").hidden) {
      campos.fotos_al_saber_talla = $("cfgFotosTalla").checked;
      campos.pregunta_tras_fotos = $("cfgPreguntaFotos").value.trim() || null;
    }
    if (!$("bloqueNombre").hidden) {
      campos.pedir_nombre = $("cfgPedirNombre").checked;
      campos.pregunta_nombre = $("cfgPreguntaNombre").value.trim() || null;
    }
    // El cobro se enciende o se apaga; los demás módulos se dejan como estaban.
    if (!$("momCobroActivoCaja").hidden && modulosDisponible2()) {
      const otros = (Array.isArray(configFila.modulos_activos) ? configFila.modulos_activos : ["catalogo", "cobro", "pedido", "humano"])
        .filter((x) => x !== "cobro");
      campos.modulos_activos = $("cfgModuloCobro").checked ? [...otros, "cobro"] : otros;
    }

    // Si la fila existe se escribe por su clave primaria, que es `app_id` y la acabamos de leer.
    // Eso no es un filtro de seguridad —de eso se encarga la política— sino la dirección de la
    // fila. Si no existe, se crea con `app_id` igual al tenant: la clave es primaria y única, así
    // que el valor por omisión («lr-suite-agenda») chocaría con el del siguiente cliente.
    if (configFila) {
      const r = await db.from("lr_suite_agenda_config").update(campos)
        .eq("app_id", configFila.app_id).select().maybeSingle();
      if (r.error) throw r.error;
      configFila = r.data || configFila;
    } else {
      const r = await db.from("lr_suite_agenda_config")
        .insert({...campos, app_id: cuenta.tenant_id, tenant_id: cuenta.tenant_id})
        .select().maybeSingle();
      if (r.error) throw r.error;
      configFila = r.data;
    }

    // Los PDF que ya no se usan se borran de verdad solo ahora que la configuración quedó guardada.
    if (docsNuevos) {
      const quedan = docsNuevos.map((d) => d.ruta);
      const sobran = docsPorBorrar.filter((ruta) => !quedan.includes(ruta));
      if (sobran.length) await db.storage.from(BUCKET_DOCUMENTOS).remove(sobran);
      docsPorBorrar = [];
      docsGuardados = quedan;
    }

    const camposEst = {
      saludo: $("cfgSaludo").value.trim(),
      tono: $("cfgTono").value.trim(),
      siempre: lineas($("cfgSiempre").value),
      nunca: lineas($("cfgNunca").value),
      derivar_si: lineas($("cfgDerivarSi").value),
      respuesta_segura: $("cfgRespuestaSegura").value.trim() ||
        "Lo reviso con el equipo y te confirmo en un momento.",
    };
    if (estandaresFila) {
      const r = await db.from("lr_suite_agenda_estandares").update(camposEst)
        .eq("app_id", estandaresFila.app_id).select().maybeSingle();
      if (r.error) throw r.error;
      estandaresFila = r.data || estandaresFila;
    } else {
      const r = await db.from("lr_suite_agenda_estandares")
        .insert({...camposEst, app_id: cuenta.tenant_id, tenant_id: cuenta.tenant_id})
        .select().maybeSingle();
      if (r.error) throw r.error;
      estandaresFila = r.data;
    }

    await guardarCriterios();
    if (reglasNuevas && audiosMomentosDisponible) await guardarAudiosMomentos();
    if (reglasNuevas) await guardarReglasModulos(reglasNuevas);
    if (temasNuevos) await guardarTemas(temasNuevos);
  }

  $("formConfig").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (!cuenta) return notaConfig("Tu cuenta todavía no está activada.", "malo");

    $("botonGuardarConfig").disabled = true;
    notaConfig("Guardando…");
    try {
      await guardarConfigCompleta();
      notaConfig("Guardado.", "bueno");
      formSinGuardar = false;
      $("avisoCambios").hidden = true;
    } catch (err) {
      notaConfig("No se pudo guardar: " + mensajeDeError(err), "malo");
    } finally {
      $("botonGuardarConfig").disabled = false;
    }
  });

  // Los criterios son filas sueltas, así que hay tres cosas que hacer y las tres importan: las que
  // se quitaron de la pantalla se borran, las que ya existían se actualizan y las nuevas se
  // insertan. Lo que no se puede es borrar todo y volver a insertar: si fallara a mitad, el cliente
  // se quedaría sin sus respuestas y el agente empezaría a improvisarlas.
  // ── Reglas por tema ─────────────────────────────────────────────────────
  // «Siempre» y «nunca» por momento del agente (SQL 320). Solo los momentos que el agente carga hoy:
  // venta y cobro. Sin la tabla (SQL sin correr) el paso se esconde y no se guarda nada.
  const MOMENTOS = [
    {clave: "catalogo", pref: "momCatalogo", nombre: "Productos y venta",
      audio: "Tu agente manda este audio después de la primera respuesta en que muestra productos, una sola vez por conversación."},
    {clave: "cobro", pref: "momCobro", nombre: "Cobro y pago",
      audio: "Cuando el cliente pregunta cómo pagar o por los medios de pago, tu agente le manda este audio antes de contestar, una sola vez por conversación."},
  ];
  // Notas de voz de estos dos momentos (SQL 410). Sin la tabla, el bloque de audio no aparece.
  let audiosMomentosDisponible = false;
  const TOPE_REGLAS = 10;

  // Etiquetas pequeñas en la cabecera de cada tarjeta plegada: se ve de un vistazo qué tiene cada una.
  const etiquetaMini = (texto, tono) => nodo("span", "mom-chip" + (tono ? " " + tono : ""), texto);
  const cuantas = (n, uno, varios) => n + " " + (n === 1 ? uno : varios);
  function ponerChips(contenedor, lista) {
    contenedor.replaceChildren(...lista.map(([t, tono]) => {
      const chip = etiquetaMini(t, tono);
      // El chip de audio lleva directo a su bloque (abre la tarjeta si está cerrada).
      if (/audio$/.test(t)) {
        chip.classList.add("mom-chip-audio");
        chip.setAttribute("role", "button");
        chip.tabIndex = 0;
        chip.title = "Ir a la respuesta en audio";
      }
      return chip;
    }));
  }
  function irAlAudio(chip) {
    const tarjeta = chip.closest("details");
    if (!tarjeta) return;
    tarjeta.open = true;
    tarjeta.querySelector(".tema-audio")?.scrollIntoView({block: "center", behavior: "smooth"});
  }
  document.addEventListener("click", (ev) => {
    const chip = ev.target.closest?.(".mom-chip-audio");
    if (!chip) return;
    ev.preventDefault();
    irAlAudio(chip);
  });
  document.addEventListener("keydown", (ev) => {
    if ((ev.key === "Enter" || ev.key === " ") && ev.target.classList?.contains("mom-chip-audio")) { ev.preventDefault(); irAlAudio(ev.target); }
  });

  const LISTAS_DE_REGLAS = ["cfgSiempre", "cfgNunca", "cfgDerivarSi"];

  // Una casilla por regla, con «Quitar» y «+ Añadir regla»: el dueño ve que puede sumar más y no tiene que
  // saber que se separan con un salto de línea. Cada lista es un div que emite «input» al cambiar, así
  // que quien contaba lo escrito en un textarea sigue escuchando lo mismo.
  function montarReglas(cont, items) {
    cont.textContent = "";
    const filas = nodo("div", "reglas-filas");
    const anadir = nodo("button", "boton pequeno reglas-anadir", "+ Añadir regla");
    anadir.type = "button";
    const avisar = () => cont.dispatchEvent(new Event("input", {bubbles: true}));
    const nueva = (texto) => {
      const fila = nodo("div", "regla-fila");
      const campo = nodo("input");
      campo.type = "text";
      campo.maxLength = 300;
      campo.placeholder = cont.dataset.ejemplo || "";
      campo.value = texto || "";
      // Enter en una regla ya escrita abre la siguiente casilla, sin buscar el botón.
      campo.addEventListener("keydown", (e) => {
        if (e.key !== "Enter") return;
        e.preventDefault();
        if (campo.value.trim() && !anadir.hidden) anadir.click();
      });
      const quitar = nodo("button", "boton pequeno", "Quitar");
      quitar.type = "button";
      quitar.setAttribute("aria-label", "Quitar esta regla");
      quitar.addEventListener("click", () => {
        fila.remove();
        if (!filas.children.length) nueva("");
        avisar();
      });
      fila.append(campo, quitar);
      filas.appendChild(fila);
      // El botón de IA va dentro de la fila (se quita con ella) y debajo de la casilla: la fila admite salto de línea.
      const tema = cont.closest(".tema");
      const momento = MOMENTOS.find((m) => cont.id.startsWith(m.pref));
      const siempre = cont.classList.contains("tema-siempre") || /Siempre$/.test(cont.id);
      adjuntarBotonIA(campo, {
        campo: cont.dataset.campoIa || (siempre ? "regla_siempre" : "regla_nunca"),
        despuesDe: quitar,
        contexto: () => tema
          ? "Tema: " + (tema.querySelector(".tema-nombre")?.value.trim() || "(sin nombre)")
            + ". El cliente lo activa con estas palabras: " + (tema.querySelector(".tema-palabras")?.value.trim() || "(sin definir)") + "."
          : "Momento del agente: " + (momento?.nombre || "general") + ".",
      });
      return campo;
    };
    anadir.addEventListener("click", () => { const c = nueva(""); avisar(); c.focus(); });
    cont.append(filas, anadir);
    for (const t of items || []) nueva(t);
    if (!filas.children.length) nueva("");
  }
  const reglasDe = (cont) => [...cont.querySelectorAll(".regla-fila input")].map((i) => i.value.trim()).filter(Boolean);
  // Con 10 casillas en el bloque ya no cabe otra: se esconde el «+ Añadir regla» de las dos listas.
  function toparAnadir(caja) {
    const lleno = caja.querySelectorAll(".regla-fila").length >= TOPE_REGLAS;
    for (const b of caja.querySelectorAll(".reglas-anadir")) b.hidden = lleno;
  }
  let reglasDisponible = false;
  let reglasFilas = [];

  const modulosDisponible2 = () => !!configFila && Object.hasOwn(configFila, "modulos_activos");

  // ── Temas propios (SQL 330) ─────────────────────────────────────────────
  const TOPE_TEMAS = 5;
  let temasDisponible = false;
  let temasOriginales = [];

  // Nota de voz por tema (SQL 370): el archivo se sube al elegirlo, a una carpeta del negocio. Solo
  // se guarda en el tema al pulsar «Guardar»; los archivos que dejan de usarse se borran después.
  const BUCKET_AUDIOS = "audios-agente";
  const TOPE_AUDIO = 4 * 1024 * 1024;
  const AUDIO_POR_EXTENSION = {opus: "audio/ogg", ogg: "audio/ogg", m4a: "audio/mp4", mp3: "audio/mpeg", aac: "audio/aac", amr: "audio/amr"};
  let audiosDisponible = false;
  let audiosPorBorrar = [];
  const extensionDe = (nombre) => (String(nombre).split(".").pop() || "").toLowerCase();

  // El audio cambió: se actualizan las etiquetas de la cabecera de su tarjeta (tema o momento fijo).
  function avisarAudio(caja) {
    if (!document.contains(caja)) return;
    if (caja.dataset.momento) ponerCuentaMomentos(); else ponerCuentaTemas();
  }

  // `dentro`: el bloque de audio, cuando todavía no se ha puesto dentro de la tarjeta (al armarla).
  async function ponerReproductor(caja, dentro) {
    const raiz = dentro || caja;
    const zona = raiz.querySelector(".tema-audio-estado");
    const ruta = caja.dataset.audioRuta || "";
    zona.textContent = "";
    raiz.querySelector(".tema-audio-quitar").hidden = !ruta;
    if (!ruta) {
      // Sin audio no se escribe nada: la etiqueta «Sin audio» de la tarjeta y el texto de arriba ya lo dicen.
      avisarAudio(caja);
      return;
    }
    zona.appendChild(nodo("span", "suave pequeno", "Audio activo: " + (caja.dataset.audioNombre || "Nota de voz") + " "));
    avisarAudio(caja);
    const {data} = await db.storage.from(BUCKET_AUDIOS).createSignedUrl(ruta, 3600);
    if (data?.signedUrl && caja.dataset.audioRuta === ruta) {
      const a = nodo("audio");
      a.controls = true;
      a.preload = "none";
      a.src = data.signedUrl;
      zona.appendChild(a);
    }
  }

  // Grabar desde el navegador. Chrome y Edge graban WebM, que WhatsApp no acepta: se pasa a Ogg con Opus
  // en el propio navegador (nota-de-voz.js), sin recodificar. Firefox ya graba Ogg y Safari, M4A.
  const TOPE_GRABACION_S = 120;
  function formatoDeGrabacion() {
    if (typeof MediaRecorder === "undefined" || !navigator.mediaDevices?.getUserMedia) return null;
    return ["audio/ogg;codecs=opus", "audio/webm;codecs=opus", "audio/mp4"].find((t) => MediaRecorder.isTypeSupported(t)) || null;
  }

  // Sube el audio (archivo elegido o grabación) y lo deja en el tema; se guarda con «Guardar».
  async function subirAudio(caja, nota, cuerpo, mime, extension, nombre) {
    if (cuerpo.size > TOPE_AUDIO) { nota.textContent = "El audio pesa más de 4 MB. Graba uno más corto."; return; }
    nota.textContent = "Subiendo…";
    const ruta = cuenta.tenant_id + "/" + (caja.dataset.carpeta || "temas") + "/" + crypto.randomUUID() + "." + extension;
    const r = await db.storage.from(BUCKET_AUDIOS).upload(ruta, cuerpo, {contentType: mime, upsert: false});
    if (r.error) { nota.textContent = "No se pudo subir: " + mensajeDeError(r.error); return; }
    soltarAudioSinGuardar(caja);
    caja.dataset.audioRuta = ruta;
    caja.dataset.audioNombre = String(nombre).slice(0, 120);
    nota.textContent = "Listo. Pulsa «Guardar» para dejarla en este tema.";
    ponerReproductor(caja);
  }

  // `texto`: la frase de cuándo se envía (cambia entre un tema y un momento fijo).
  function filaAudio(caja, t, texto) {
    caja.dataset.audioRuta = t?.audio_ruta || "";
    caja.dataset.audioNombre = t?.audio_nombre || "";
    caja.dataset.audioOriginal = t?.audio_ruta || "";
    const bloque = nodo("div", "campo-ancho tema-audio");
    bloque.appendChild(nodo("span", "regla-rotulo", "Respuesta en audio (opcional)"));
    bloque.appendChild(nodo("small", "suave", (texto || "Cuando el cliente use una de las palabras de este tema, tu agente le manda este audio, una sola vez por conversación.") +
      " Sin audio, solo contesta con texto."));
    const estado = nodo("div", "tema-audio-estado");
    const elegir = nodo("input");
    elegir.type = "file";
    elegir.accept = ".opus,.ogg,.m4a,.mp3,.aac,.amr,audio/*";
    elegir.className = "tema-audio-archivo";
    const subir = nodo("label", "boton pequeno tema-audio-subir", "Subir archivo");
    subir.title = "Formatos: .opus, .ogg, .m4a, .mp3, .aac o .amr, hasta 4 MB";
    subir.prepend(iconoSvg(["M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4", "M17 8l-5-5-5 5", "M12 3v12"], 16));
    subir.append(elegir);
    const quitar = nodo("button", "boton pequeno tema-audio-quitar", "Quitar el audio");
    quitar.type = "button";
    quitar.addEventListener("click", () => {
      soltarAudioSinGuardar(caja);
      caja.dataset.audioRuta = "";
      caja.dataset.audioNombre = "";
      ponerReproductor(caja);
    });
    const nota = nodo("small", "suave tema-audio-nota");
    nota.setAttribute("role", "status");
    const grabar = nodo("button", "boton pequeno tema-audio-grabar", "Grabar nota de voz");
    grabar.type = "button";
    grabar.title = "Graba con el micrófono (hasta 2 minutos)";
    grabar.prepend(iconoSvg(["M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z", "M19 10v2a7 7 0 0 1-14 0v-2", "M12 19v3"], 16));
    grabar.hidden = !formatoDeGrabacion();
    const detener = nodo("button", "boton pequeno primario", "Detener y usar");
    detener.type = "button";
    const descartar = nodo("button", "boton pequeno", "Descartar");
    descartar.type = "button";
    const reloj = nodo("span", "suave pequeno tema-audio-reloj");
    for (const b of [detener, descartar, reloj]) b.hidden = true;
    let grabadora = null;
    let descartada = false;
    const mostrarGrabando = (si) => {
      grabar.hidden = si || !formatoDeGrabacion();
      subir.hidden = si;
      for (const b of [detener, descartar, reloj]) b.hidden = !si;
    };
    grabar.addEventListener("click", async () => {
      nota.textContent = "";
      const formato = formatoDeGrabacion();
      let flujo;
      try {
        flujo = await abrirMicrofono();
      } catch (e) {
        nota.textContent = "No pude usar el micrófono. Permítelo en el candado de la barra de direcciones y vuelve a intentar.";
        return;
      }
      const trozos = [];
      descartada = false;
      grabadora = new MediaRecorder(flujo, {mimeType: formato, audioBitsPerSecond: 32000});
      grabadora.ondataavailable = (e) => { if (e.data.size) trozos.push(e.data); };
      const inicio = Date.now();
      const reloj1 = setInterval(() => {
        const s = Math.floor((Date.now() - inicio) / 1000);
        reloj.textContent = "Grabando… " + Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
        if (s >= TOPE_GRABACION_S) grabadora.stop();
      }, 250);
      grabadora.onstop = async () => {
        clearInterval(reloj1);
        for (const p of flujo.getTracks()) p.stop();
        mostrarGrabando(false);
        if (descartada) { nota.textContent = "Grabación descartada."; return; }
        try {
          const crudo = new Uint8Array(await new Blob(trozos).arrayBuffer());
          if (crudo.length < 1000) { nota.textContent = "Se grabó muy poco. Mantén pulsado un par de segundos más."; return; }
          let bytes = crudo, mime = "audio/ogg", extension = "ogg";
          if (formato.startsWith("audio/webm")) {
            if (!window.NotaDeVoz) throw new Error("falta nota-de-voz.js");
            bytes = window.NotaDeVoz.webmAOgg(crudo).bytes;
          } else if (formato.startsWith("audio/mp4")) {
            mime = "audio/mp4"; extension = "m4a";
          }
          const hora = new Date().toLocaleTimeString("es-PE", {hour: "2-digit", minute: "2-digit"});
          await subirAudio(caja, nota, new Blob([bytes], {type: mime}), mime, extension, "Nota grabada " + hora);
        } catch (e) {
          nota.textContent = "No se pudo preparar la grabación: " + (e?.message || e);
        }
      };
      grabadora.start();
      mostrarGrabando(true);
    });
    detener.addEventListener("click", () => grabadora?.state === "recording" && grabadora.stop());
    descartar.addEventListener("click", () => { descartada = true; if (grabadora?.state === "recording") grabadora.stop(); });
    elegir.addEventListener("change", async () => {
      const f = elegir.files?.[0];
      elegir.value = "";
      if (!f) return;
      const mime = AUDIO_POR_EXTENSION[extensionDe(f.name)];
      if (!mime) { nota.textContent = "Ese formato no sirve. Usa .opus, .ogg, .m4a, .mp3, .aac o .amr."; return; }
      if (f.size > TOPE_AUDIO) { nota.textContent = "El audio pesa más de 4 MB. Graba uno más corto."; return; }
      if (f.size < 1000) { nota.textContent = "El archivo está vacío o casi vacío."; return; }
      await subirAudio(caja, nota, f, mime, extensionDe(f.name), f.name);
    });
    const acciones = nodo("div", "tema-audio-acciones");
    acciones.append(grabar, subir, detener, descartar, reloj, quitar);
    bloque.append(estado, acciones, nota);
    ponerReproductor(caja, bloque);
    return bloque;
  }

  // Lo que se subió en esta sesión y se cambió antes de guardar se borra de inmediato; el archivo que
  // ya estaba guardado en el tema se borra solo cuando el guardado sale bien.
  function soltarAudioSinGuardar(caja) {
    const actual = caja.dataset.audioRuta || "";
    if (!actual) return;
    if (actual === caja.dataset.audioOriginal) audiosPorBorrar.push(actual);
    else db.storage.from(BUCKET_AUDIOS).remove([actual]);
  }

  function filaTema(t) {
    const caja = nodo("details", "momento tema");
    caja.open = !t?.id;
    if (t?.id) caja.dataset.id = String(t.id);
    const campo = (clase, titulo, el) => {
      const l = nodo("label", "campo-ancho", titulo);
      el.classList.add(clase);
      l.appendChild(el);
      return l;
    };
    const nombre = nodo("input");
    nombre.type = "text";
    nombre.maxLength = 40;
    nombre.placeholder = "Ej.: Garantía y cambios";
    nombre.value = t?.nombre || "";
    const palabras = nodo("input");
    palabras.type = "text";
    palabras.placeholder = "Ej.: garantía, cambio, devolución";
    palabras.value = (t?.palabras || []).join(", ");
    const lista = (clase, titulo, ejemplo, items) => {
      const g = nodo("div", "campo-ancho regla-grupo");
      const c = nodo("div", "reglas " + clase);
      c.dataset.ejemplo = ejemplo;
      montarReglas(c, items);
      c.addEventListener("input", ponerCuentaTemas);
      g.append(nodo("span", "regla-rotulo", titulo), c);
      return g;
    };
    const quitar = nodo("button", "boton pequeno", "Quitar este tema");
    quitar.type = "button";
    quitar.addEventListener("click", () => {
      if (caja.dataset.audioRuta) soltarAudioSinGuardar(caja);
      if (caja.dataset.audioOriginal && caja.dataset.audioOriginal !== caja.dataset.audioRuta) audiosPorBorrar.push(caja.dataset.audioOriginal);
      caja.remove();
      ponerCuentaTemas();
    });
    nombre.addEventListener("input", ponerCuentaTemas);
    palabras.addEventListener("input", ponerCuentaTemas);
    const cabeza = nodo("summary", "momento-cabeza");
    cabeza.append(nodo("h3", "tema-titulo"), nodo("span", "momento-chips tema-chips"));
    const par = nodo("div", "campos reglas-par");
    par.append(
      lista("tema-siempre", "Siempre", "Ej.: Explica que la garantía es de 30 días.", t?.siempre),
      lista("tema-nunca", "Nunca", "Ej.: No prometas devolver el dinero.", t?.nunca));
    const cuerpo = nodo("div", "momento-cuerpo");
    cuerpo.append(
      campo("tema-nombre", "Nombre del tema", nombre),
      campo("tema-palabras", "Cuándo se usa: palabras del cliente, separadas por comas", palabras),
      par,
      ...(audiosDisponible ? [filaAudio(caja, t)] : []),
      nodo("small", "suave tema-cuenta"),
      quitar);
    caja.append(cabeza, cuerpo);
    // «Sugerir con IA» para las palabras que activan el tema: parte del nombre y de las reglas que ya tiene.
    adjuntarBotonIA(palabras, {
      campo: "tema_palabras",
      contexto: () => "Tema: " + (nombre.value.trim() || "(sin nombre)") + ". Reglas del tema: "
        + [...reglasDe(caja.querySelector(".tema-siempre")), ...reglasDe(caja.querySelector(".tema-nunca"))].join(" | ").slice(0, 250),
    });
    return caja;
  }

  function ponerCuentaTemas() {
    const cajas = [...$("cfgTemas").querySelectorAll(".tema")];
    for (const c of cajas) {
      const usadas = reglasDe(c.querySelector(".tema-siempre")).length + reglasDe(c.querySelector(".tema-nunca")).length;
      toparAnadir(c);
      const cuenta = c.querySelector(".tema-cuenta");
      cuenta.textContent = usadas + " de " + TOPE_REGLAS + " reglas usadas";
      cuenta.classList.toggle("malo", usadas > TOPE_REGLAS);
      const palabrasN = c.querySelector(".tema-palabras").value.split(",").filter((x) => x.trim()).length;
      c.querySelector(".tema-titulo").textContent = c.querySelector(".tema-nombre").value.trim() || "Tema nuevo";
      const chips = [[usadas ? cuantas(usadas, "regla", "reglas") : "Sin reglas", usadas ? "" : "gris"]];
      if (palabrasN) chips.push([cuantas(palabrasN, "palabra", "palabras") + " que lo activan", "gris"]);
      if (c.querySelector(".tema-audio")) chips.push(c.dataset.audioRuta ? ["Con audio", "verde"] : ["Sin audio", "gris"]);
      ponerChips(c.querySelector(".tema-chips"), chips);
    }
    $("botonAnadirTema").hidden = cajas.length >= TOPE_TEMAS;
    $("plantillasTema").hidden = cajas.length >= TOPE_TEMAS;
    $("temasNota").textContent = cajas.length ? cajas.length + " de " + TOPE_TEMAS + " temas" : "";
  }

  function anadirTema(base) {
    const fila = filaTema(base || null);
    $("cfgTemas").appendChild(fila);
    ponerCuentaTemas();
    fila.querySelector("input").focus();
    fila.scrollIntoView({block: "nearest", behavior: "smooth"});
  }
  $("botonAnadirTema").addEventListener("click", () => anadirTema(null));
  // «Sugerir temas con IA»: le pide al Asistente (que ya reparte en temas) que revise lo que hay y proponga los que
  // faltan. Es una propuesta: nada se guarda hasta que el dueño pulsa «Aplicar cambios».
  $("botonSugerirTemas").addEventListener("click", () => {
    $("bloqueAsistenteConfig").scrollIntoView({behavior: "smooth", block: "start"});
    if (acOcupado) return;
    $("acTexto").value = "Revisa mis reglas por tema y mis listas de Siempre y Nunca, y propón los temas que me falten (hasta completar 5), "
      + "cada uno con sus palabras y sus reglas. Pasa a cada tema lo que le corresponda de Siempre y Nunca.";
    $("acForm").requestSubmit();
  });

  // Puntos de partida genéricos: se pueden cambiar por completo antes de guardar.
  const PLANTILLAS_TEMA = [
    {nombre: "Garantía y cambios", palabras: ["garantía", "cambio", "devolución"],
      siempre: ["Explica con claridad cuánto dura la garantía y qué cubre."], nunca: ["No prometas devolver el dinero."]},
    {nombre: "Delivery y envíos", palabras: ["delivery", "envío", "despacho"],
      siempre: ["Pregunta el distrito antes de dar plazos o costos de envío."], nunca: ["No prometas una hora exacta de entrega."]},
    {nombre: "Horarios y ubicación", palabras: ["horario", "dirección", "ubicación"],
      siempre: ["Indica el horario y la dirección de atención."], nunca: ["No confirmes visitas fuera del horario."]},
    {nombre: "Tallas y medidas", palabras: ["talla", "medida", "probar"],
      siempre: ["Si el cliente duda de su talla, pídele sus medidas o invítalo a probarse."], nunca: ["No asegures que una talla le queda bien sin sus medidas."]},
    {nombre: "Colores y opciones", palabras: ["color", "oscur", "claro"],
      siempre: ["Si no hay el color que pide en su talla, ofrece el más cercano que sí hay."], nunca: ["No digas solo «no hay»: ofrece otra opción."]},
    {nombre: "Marcas que no vendes", palabras: ["marca"],
      siempre: ["Si piden una marca que no vendes, ofrece las marcas que sí tienes."], nunca: ["No nombres marcas que no trabajas."]},
  ];
  for (const p of PLANTILLAS_TEMA) {
    const b = nodo("button", "boton pequeno", "+ " + p.nombre);
    b.type = "button";
    b.addEventListener("click", () => anadirTema(p));
    $("plantillasTema").appendChild(b);
  }

  async function cargarTemas() {
    let r = await db.from("lr_agente_temas").select("id, nombre, palabras, siempre, nunca, orden, audio_ruta, audio_nombre")
      .order("orden").order("creado_at");
    audiosDisponible = !r.error;
    if (r.error) {
      // Sin el SQL 370 la tabla no tiene las columnas de audio: el panel funciona igual que antes.
      r = await db.from("lr_agente_temas").select("id, nombre, palabras, siempre, nunca, orden")
        .order("orden").order("creado_at");
    }
    audiosPorBorrar = [];
    temasDisponible = !r.error;
    const filas = r.error ? [] : (r.data || []);
    temasOriginales = filas.map((f) => f.id);
    $("cfgTemas").textContent = "";
    for (const f of filas) $("cfgTemas").appendChild(filaTema(f));
    $("zonaTemas").hidden = !temasDisponible;
    ponerCuentaTemas();
  }

  // Lee y valida lo escrito, sin guardar nada. Un tema totalmente vacío se ignora.
  function leerTemas() {
    const salida = [];
    for (const c of $("cfgTemas").querySelectorAll(".tema")) {
      const nombre = c.querySelector(".tema-nombre").value.trim();
      const palabras = [...new Set(c.querySelector(".tema-palabras").value.split(",").map((x) => x.trim()).filter(Boolean))];
      const siempre = [...new Set(reglasDe(c.querySelector(".tema-siempre")))];
      const nunca = [...new Set(reglasDe(c.querySelector(".tema-nunca")))];
      if (!nombre && !palabras.length && !siempre.length && !nunca.length) continue;
      const de = nombre ? "«" + nombre + "»" : "un tema sin nombre";
      if (nombre.length < 3 || nombre.length > 40) throw new Error("El nombre de cada tema debe tener entre 3 y 40 letras (" + de + ").");
      if (!palabras.length || palabras.length > 10) throw new Error("En " + de + " escribe de 1 a 10 palabras que lo activen, separadas por comas.");
      if (palabras.some((p) => p.length < 3 || p.length > 30)) throw new Error("En " + de + " cada palabra que lo activa debe tener entre 3 y 30 letras.");
      if (!siempre.length && !nunca.length) throw new Error("En " + de + " escribe al menos una regla.");
      if (siempre.length + nunca.length > TOPE_REGLAS) throw new Error("En " + de + " tienes " + (siempre.length + nunca.length) + " reglas y el máximo son " + TOPE_REGLAS + ".");
      if ([...siempre, ...nunca].some((x) => x.length < 3 || x.length > 300)) throw new Error("En " + de + " cada regla debe tener entre 3 y 300 letras.");
      salida.push({id: c.dataset.id || null, nombre, palabras, siempre, nunca,
        audio_ruta: c.dataset.audioRuta || null, audio_nombre: c.dataset.audioRuta ? (c.dataset.audioNombre || null) : null});
    }
    if (salida.length > TOPE_TEMAS) throw new Error("Tienes " + salida.length + " temas y el máximo son " + TOPE_TEMAS + ".");
    return salida;
  }

  // Actualiza los que ya existían, inserta los nuevos y borra los que quitaste. Borra primero para no
  // chocar con el tope de 5 al cambiar unos por otros.
  async function guardarTemas(temas) {
    const vivos = temas.filter((t) => t.id).map((t) => t.id);
    const borrar = temasOriginales.filter((id) => !vivos.includes(id));
    if (borrar.length) {
      const r = await db.from("lr_agente_temas").delete().in("id", borrar);
      if (r.error) throw r.error;
    }
    let orden = 0;
    for (const t of temas) {
      const datos = {nombre: t.nombre, palabras: t.palabras, siempre: t.siempre, nunca: t.nunca, orden: orden++};
      if (audiosDisponible) { datos.audio_ruta = t.audio_ruta; datos.audio_nombre = t.audio_nombre; }
      const r = t.id
        ? await db.from("lr_agente_temas").update(datos).eq("id", t.id)
        : await db.from("lr_agente_temas").insert({...datos, tenant_id: cuenta.tenant_id});
      if (r.error) throw r.error;
    }
    const sobran = audiosPorBorrar.filter((ruta) => !temas.some((t) => t.audio_ruta === ruta));
    if (sobran.length) await db.storage.from(BUCKET_AUDIOS).remove(sobran);
    await cargarTemas();
  }

  async function cargarReglasModulos() {
    const r = await db.from("lr_agente_modulos_reglas").select("id, modulo, tipo, texto, orden")
      .order("orden").order("creado_at");
    reglasDisponible = !r.error;
    reglasFilas = r.error ? [] : (r.data || []);
    for (const m of MOMENTOS) {
      for (const tipo of ["siempre", "nunca"]) {
        montarReglas($(m.pref + (tipo === "siempre" ? "Siempre" : "Nunca")),
          reglasFilas.filter((f) => f.modulo === m.clave && f.tipo === tipo).map((f) => f.texto));
      }
    }
    const ra = await db.from("lr_agente_momentos_audios").select("momento, audio_ruta, audio_nombre");
    audiosMomentosDisponible = !ra.error;
    for (const m of MOMENTOS) {
      const tarjeta = $(m.pref + "Chips").closest("details");
      tarjeta.querySelector(".tema-audio")?.remove();
      tarjeta.dataset.momento = m.clave;
      tarjeta.dataset.carpeta = "momentos";
      tarjeta.dataset.audioRuta = "";
      if (!audiosMomentosDisponible) continue;
      const fila = (ra.data || []).find((f) => f.momento === m.clave);
      tarjeta.querySelector(".momento-cuerpo").insertBefore(filaAudio(tarjeta, fila, m.audio), $(m.pref + "Cuenta"));
    }
    const activos = modulosDisponible2() && Array.isArray(configFila.modulos_activos) ? configFila.modulos_activos : null;
    $("momCobroActivoCaja").hidden = !(activos && reglasDisponible);
    $("cfgModuloCobro").checked = !activos || activos.includes("cobro");
    ponerCuentaMomentos();
    await cargarTemas();
    $("pasoMomentosBoton").hidden = !(modoActual() === "ecommerce" && (reglasDisponible || temasDisponible));
    if (pasoActualConfig() === "instrucciones") verPasoConfig("instrucciones");
  }

  function ponerCuentaMomentos() {
    $("momCobroAviso").hidden = $("momCobroActivoCaja").hidden || $("cfgModuloCobro").checked;
    for (const m of MOMENTOS) {
      const usadas = reglasDe($(m.pref + "Siempre")).length + reglasDe($(m.pref + "Nunca")).length;
      toparAnadir($(m.pref + "Siempre").closest(".momento"));
      const c = $(m.pref + "Cuenta");
      c.textContent = usadas + " de " + TOPE_REGLAS + " reglas usadas";
      c.classList.toggle("malo", usadas > TOPE_REGLAS);
      const chips = [[usadas ? cuantas(usadas, "regla", "reglas") : "Sin reglas", usadas ? "" : "gris"]];
      if (m.clave === "cobro" && !$("momCobroActivoCaja").hidden && !$("cfgModuloCobro").checked) chips.push(["Apagado", "malo"]);
      const tarjeta = $(m.pref + "Chips").closest("details");
      if (tarjeta.querySelector(".tema-audio")) chips.push(tarjeta.dataset.audioRuta ? ["Con audio", "verde"] : ["Sin audio", "gris"]);
      ponerChips($(m.pref + "Chips"), chips);
    }
  }
  for (const m of MOMENTOS) {
    for (const sufijo of ["Siempre", "Nunca"]) {
      montarReglas($(m.pref + sufijo), []);
      $(m.pref + sufijo).addEventListener("input", ponerCuentaMomentos);
    }
  }
  $("cfgModuloCobro").addEventListener("change", ponerCuentaMomentos);

  // Lee y valida lo escrito, sin guardar nada: así un error se ve antes de tocar la base.
  function leerReglasModulos() {
    const salida = [];
    for (const m of MOMENTOS) {
      let total = 0;
      for (const tipo of ["siempre", "nunca"]) {
        const vistas = new Set();
        reglasDe($(m.pref + (tipo === "siempre" ? "Siempre" : "Nunca"))).forEach((texto) => {
          if (texto.length < 3 || texto.length > 300) {
            throw new Error("En «" + m.nombre + "», cada regla debe tener entre 3 y 300 letras.");
          }
          if (vistas.has(texto)) return;
          vistas.add(texto);
          total += 1;
          salida.push({modulo: m.clave, tipo, texto, orden: vistas.size - 1});
        });
      }
      if (total > TOPE_REGLAS) {
        throw new Error("En «" + m.nombre + "» tienes " + total + " reglas y el máximo son " + TOPE_REGLAS + ".");
      }
    }
    return salida;
  }

  // El audio de cada momento: se guarda o se borra la fila y después se borran los archivos que ya no sirven.
  // Va antes de guardar las reglas, porque guardar las reglas vuelve a cargar y a pintar estas tarjetas.
  async function guardarAudiosMomentos() {
    for (const m of MOMENTOS) {
      const tarjeta = $(m.pref + "Chips").closest("details");
      const ruta = tarjeta.dataset.audioRuta || "";
      const r = ruta
        ? await db.from("lr_agente_momentos_audios").upsert(
          {tenant_id: cuenta.tenant_id, momento: m.clave, audio_ruta: ruta, audio_nombre: tarjeta.dataset.audioNombre || null},
          {onConflict: "tenant_id,momento"})
        : await db.from("lr_agente_momentos_audios").delete().eq("tenant_id", cuenta.tenant_id).eq("momento", m.clave);
      if (r.error) throw r.error;
    }
    const sobran = audiosPorBorrar.filter((ruta) => ruta.includes("/momentos/"));
    audiosPorBorrar = audiosPorBorrar.filter((ruta) => !ruta.includes("/momentos/"));
    if (sobran.length) await db.storage.from(BUCKET_AUDIOS).remove(sobran);
  }

  // Solo toca lo que cambió: borra las reglas que ya no están e inserta las nuevas. Las de otros momentos
  // (pedido, atención humana) no se miran.
  async function guardarReglasModulos(deseadas) {
    const clave = (x) => x.modulo + "|" + x.tipo + "|" + x.texto;
    const mios = new Set(MOMENTOS.map((m) => m.clave));
    const quedan = new Set(deseadas.map(clave));
    const hay = new Set(reglasFilas.map(clave));
    const borrar = reglasFilas.filter((f) => mios.has(f.modulo) && !quedan.has(clave(f))).map((f) => f.id);
    const nuevas = deseadas.filter((d) => !hay.has(clave(d)))
      .map((d) => ({...d, tenant_id: cuenta.tenant_id}));
    if (borrar.length) {
      const r = await db.from("lr_agente_modulos_reglas").delete().in("id", borrar);
      if (r.error) throw r.error;
    }
    if (nuevas.length) {
      const r = await db.from("lr_agente_modulos_reglas").insert(nuevas);
      if (r.error) throw r.error;
    }
    await cargarReglasModulos();
  }

  async function guardarCriterios() {
    const filas = [...$("cfgCriterios").querySelectorAll(".criterio")];
    const vivos = [];
    let orden = 0;

    for (const caja of filas) {
      const pregunta = caja.querySelector(".crit-pregunta").value.trim();
      const respuesta = caja.querySelector(".crit-respuesta").value.trim();
      const id = caja.dataset.id ? Number(caja.dataset.id) : null;

      // Una fila vacía no se guarda: es alguien que pulsó «Añadir» y cambió de idea.
      if (!pregunta && !respuesta) continue;

      const datos = {pregunta, respuesta_pulida: respuesta, orden: orden++, activo: true};
      if (id) {
        vivos.push(id);
        const r = await db.from("lr_suite_agenda_criterio").update(datos).eq("id", id);
        if (r.error) throw r.error;
      } else {
        const r = await db.from("lr_suite_agenda_criterio")
          .insert({...datos, tenant_id: cuenta.tenant_id, criterio: ""})
          .select("id").maybeSingle();
        if (r.error) throw r.error;
        if (r.data?.id) { caja.dataset.id = String(r.data.id); vivos.push(r.data.id); }
      }
    }

    const borrar = criteriosOriginales.filter((id) => !vivos.includes(id));
    if (borrar.length) {
      const r = await db.from("lr_suite_agenda_criterio").delete().in("id", borrar);
      if (r.error) throw r.error;
    }
    criteriosOriginales = vivos;
  }

  // ── Paso 3: el asistente de personalidad ───────────────────────────────────
  //
  // Ocho pantallas, una pregunta cada una. NO tiene su propio guardado ni sus propios datos: al
  // abrirse carga «Mejora tu Agente» (cargarConfig) y copia de esos campos; al terminar, copia de
  // vuelta y llama a guardarConfigCompleta(). Así lo que se completa aquí y lo que se edita allí es
  // lo mismo, y una pantalla nueva no puede desincronizarse de la otra.
  //
  // El paso 3 cuenta como hecho cuando la cuenta ya tiene nombre de negocio: es lo único que la
  // pantalla 1 obliga a contestar, y no hace falta una columna nueva para saberlo.
  const ASIST_TOTAL = 8;
  const ASIST_CFG = window.LR_AGENTE_ASISTENTE || {tonos: []};
  let asistPaso = 1;
  let asistAbierto = false;
  let personalidadHecha = false;

  async function leerPersonalidad() {
    if (!cuenta) return false;
    const r = await db.from("lr_suite_agenda_config").select("negocio_nombre").maybeSingle();
    return !!String(r.data?.negocio_nombre || "").trim();
  }

  function asistirDias() {
    const caja = $("asDias");
    caja.textContent = "";
    for (const [clave, nombre] of DIAS) {
      const b = nodo("button", "chip", nombre);
      b.type = "button";
      b.dataset.dia = clave;
      b.setAttribute("aria-pressed", "false");
      b.addEventListener("click", () => {
        const on = b.getAttribute("aria-pressed") !== "true";
        b.setAttribute("aria-pressed", String(on));
        b.classList.toggle("activa", on);
      });
      caja.appendChild(b);
    }
  }

  function asistirTonos() {
    const caja = $("asTonos");
    caja.textContent = "";
    for (const t of ASIST_CFG.tonos) {
      const b = nodo("button", "chip", t.nombre);
      b.type = "button";
      b.addEventListener("click", () => {
        $("asTono").value = t.texto;
        for (const o of caja.children) o.classList.toggle("activa", o === b);
      });
      caja.appendChild(b);
    }
  }

  function asistirCriterios(filas) {
    const caja = $("asCriterios");
    caja.textContent = "";
    for (let i = 0; i < 3; i++) {
      const f = filas[i];
      const par = nodo("div", "asist-par");
      const p = nodo("input"); p.type = "text"; p.className = "as-preg"; p.maxLength = 200;
      p.placeholder = i === 0 ? "¿Cuánto cuesta la primera consulta?" : "Otra pregunta frecuente";
      p.setAttribute("aria-label", "Pregunta " + (i + 1));
      p.value = f?.querySelector(".crit-pregunta").value || "";
      const r = nodo("textarea", "as-resp"); r.rows = 2; r.maxLength = 600;
      r.placeholder = i === 0 ? "La primera consulta es gratuita y dura 30 minutos." : "Lo que quieres que conteste";
      r.setAttribute("aria-label", "Respuesta " + (i + 1));
      r.value = f?.querySelector(".crit-respuesta").value || "";
      par.append(p, r);
      caja.appendChild(par);
    }
  }

  // De los campos de «Mejora tu Agente» al asistente.
  function copiarAlAsistente() {
    $("asNegocio").value = $("cfgNegocioNombre").value;
    $("asServicios").value = $("cfgNegocioServicios").value;
    $("asAsesor").value = $("cfgAsesorNombre").value;
    $("asTono").value = $("cfgTono").value;
    $("asSaludo").value = $("cfgSaludo").value;
    $("asCitaNombre").value = $("cfgCitaNombre").value;
    $("asMotivo").value = $("cfgMotivoReunion").value;
    $("asDuracion").value = $("cfgDuracion").value;
    $("asAnticipacion").value = $("cfgAnticipacion").value;
    $("asTope").value = $("cfgTopeDia").value;
    $("asFeriados").value = $("cfgFeriados").value;
    $("asSiempre").value = $("cfgSiempre").value;
    $("asNunca").value = $("cfgNunca").value;
    $("asDerivar").value = $("cfgDerivarSi").value;
    $("asSegura").value = $("cfgRespuestaSegura").value;
    $("asActivo").checked = true;

    // El horario: los días abiertos de hoy y las horas de la primera franja del primer día abierto.
    let desde = "09:00", hasta = "18:00", visto = false;
    const abiertos = new Set();
    for (const dia of $("cfgHorario").children) {
      if (!dia.querySelector(".dia-abierto").checked) continue;
      abiertos.add(dia.dataset.dia);
      if (!visto) {
        const f = dia.querySelector(".franja");
        if (f) { desde = f.querySelector(".desde").value || desde; hasta = f.querySelector(".hasta").value || hasta; }
        visto = true;
      }
    }
    // Sin horario guardado, lo natural: lunes a viernes.
    const dias = abiertos.size ? abiertos : new Set(["1", "2", "3", "4", "5"]);
    for (const b of $("asDias").children) {
      const on = dias.has(b.dataset.dia);
      b.setAttribute("aria-pressed", String(on));
      b.classList.toggle("activa", on);
    }
    $("asDesde").value = desde;
    $("asHasta").value = hasta;
    asistirCriterios([...$("cfgCriterios").querySelectorAll(".criterio")]);
  }

  // Del asistente a los campos de «Mejora tu Agente». Todavía no guarda nada.
  function copiarDelAsistente() {
    $("cfgNegocioNombre").value = $("asNegocio").value.trim();
    $("cfgNegocioServicios").value = $("asServicios").value.trim();
    $("cfgAsesorNombre").value = $("asAsesor").value.trim();
    $("cfgTono").value = $("asTono").value.trim();
    $("cfgSaludo").value = $("asSaludo").value.trim();
    $("cfgCitaNombre").value = $("asCitaNombre").value.trim();
    $("cfgMotivoReunion").value = $("asMotivo").value.trim();
    $("cfgDuracion").value = $("asDuracion").value;
    $("cfgAnticipacion").value = $("asAnticipacion").value;
    $("cfgTopeDia").value = $("asTope").value;
    $("cfgFeriados").value = $("asFeriados").value.trim();
    $("cfgSiempre").value = $("asSiempre").value.trim();
    $("cfgNunca").value = $("asNunca").value.trim();
    $("cfgDerivarSi").value = $("asDerivar").value.trim();
    $("cfgRespuestaSegura").value = $("asSegura").value.trim();
    $("cfgBotActivo").checked = $("asActivo").checked;
    ponerTextoInterruptor();

    // Horario: se marcan los días elegidos y a esos se les ponen las horas en su primera franja. Las
    // franjas de más —la tarde de quien cierra al mediodía— no se tocan: el asistente enseña una
    // sola franja, y borrar las otras sin avisar es justo lo que el editor completo evita.
    const elegidos = new Set([...$("asDias").children]
      .filter((b) => b.getAttribute("aria-pressed") === "true").map((b) => b.dataset.dia));
    for (const dia of $("cfgHorario").children) {
      const marca = dia.querySelector(".dia-abierto");
      marca.checked = elegidos.has(dia.dataset.dia);
      dia.dataset.cerrado = marca.checked ? "no" : "si";
      const f = dia.querySelector(".franja");
      if (marca.checked && f) {
        f.querySelector(".desde").value = $("asDesde").value || "09:00";
        f.querySelector(".hasta").value = $("asHasta").value || "18:00";
      }
    }

    // Criterios: las tres primeras filas del editor completo se sustituyen por lo escrito aquí. Una
    // fila que existía y se dejó en blanco se borra al guardar, que es lo que la persona pidió.
    const caja = $("cfgCriterios");
    const vacio = caja.querySelector(".criterios-vacio");
    const pares = [...$("asCriterios").querySelectorAll(".asist-par")].map((par) => [
      par.querySelector(".as-preg").value.trim(), par.querySelector(".as-resp").value.trim()]);
    pares.forEach(([pregunta, respuesta], i) => {
      let fila = caja.querySelectorAll(".criterio")[i];
      if (!fila) {
        if (!pregunta && !respuesta) return;
        if (vacio) vacio.remove();
        fila = filaCriterio(null);
        caja.appendChild(fila);
      }
      fila.querySelector(".crit-pregunta").value = pregunta;
      fila.querySelector(".crit-respuesta").value = respuesta;
      fila.querySelector(".crit-pregunta").dispatchEvent(new Event("input"));
    });
  }

  function asistirResumen() {
    const caja = $("asResumen");
    caja.textContent = "";
    const dias = [...$("asDias").children].filter((b) => b.getAttribute("aria-pressed") === "true")
      .map((b) => b.textContent.slice(0, 3)).join(", ") || "ninguno";
    const nPreguntas = [...$("asCriterios").querySelectorAll(".as-preg")].filter((i) => i.value.trim()).length;
    const filas = [
      ["Negocio", $("asNegocio").value.trim() || "—"],
      ["Asesor", $("asAsesor").value.trim() || "—"],
      ["Tono", $("asTono").value.trim() || "—"],
      ["Saludo", $("asSaludo").value.trim() || "—"],
      ["Atiende", dias + " · " + ($("asDesde").value || "—") + " a " + ($("asHasta").value || "—")],
      ["Preguntas con respuesta", String(nPreguntas)],
    ];
    for (const [k, v] of filas) {
      caja.appendChild(nodo("dt", null, k));
      caja.appendChild(nodo("dd", null, v));
    }
  }

  function asistirAviso(texto) {
    $("asAviso").textContent = texto || "";
    $("asAviso").hidden = !texto;
  }

  function irAPantalla(n) {
    asistPaso = Math.min(Math.max(n, 1), ASIST_TOTAL);
    for (const p of document.querySelectorAll("#asistente .asist-pantalla")) {
      p.hidden = Number(p.dataset.pantalla) !== asistPaso;
    }
    $("asistBarra").style.width = Math.round((asistPaso / ASIST_TOTAL) * 100) + "%";
    $("asistCuenta").textContent = "Pregunta " + asistPaso + " de " + ASIST_TOTAL;
    $("asAtras").hidden = asistPaso === 1;
    $("asSaltar").hidden = asistPaso === 1 || asistPaso === ASIST_TOTAL;
    $("asSiguiente").textContent = asistPaso === ASIST_TOTAL ? "Terminar" : "Siguiente";
    if (asistPaso === ASIST_TOTAL) asistirResumen();
    asistirAviso("");
  }

  async function terminarAsistente() {
    $("asSiguiente").disabled = true;
    asistirAviso("");
    try {
      copiarDelAsistente();
      await guardarConfigCompleta();
      personalidadHecha = true;
      ponerActivacion(cuenta);
    } catch (err) {
      console.warn("No se pudo terminar el asistente:", err);
      asistirAviso("No se pudo guardar: " + mensajeDeError(err));
    } finally {
      $("asSiguiente").disabled = false;
    }
  }

  $("asSiguiente").addEventListener("click", () => {
    if (asistPaso === 1 && !$("asNegocio").value.trim()) {
      return asistirAviso("Dinos cómo se llama tu negocio para seguir.");
    }
    if (asistPaso === ASIST_TOTAL) return terminarAsistente();
    irAPantalla(asistPaso + 1);
  });
  $("asAtras").addEventListener("click", () => irAPantalla(asistPaso - 1));
  $("asSaltar").addEventListener("click", () => irAPantalla(asistPaso + 1));

  $("asSugerirSaludo").addEventListener("click", () => {
    const quien = $("asAsesor").value.trim();
    const donde = $("asNegocio").value.trim();
    $("asSaludo").value = "¡Hola!" + (quien ? " Soy " + quien : "") +
      (donde ? (quien ? ", de " : " Te atiende ") + donde : "") + ". ¿En qué te puedo ayudar?";
  });

  // Se abre una sola vez por sesión: cargar «Mejora tu Agente», volcarlo y enseñar la primera
  // pantalla. Si la carga falla no se abre —no se pisaría con vacíos lo que ya hubiera guardado—.
  async function abrirAsistente() {
    if (asistAbierto) return;
    asistAbierto = true;
    await cargarConfig();
    if (!configCargada) { asistAbierto = false; return; }
    asistirDias();
    asistirTonos();
    pintarPlantillas("asPlantillas", "as");
    copiarAlAsistente();
    irAPantalla(1);
  }

  // ── Agenda: la cuenta de Google del cliente ─────────────────────────────
  //
  // El consentimiento de Google vuelve por la URL, con `?code=`. Eso obliga a que el redirect_uri
  // sea exactamente el del sitio publicado: desde un servidor local esto no se puede probar, y es
  // mejor saberlo que descubrirlo peleándose con un «redirect_uri_mismatch».

  const GOOGLE_AUTORIZA = "https://accounts.google.com/o/oauth2/v2/auth";
  const GOOGLE_VUELTA = "https://agente.limaretail.com/";
  // Los tres permisos mínimos y ni uno más. `calendar.readonly` es para ver qué horas están
  // ocupadas y listar los calendarios; `calendar.events` para crear la cita; el correo, para poder
  // enseñarle al cliente cuál de sus cuentas conectó. Nada de leer el contenido de sus reuniones.
  const GOOGLE_PERMISOS = [
    "https://www.googleapis.com/auth/calendar.readonly",
    "https://www.googleapis.com/auth/calendar.events",
    "https://www.googleapis.com/auth/userinfo.email",
  ].join(" ");

  function notaAgenda(texto, tono) {
    const n = $("notaAgenda");
    n.textContent = texto;
    n.className = "pequeno" + (tono ? " " + tono : "");
  }

  function ponerEstadoGoogle(correo, calendarId) {
    const conectada = !!correo;
    $("puntoAgenda").className = "punto" + (conectada ? " si" : " no");
    $("estadoAgenda").textContent = conectada
      ? "Conectado: " + correo
      : "Todavía no has conectado tu calendario.";
    $("estadoAgendaNota").textContent = conectada
      ? (calendarId ? "Las citas se crean en el calendario que elegiste abajo."
                    : "Falta elegir en qué calendario se crean las citas.")
      : "Sin esto el agente agenda igual, pero la cita no aparece en tu calendario.";
    $("botonConectarGoogle").textContent = conectada ? "Conectar otra cuenta" : "Conectar con Google";
    $("botonDesconectarGoogle").hidden = !conectada;
    $("bloqueCalendario").hidden = !conectada;
  }

  async function cargarAgenda() {
    try {
      const [google, config] = await Promise.all([
        db.rpc("lr_agente_mi_google"),
        configFila
          ? Promise.resolve({data: configFila})
          : db.from("lr_suite_agenda_config").select("*").maybeSingle(),
      ]);
      if (google.error) throw google.error;
      if (config.error) throw config.error;
      configFila = config.data || configFila;

      const fila = Array.isArray(google.data) ? google.data[0] : google.data;
      const correo = fila?.activo ? (fila.correo || "una cuenta de Google") : "";
      ponerEstadoGoogle(correo, configFila?.calendar_id);

      // La lista de calendarios la trae la Edge Function al conectar. Si se entra a la pantalla sin
      // haber conectado en esta sesión, se enseña el que está guardado y ya está: pedir la lista
      // exigiría el token, y el token no baja al navegador.
      if (correo) ponerCalendarios([], configFila?.calendar_id);
    } catch (e) {
      notaAgenda("No se pudo cargar: " + mensajeDeError(e), "malo");
    }
  }

  function ponerCalendarios(lista, elegido) {
    const select = $("cfgCalendar");
    select.textContent = "";
    const opciones = [...lista];
    // El guardado puede no estar en la lista —si no se acaba de conectar, la lista viene vacía—,
    // así que se añade para que el select no enseñe otro distinto al que está en uso.
    if (elegido && !opciones.some((c) => c.id === elegido)) {
      opciones.unshift({id: elegido, nombre: elegido, puedeEscribir: true});
    }
    if (!opciones.length) {
      select.appendChild(nodo("option", null, "Vuelve a conectar para ver tus calendarios"));
      select.disabled = true;
      return;
    }
    select.disabled = false;
    for (const c of opciones) {
      const o = nodo("option", null, c.nombre + (c.puedeEscribir ? "" : " (sin permiso para crear)"));
      o.value = c.id;
      o.disabled = !c.puedeEscribir;
      if (c.id === elegido) o.selected = true;
      select.appendChild(o);
    }
  }

  async function llamarGoogle(cuerpo) {
    const r = await fetch(cfg.url + "/functions/v1/conectar-google", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        Authorization: "Bearer " + sesion.access_token,
      },
      body: JSON.stringify(cuerpo),
    });
    const datos = await r.json().catch(() => ({}));
    if (!r.ok || !datos.ok) throw new Error(datos.error || "No se pudo completar la conexión.");
    return datos;
  }

  $("botonConectarGoogle").addEventListener("click", () => {
    const clientId = window.LR_AGENTE_CONFIG?.google?.clientId;
    if (!clientId) {
      return notaAgenda("La conexión con Google todavía no está configurada en este sitio.", "malo");
    }
    // `state` no es decoración: al volver, es lo que distingue nuestra vuelta de un `?code=` que
    // alguien le haya pegado al cliente en un enlace.
    const estado = crypto.randomUUID();
    try { sessionStorage.setItem("lr_google_estado", estado); } catch { /* sin almacén, se sigue */ }

    const u = new URL(GOOGLE_AUTORIZA);
    u.searchParams.set("client_id", clientId);
    u.searchParams.set("redirect_uri", GOOGLE_VUELTA);
    u.searchParams.set("response_type", "code");
    u.searchParams.set("scope", GOOGLE_PERMISOS);
    // Los dos que hacen que Google entregue el refresh token. Sin ellos, la conexión dura una hora
    // y el agente deja de agendar sin que nadie sepa por qué.
    u.searchParams.set("access_type", "offline");
    u.searchParams.set("prompt", "consent");
    u.searchParams.set("include_granted_scopes", "true");
    u.searchParams.set("state", estado);
    location.href = u.toString();
  });

  $("botonDesconectarGoogle").addEventListener("click", async () => {
    if (!confirm("El agente dejará de crear las citas en tu calendario. Las que ya están no se " +
                 "borran. ¿Seguimos?")) return;
    $("botonDesconectarGoogle").disabled = true;
    notaAgenda("Desconectando…");
    try {
      await llamarGoogle({accion: "desconectar"});
      if (configFila) configFila.calendar_id = null;
      ponerEstadoGoogle("", null);
      notaAgenda("Desconectado.", "bueno");
    } catch (e) {
      notaAgenda(mensajeDeError(e), "malo");
    } finally {
      $("botonDesconectarGoogle").disabled = false;
    }
  });

  // La vuelta de Google. Se mira al arrancar, con sesión ya resuelta.
  async function recogerVueltaDeGoogle() {
    const params = new URLSearchParams(location.search);
    const code = params.get("code");
    if (!code) return;

    let esperado = null;
    try { esperado = sessionStorage.getItem("lr_google_estado"); } catch { /* nada */ }
    // La URL se limpia siempre, salga bien o mal: un `code` en la barra se queda en el historial y
    // se reenvía al recargar.
    history.replaceState(null, "", location.pathname + location.hash);
    try { sessionStorage.removeItem("lr_google_estado"); } catch { /* nada */ }

    if (!esperado || params.get("state") !== esperado) {
      // No salió de aquí. Puede ser un enlace que alguien le pasó al cliente para que autorice una
      // cuenta que no es suya; ese `code` no se canjea.
      return;
    }
    if (!sesion?.access_token) return;

    location.hash = "#agenda";
    mostrarVista("agenda");
    notaAgenda("Conectando tu calendario…");
    try {
      const datos = await llamarGoogle({code});
      ponerEstadoGoogle(datos.correo || "una cuenta de Google", configFila?.calendar_id);
      ponerCalendarios(datos.calendarios || [], configFila?.calendar_id);
      notaAgenda(datos.calendarios?.length
        ? "Conectado. Elige abajo en qué calendario quieres las citas."
        : "Conectado.", "bueno");
    } catch (e) {
      notaAgenda(mensajeDeError(e), "malo");
    }
  }

  $("formAgenda").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (!cuenta) return;
    const id = $("cfgCalendar").value;
    const nota = $("notaCalendario");
    $("botonGuardarAgenda").disabled = true;
    nota.textContent = "Guardando…";
    nota.className = "pequeno";
    try {
      const campos = {calendar_id: id || null};
      if (configFila) {
        const r = await db.from("lr_suite_agenda_config").update(campos)
          .eq("app_id", configFila.app_id).select().maybeSingle();
        if (r.error) throw r.error;
        configFila = r.data || configFila;
      } else {
        const r = await db.from("lr_suite_agenda_config")
          .insert({...campos, app_id: cuenta.tenant_id, tenant_id: cuenta.tenant_id})
          .select().maybeSingle();
        if (r.error) throw r.error;
        configFila = r.data;
      }
      nota.textContent = "Guardado.";
      nota.className = "pequeno bueno";
      $("estadoAgendaNota").textContent = "Las citas se crean en el calendario que elegiste abajo.";
    } catch (e) {
      nota.textContent = "No se pudo guardar: " + mensajeDeError(e);
      nota.className = "pequeno malo";
    } finally {
      $("botonGuardarAgenda").disabled = false;
    }
  });

  // ── Usuarios y Claves ───────────────────────────────────────────────────

  const ROLES = {
    admin: "Administrador de la cuenta",
    miembro: "Atiende conversaciones",
    agencia: "Equipo de Lima Retail",
  };

  async function cargarUsuarios() {
    const caja = $("listaUsuarios");
    caja.textContent = "";
    // Los correos salen de una función que cruza auth.users por dentro de la base. Esa tabla no se
    // expone al navegador, y esta consulta no la expone: devuelve correo, rol y fecha.
    const {data, error} = await db.rpc("lr_agente_mis_usuarios");
    if (error) {
      caja.appendChild(nodo("p", "aviso malo", "No se pudo cargar: " + mensajeDeError(error)));
      return;
    }
    if (!data || !data.length) {
      caja.appendChild(nodo("p", "criterios-vacio", "Todavía no hay nadie más."));
      return;
    }
    for (const u of data) {
      const fila = nodo("div", "usuario");
      const izquierda = nodo("div");
      izquierda.appendChild(nodo("div", "usuario-correo", u.correo + (u.soy_yo ? " · tú" : "")));
      izquierda.appendChild(nodo("div", "suave pequeno",
        (ROLES[u.rol] || u.rol) + (u.desde ? " · desde " + cuando(u.desde) : "")));
      fila.appendChild(izquierda);
      caja.appendChild(fila);
    }
  }

  // ── Los pasos de «Mejora tu Agente» ─────────────────────────────────────────
  //
  // Cada bloque del formulario lleva `data-paso`, y esto solo enseña los del paso elegido. No separa
  // lo que se guarda: sigue siendo un formulario y un «Guardar», porque un campo escondido sigue
  // en el formulario y se envía igual. WhatsApp es el único que no es un campo —está fuera del
  // formulario y no se guarda—, y por eso mientras se mira se esconde también el «Guardar».
  // ── Asistente de Configuración (chat) ───────────────────────────────────────────────────────────
  // Conversa, propone y, solo con «Aplicar», cambia la configuración. Todo lo que muestra viene del servidor y se
  // pinta con textContent. «Reiniciar chat» borra solo el chat y la propuesta pendiente, nunca la configuración.
  let acChat = {turnos: [], pendiente: null};
  let acOcupado = false;
  let acCargado = false;
  let acOp = null;
  let formSinGuardar = false;
  $("formConfig").addEventListener("input", () => { formSinGuardar = true; $("avisoCambios").hidden = false; });

  async function llamarConfigIA(cuerpo) {
    const enviar = async (renovar) => {
      // Con la sesión caducada Supabase responde 401 sin mensaje propio: se renueva una vez y se reintenta.
      if (renovar) await db.auth.refreshSession().catch(() => null);
      const {data: {session}} = await db.auth.getSession();
      const r = await fetch(cfg.url + "/functions/v1/asistente-configuracion", {
        method: "POST",
        headers: {Authorization: "Bearer " + (session?.access_token || ""), "content-type": "application/json"},
        body: JSON.stringify(cuerpo),
      });
      return {r, datos: await r.json().catch(() => ({}))};
    };
    let {r, datos} = await enviar(false);
    if (r.status === 401) ({r, datos} = await enviar(true));
    if (!r.ok) throw new Error(datos.error || datos.msg || datos.message || "No se pudo completar (código " + r.status + ").");
    return datos;
  }

  function notaAsistenteConfig(texto, malo) {
    const n = $("acNota");
    // Mientras trabaja se usa el mismo aviso grande, con rueda, que la carga de productos.
    if (texto === "Pensando…" || texto === "Aplicando…") {
      n.className = "prod-burbuja asistente pensando";
      n.replaceChildren(nodo("p", "", texto.slice(0, -1)));
      return;
    }
    n.className = "pequeno" + (malo ? " aviso malo" : "");
    n.textContent = texto;
  }

  function pintarAsistenteConfig() {
    const hilo = $("acHilo");
    hilo.replaceChildren();
    if (!acChat.turnos.length) {
      hilo.appendChild(nodo("div", "ac-msg ac-asistente",
        "¡Hola! Cuéntame qué quieres cambiar o mejorar en cómo atiende tu agente y te lo dejo listo para que lo apruebes."));
    }
    for (const t of acChat.turnos) hilo.appendChild(nodo("div", "ac-msg " + (t.rol === "usuario" ? "ac-usuario" : "ac-asistente"), t.texto));
    hilo.scrollTop = hilo.scrollHeight;

    const caja = $("acPropuesta");
    const p = acChat.pendiente;
    $("acPropuestaZona").hidden = !p || pasoActualConfig() !== "instrucciones";
    if (!p) return;
    caja.replaceChildren();

    const pestana = nodo("span", "ac-pestana");
    pestana.append(iconoChispa(), "Sugerencia de IA");
    const cab = nodo("div", "ac-prop-cab");
    cab.append(nodo("h4", "ac-titulo", "Propuesta de cambio detectada"),
      nodo("span", "ac-listo", p.estado === "aplicando" ? "Aplicando…" : "Listo para aplicar"));
    caja.append(pestana, cab,
      nodo("p", "ac-prop-sub", "Basado en tu indicación, la IA ha preparado esta actualización para tu agente:"));

    // «Regla actual» a la izquierda y «Propuesta de IA» a la derecha, una comparación por cambio.
    for (const c of p.vista) {
      const par = nodo("div", "ac-comparar");
      par.append(nodo("div", "ac-cambio-etq", c.etiqueta));
      const actual = nodo("div", "ac-lado-actual");
      actual.append(nodo("p", "ac-lado-t", "Regla actual"), nodo("p", "ac-lado-x", c.antes));
      const nuevo = nodo("div", "ac-lado-nuevo");
      nuevo.append(nodo("p", "ac-lado-t", "Propuesta de IA"), nodo("p", "ac-lado-x", c.despues));
      par.append(actual, nuevo);
      caja.appendChild(par);
      // Un dato de pago equivocado desvía dinero: se marca para que se lea con calma antes de aplicar.
      if (c.sensible) caja.appendChild(nodo("div", "ac-aviso", "Revisa bien este dato antes de aplicar."));
      if (c.aviso) caja.appendChild(nodo("div", "ac-aviso", c.aviso));
    }

    const acciones = nodo("div", "ac-acciones");
    const aplicar = nodo("button", "boton primario", "Aplicar cambios");
    aplicar.prepend(iconoChispa());
    if (p.estado === "aplicando") aplicar.lastChild.textContent = "Aplicando…";
    const editar = nodo("button", "boton", "Editar propuesta");
    const descartar = nodo("button", "boton sin-marco", "Descartar");
    aplicar.type = editar.type = descartar.type = "button";
    aplicar.disabled = acOcupado || p.estado === "aplicando";
    editar.disabled = descartar.disabled = acOcupado;
    aplicar.addEventListener("click", () => aplicarAsistenteConfig(p.id));
    // Editar no tiene pantalla propia: es seguir la conversación. La propuesta se queda a la vista y
    // el siguiente mensaje la ajusta o la reemplaza (el servidor conserva la pendiente hasta entonces).
    editar.addEventListener("click", () => {
      $("acTexto").placeholder = "Dime qué ajustar de esta propuesta";
      $("acTexto").focus();
    });
    descartar.addEventListener("click", () => accionAsistenteConfig("descartar"));
    acciones.append(aplicar, editar, descartar);
    caja.appendChild(acciones);
  }

  // Las sugerencias son ejemplos genéricos: empiezan la frase y la persona decide si la manda. Nada de
  // nombres de transportistas ni de marcas: lo del negocio se escribe, no viene en el código.
  const SUGERENCIAS_IA = [
    ["💡", "Evitar la palabra gratis", "Nunca uses la palabra gratis."],
    ["🕒", "Ajustar mi horario de atención", "Atiendo de lunes a sábado de 9 a 7."],
    ["💬", "Seguir a clientes tras 2 h sin respuesta", "Escríbele a quien me deje en visto a las 2 horas."],
    ["📦", "Detallar cómo hago los envíos", "Cuando pregunten por envíos, explica cómo los hago: "],
    ["👋", "Añadir un saludo personalizado", "Saluda así a los clientes nuevos: "],
  ];
  function pintarSugerenciasIA() {
    const lista = $("acSugLista");
    lista.replaceChildren();
    for (const [emoji, etiqueta, texto] of SUGERENCIAS_IA) {
      const b = nodo("button", "ac-sug", `${emoji} ${etiqueta}`);
      b.type = "button";
      b.addEventListener("click", () => {
        $("acTexto").value = texto;
        $("acTexto").focus();
      });
      lista.append(b);
    }
  }
  pintarSugerenciasIA();

  // La chispa de «esto lo hace la IA». SVG creado con el DOM, no con texto.
  function iconoChispa() {
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "14");
    svg.setAttribute("height", "14");
    svg.setAttribute("fill", "currentColor");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("class", "icono");
    for (const d of ["M12 2l1.9 5.6L19.5 9.5l-5.6 1.9L12 17l-1.9-5.6L4.5 9.5l5.6-1.9z", "M19 15l.9 2.6 2.6.9-2.6.9L19 22l-.9-2.6-2.6-.9 2.6-.9z"]) {
      const p = document.createElementNS(NS, "path");
      p.setAttribute("d", d);
      svg.append(p);
    }
    return svg;
  }

  function fijarOcupadoAsistente(ocupado) {
    acOcupado = ocupado;
    $("acEnviar").disabled = ocupado;
    $("acEnviarIcono").disabled = ocupado;
    $("acMic").disabled = ocupado;
    $("acArchivo").disabled = ocupado;
    $("acTexto").disabled = ocupado;
    if (!ocupado) $("acTexto").focus();
    $("acReiniciar").disabled = ocupado;
    for (const b of document.querySelectorAll(".ac-sug")) b.disabled = ocupado;
  }

  async function abrirAsistenteConfig() {
    if (acCargado) return;
    // Al arrancar, la página pinta este paso antes de que haya sesión (aún está la puerta de acceso).
    // Sin sesión no se llama a la función —saldría «Auth header is not Bearer»— ni se deja un aviso
    // rojo pegado: cargarConfig vuelve a abrir el paso cuando ya se entró.
    const {data: {session: sesionChat}} = await db.auth.getSession();
    if (!sesionChat?.access_token) return;
    try {
      acChat = await llamarConfigIA({accion: "estado"});
      acCargado = true;
      notaAsistenteConfig("");
    } catch (e) {
      notaAsistenteConfig("No se pudo abrir el chat: " + mensajeDeError(e), true);
    }
    pintarAsistenteConfig();
  }

  async function accionAsistenteConfig(accion) {
    fijarOcupadoAsistente(true);
    notaAsistenteConfig("");
    try {
      acChat = await llamarConfigIA({accion});
      acOp = null;
    } catch (e) {
      notaAsistenteConfig(mensajeDeError(e), true);
    } finally {
      fijarOcupadoAsistente(false);
      pintarAsistenteConfig();
    }
  }

  async function aplicarAsistenteConfig(id) {
    if (formSinGuardar && !confirm("Tienes cambios sin guardar en las otras pestañas. Si aplicas, esos cambios se descartan. ¿Seguir?")) return;
    fijarOcupadoAsistente(true);
    notaAsistenteConfig("Aplicando…");
    try {
      const r = await llamarConfigIA({accion: "aplicar", pendiente_id: id});
      acChat = {turnos: r.turnos, pendiente: r.pendiente};
      notaAsistenteConfig("");
      await cargarConfig();
      formSinGuardar = false;
    } catch (e) {
      notaAsistenteConfig(mensajeDeError(e), true);
    } finally {
      fijarOcupadoAsistente(false);
      pintarAsistenteConfig();
    }
  }

  // ── Afinación de criterio: «cuéntame qué te preguntan» ──
  // Misma mecánica que el chat de arriba: lo que dictas se pasa a texto en el servidor y el audio se descarta (el audio no
  // se guarda en ninguna parte); el texto queda en el cuadro para corregirlo y, al enviar, lo recibe el Asistente, que propone
  // preguntas con su respuesta o reglas por tema. Nada se guarda hasta «Aplicar cambios». Todo se pinta con textContent.
  // El micrófono se abre en un solo sitio y solo desde un clic (nunca al cargar la página).
  const abrirMicrofono = () => navigator.mediaDevices.getUserMedia({audio: true});
  const DICTADO_POR_EXTENSION = {opus: "audio/ogg", ogg: "audio/ogg", m4a: "audio/mp4", mp3: "audio/mpeg", wav: "audio/wav"};
  let cvOcupado = false;
  let cvGrabadora = null;
  let cvDescartada = false;

  const cvNota = (texto, malo) => { const n = $("cvNota"); n.className = "pequeno" + (malo ? " aviso malo" : ""); n.textContent = texto; };

  function cvFijarOcupado(si) {
    cvOcupado = si;
    for (const id of ["cvTexto", "cvProcesar", "cvEnviar", "cvArchivo"]) $(id).disabled = si;
    $("cvSubir").classList.toggle("deshabilitado", si);
  }

  // Ejemplos genéricos: empiezan la frase y la persona la completa con lo suyo.
  const EJEMPLOS_CRITERIO = [
    ["📦", "Envíos a provincia", "Cuando pregunten por envíos a provincia, diles que "],
    ["💳", "Formas de pago", "Cuando pregunten cómo pagar, responde: "],
    ["🔁", "Cambios y devoluciones", "Cuando pregunten por cambios o devoluciones, explica que "],
    ["📍", "Dirección y horario", "Cuando pregunten dónde estamos o a qué hora atendemos, responde: "],
    ["🎁", "Promociones", "Cuando pregunten por promociones, menciona que "],
  ];
  for (const [emoji, etiqueta, texto] of EJEMPLOS_CRITERIO) {
    const b = nodo("button", "ac-sug", `${emoji} ${etiqueta}`);
    b.type = "button";
    b.addEventListener("click", () => { $("cvTexto").value = texto; $("cvTexto").focus(); });
    $("cvSugLista").append(b);
  }

  // Se lo pasa al Asistente de arriba (que ya sabe de criterios y de reglas por tema) y lleva a su propuesta.
  function cvEnviar() {
    const texto = $("cvTexto").value.trim();
    if (!texto) { cvNota("Escribe o dicta lo que quieres cambiar.", true); return; }
    if (cvOcupado) return;
    if (acOcupado) { cvNota("El asistente está respondiendo otra cosa. Espera un momento y vuelve a enviar.", true); return; }
    const previo = $("acTexto").value.trim();
    $("acTexto").value = previo ? previo + "\n\n" + texto : texto;
    $("cvTexto").value = "";
    cvNota("Se lo pasé al asistente: te llevo a su propuesta. Revísala y pulsa «Aplicar cambios».");
    $("bloqueAsistenteConfig").scrollIntoView({behavior: "smooth", block: "start"});
    $("acForm").requestSubmit();
  }

  const cvABase64 = (blob) => new Promise((ok, mal) => {
    const l = new FileReader();
    l.onload = () => ok(String(l.result).split(",")[1] || "");
    l.onerror = () => mal(l.error);
    l.readAsDataURL(blob);
  });

  // Pasa el audio a texto y lo deja en el cuadro (se puede corregir); se envía cuando pulses «Enviar al asistente».
  async function cvDeAudio(blob) {
    if (blob.size > TOPE_AUDIO) { cvNota("El audio pesa más de 4 MB. Graba uno más corto.", true); return; }
    cvFijarOcupado(true);
    cvNota("Pasando tu voz a texto…");
    try {
      const r = await llamarConfigIA({accion: "transcribir_criterios", audio: await cvABase64(blob), op: crypto.randomUUID()});
      const texto = String(r.texto || "").trim();
      if (!texto) { cvNota("No se entendió el audio. Prueba de nuevo o escríbelo.", true); return; }
      const previo = $("cvTexto").value.trim();
      $("cvTexto").value = previo ? previo + "\n\n" + texto : texto;
      cvNota("Revisa el texto y pulsa «Enviar al asistente».");
    } catch (e) {
      cvNota(mensajeDeError(e), true);
    } finally {
      cvFijarOcupado(false);
    }
  }

  async function cvGrabar() {
    cvNota("");
    const formato = formatoDeGrabacion();
    let flujo;
    try {
      flujo = await abrirMicrofono();
    } catch (e) {
      cvNota("No pude usar el micrófono. Permítelo en el candado de la barra de direcciones y vuelve a intentar.", true);
      return;
    }
    const trozos = [];
    cvDescartada = false;
    cvGrabadora = new MediaRecorder(flujo, {mimeType: formato, audioBitsPerSecond: 32000});
    cvGrabadora.ondataavailable = (e) => { if (e.data.size) trozos.push(e.data); };
    const inicio = Date.now();
    const reloj = setInterval(() => {
      const s = Math.floor((Date.now() - inicio) / 1000);
      cvNota("Grabando… " + Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0") + " · pulsa el micrófono para terminar");
      if (s >= TOPE_GRABACION_S) cvGrabadora.stop();
    }, 250);
    cvGrabadora.onstop = async () => {
      clearInterval(reloj);
      for (const p of flujo.getTracks()) p.stop();
      $("cvGrabar").classList.remove("grabando");
      if (cvDescartada) { cvNota("Grabación cancelada."); return; }
      try {
        const crudo = new Uint8Array(await new Blob(trozos).arrayBuffer());
        if (crudo.length < 1000) { cvNota("Se grabó muy poco. Habla un par de segundos más.", true); return; }
        let bytes = crudo, mime = "audio/ogg";
        if (formato.startsWith("audio/webm")) {
          if (!window.NotaDeVoz) throw new Error("falta nota-de-voz.js");
          bytes = window.NotaDeVoz.webmAOgg(crudo).bytes;
        } else if (formato.startsWith("audio/mp4")) {
          mime = "audio/mp4";
        }
        await cvDeAudio(new Blob([bytes], {type: mime}));
      } catch (e) {
        cvNota("No se pudo preparar la grabación: " + (e?.message || e), true);
      }
    };
    cvGrabadora.start();
    $("cvGrabar").classList.add("grabando");
    cvNota("Grabando… 0:00 · pulsa el micrófono para terminar");
  }

  $("cvGrabar").hidden = !formatoDeGrabacion();
  $("cvGrabar").addEventListener("click", () => {
    if (cvGrabadora?.state === "recording") { cvGrabadora.stop(); return; }
    if (!cvOcupado) cvGrabar();
  });
  // Está dentro del formulario de la configuración (no puede llevar otro <form>): los botones envían con un clic.
  $("cvEnviar").addEventListener("click", cvEnviar);
  $("cvProcesar").addEventListener("click", cvEnviar);
  $("cvTexto").addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && !ev.shiftKey) { ev.preventDefault(); cvEnviar(); }
  });
  $("cvArchivo").addEventListener("change", async () => {
    const f = $("cvArchivo").files?.[0];
    $("cvArchivo").value = "";
    if (!f || cvOcupado) return;
    if (!DICTADO_POR_EXTENSION[extensionDe(f.name)]) { cvNota("Ese formato no sirve. Usa .ogg, .opus, .mp3, .m4a o .wav.", true); return; }
    if (f.size < 1000) { cvNota("El archivo está vacío o casi vacío.", true); return; }
    await cvDeAudio(f);
  });

  // ── Buscar en mis conversaciones: preguntas que se repiten y reglas por tema, con extractos reales ──
  // El servidor lee SOLO los chats de este negocio, sin teléfonos ni nombres, y devuelve una propuesta. Aquí cada hallazgo
  // se añade a la pantalla (nada se escribe en la base) y se guarda con «Guardar» como cualquier otro cambio.
  let cvBuscando = false;

  function cvAvisarCambio(dentro) { dentro.dispatchEvent(new Event("input", {bubbles: true})); }

  function cvAnadirCriterio(h) {
    const lista = $("cfgCriterios");
    lista.querySelector(".criterios-vacio")?.remove();
    const caja = filaCriterio({pregunta: h.pregunta, respuesta_pulida: h.respuesta});
    caja.open = true;
    lista.appendChild(caja);
    cvAvisarCambio(lista);
    caja.scrollIntoView({behavior: "smooth", block: "center"});
  }

  // Pone la regla en la casilla de su tema: la primera vacía o una nueva. Devuelve un texto si no se pudo.
  function cvAnadirRegla(r) {
    let cont = null;
    if (r.destino.tipo === "momento") {
      const m = MOMENTOS.find((x) => x.clave === r.destino.clave);
      cont = m ? $(m.pref + (r.tipo === "siempre" ? "Siempre" : "Nunca")) : null;
    } else {
      const tema = [...document.querySelectorAll("#cfgTemas .tema")]
        .find((t) => t.querySelector(".tema-nombre")?.value.trim() === r.destino.nombre);
      cont = tema?.querySelector(r.tipo === "siempre" ? ".tema-siempre" : ".tema-nunca") || null;
    }
    if (!cont) return "No encuentro ese tema en pantalla. Ábrelo y escríbela a mano.";
    const caja = cont.closest(".momento") || cont.closest(".tema") || cont;
    const escritas = () => [...cont.querySelectorAll(".regla-fila input")];
    if (escritas().filter((i) => i.value.trim()).length >= TOPE_REGLAS) return "Ese tema ya tiene " + TOPE_REGLAS + " reglas, que es el máximo.";
    let casilla = escritas().find((i) => !i.value.trim());
    if (!casilla) { cont.querySelector(".reglas-anadir")?.click(); casilla = escritas().find((i) => !i.value.trim()); }
    if (!casilla) return "No pude añadirla. Escríbela a mano en ese tema.";
    casilla.value = r.texto;
    cvAvisarCambio(cont);
    for (let d = caja; d; d = d.parentElement?.closest("details")) d.open = true;
    casilla.scrollIntoView({behavior: "smooth", block: "center"});
    return "";
  }

  function cvTarjetaHallazgo(titulo, cuerpo, botonOk, alOk) {
    const tarjeta = nodo("div", "cv-hallazgo");
    tarjeta.appendChild(nodo("div", "cv-hallazgo-titulo", titulo));
    for (const c of cuerpo) tarjeta.appendChild(c);
    const fila = nodo("div", "acciones-linea");
    const ok = nodo("button", "boton primario pequeno", botonOk);
    const no = nodo("button", "boton pequeno", "Descartar");
    ok.type = no.type = "button";
    const aviso = nodo("small", "suave cv-hallazgo-aviso");
    aviso.setAttribute("role", "status");
    ok.addEventListener("click", () => {
      const error = alOk();
      if (error) { aviso.textContent = error; aviso.classList.add("malo"); return; }
      tarjeta.remove();
    });
    no.addEventListener("click", () => tarjeta.remove());
    fila.append(ok, no);
    tarjeta.append(fila, aviso);
    return tarjeta;
  }

  function cvPintarHallazgos(r) {
    const cajaP = $("cvPreguntasHallazgo");
    const cajaR = $("cvReglasHallazgo");
    cajaP.replaceChildren();
    cajaR.replaceChildren();
    for (const p of r.preguntas || []) {
      const cuerpo = [];
      for (const e of p.extractos || []) cuerpo.push(nodo("blockquote", "cv-extracto", "“" + e + "”"));
      cuerpo.push(nodo("p", "pequeno cv-respuesta" + (p.respuesta ? "" : " suave"),
        p.respuesta ? "Respuesta que daría: " + p.respuesta : "No hay una respuesta clara en tus conversaciones: la escribes tú al guardarla."));
      cajaP.appendChild(cvTarjetaHallazgo(p.pregunta, cuerpo, "Guardar como criterio", () => { cvAnadirCriterio(p); return ""; }));
    }
    for (const g of r.reglas || []) {
      const cuerpo = [nodo("p", "cv-regla-texto", g.texto)];
      if (g.motivo) cuerpo.push(nodo("small", "suave", "Por qué: " + g.motivo));
      const titulo = g.destino.nombre + " · " + (g.tipo === "siempre" ? "Siempre" : "Nunca");
      cajaR.appendChild(cvTarjetaHallazgo(titulo, cuerpo, "Añadir a " + g.destino.nombre, () => cvAnadirRegla(g)));
    }
    if (!(r.preguntas || []).length) cajaP.appendChild(nodo("p", "suave pequeno", r.texto || "No encontré preguntas nuevas que se repitan."));
    if (!(r.reglas || []).length) cajaR.appendChild(nodo("p", "suave pequeno", r.texto || "No encontré reglas nuevas que valgan la pena."));
  }

  async function cvBuscar() {
    if (cvBuscando) return;
    cvBuscando = true;
    for (const id of ["botonBuscarConversaciones", "botonReglasConversaciones"]) $(id).disabled = true;
    $("cvBuscarNota").className = "suave";
    $("cvBuscarNota").textContent = "Leyendo tus conversaciones… puede tardar unos segundos.";
    try {
      const r = await llamarConfigIA({accion: "analizar_conversaciones", op: crypto.randomUUID()});
      cvPintarHallazgos(r);
      $("cvBuscarNota").textContent = "Revisé " + r.conversaciones + " conversaciones recientes. Nada se guarda hasta que pulses «Guardar».";
    } catch (e) {
      $("cvBuscarNota").className = "suave malo";
      $("cvBuscarNota").textContent = mensajeDeError(e);
    } finally {
      cvBuscando = false;
      for (const id of ["botonBuscarConversaciones", "botonReglasConversaciones"]) $(id).disabled = false;
    }
  }
  $("botonBuscarConversaciones").addEventListener("click", cvBuscar);
  $("botonReglasConversaciones").addEventListener("click", cvBuscar);

  $("acForm").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const texto = $("acTexto").value.trim();
    if (!texto || acOcupado) return;
    // El mismo texto reintentado conserva su identificador: el servidor no lo cobra dos veces.
    if (!acOp || acOp.texto !== texto) acOp = {texto, id: crypto.randomUUID()};
    // La caja se vacía al enviar (el mensaje ya está en el chat); si falla, el texto vuelve para reintentar.
    $("acTexto").value = "";
    fijarOcupadoAsistente(true);
    notaAsistenteConfig("Pensando…");
    const pendienteTurno = {rol: "usuario", texto};
    acChat.turnos = [...acChat.turnos, pendienteTurno];
    pintarAsistenteConfig();
    try {
      acChat = await llamarConfigIA({accion: "turno", mensaje: texto, op: acOp.id});
      acOp = null;
      notaAsistenteConfig("");
    } catch (e) {
      acChat.turnos = acChat.turnos.filter((t) => t !== pendienteTurno);
      $("acTexto").value = texto;
      notaAsistenteConfig(mensajeDeError(e), true);
    } finally {
      fijarOcupadoAsistente(false);
      pintarAsistenteConfig();
    }
  });
  $("acTexto").addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && !ev.shiftKey) { ev.preventDefault(); $("acForm").requestSubmit(); }
  });
  $("acReiniciar").addEventListener("click", () => accionAsistenteConfig("reiniciar"));

  // Dictar o subir un audio al Asistente: se pasa a texto con el mismo servicio de «Afinación de criterio», queda
  // en la caja para corregirlo y solo se envía cuando pulsas Enviar. El audio no se guarda.
  let acGrabadora = null;
  let acDescartada = false;
  const MAX_AUDIOS_ASISTENTE = 6;
  // Pasa uno o varios audios a texto, de uno en uno, y los deja juntos en la caja (con «Audio N:» si son varios).
  async function acDeAudio(blob) { return acDeAudios([blob]); }
  async function acDeAudios(blobs) {
    const varios = blobs.length > 1;
    const textos = [];
    const fallos = [];
    fijarOcupadoAsistente(true);
    try {
      for (let i = 0; i < blobs.length; i++) {
        const cual = varios ? "Audio " + (i + 1) + " de " + blobs.length : "tu voz";
        if (blobs[i].size > TOPE_AUDIO) { fallos.push(cual + " pesa más de 4 MB"); continue; }
        notaAsistenteConfig("Pasando " + cual + " a texto…");
        try {
          const r = await llamarConfigIA({accion: "transcribir_criterios", audio: await cvABase64(blobs[i]), op: crypto.randomUUID()});
          const t = String(r.texto || "").trim();
          if (t) textos.push(varios ? "Audio " + (i + 1) + ": " + t : t); else fallos.push(cual + " no se entendió");
        } catch (e) {
          fallos.push(cual + ": " + mensajeDeError(e));
        }
      }
      if (textos.length) {
        const previo = $("acTexto").value.trim();
        $("acTexto").value = [previo, ...textos].filter(Boolean).join("\n\n");
      }
      // Cada motivo puede traer ya su punto final: se quita para no escribir «..».
      if (fallos.length) notaAsistenteConfig((textos.length ? "Pasé " + textos.length + ", pero " : "") + fallos.map((f) => f.replace(/[.\s]+$/, "")).join("; ") + ".", true);
      else notaAsistenteConfig("Revisa el texto y pulsa Enviar.");
    } finally {
      fijarOcupadoAsistente(false);
    }
  }
  async function acGrabar() {
    const formato = formatoDeGrabacion();
    let flujo;
    try {
      flujo = await abrirMicrofono();
    } catch (e) {
      notaAsistenteConfig("No pude usar el micrófono. Permítelo en el candado de la barra de direcciones y vuelve a intentar.", true);
      return;
    }
    const trozos = [];
    acDescartada = false;
    acGrabadora = new MediaRecorder(flujo, {mimeType: formato, audioBitsPerSecond: 32000});
    acGrabadora.ondataavailable = (e) => { if (e.data.size) trozos.push(e.data); };
    const inicio = Date.now();
    const reloj = setInterval(() => {
      const s = Math.floor((Date.now() - inicio) / 1000);
      notaAsistenteConfig("Grabando… " + Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0") + " · pulsa el cuadro para terminar");
      if (s >= TOPE_GRABACION_S) acGrabadora.stop();
    }, 250);
    acGrabadora.onstop = async () => {
      clearInterval(reloj);
      for (const p of flujo.getTracks()) p.stop();
      $("acMic").classList.remove("grabando");
      if (acDescartada) { notaAsistenteConfig(""); return; }
      try {
        const crudo = new Uint8Array(await new Blob(trozos).arrayBuffer());
        if (crudo.length < 1000) { notaAsistenteConfig("Se grabó muy poco. Habla un par de segundos más.", true); return; }
        let bytes = crudo, mime = "audio/ogg";
        if (formato.startsWith("audio/webm")) {
          if (!window.NotaDeVoz) throw new Error("falta nota-de-voz.js");
          bytes = window.NotaDeVoz.webmAOgg(crudo).bytes;
        } else if (formato.startsWith("audio/mp4")) {
          mime = "audio/mp4";
        }
        await acDeAudio(new Blob([bytes], {type: mime}));
      } catch (e) {
        notaAsistenteConfig("No se pudo preparar la grabación: " + (e?.message || e), true);
      }
    };
    acGrabadora.start();
    $("acMic").classList.add("grabando");
    notaAsistenteConfig("Grabando… 0:00 · pulsa el cuadro para terminar");
  }
  $("acMic").hidden = !formatoDeGrabacion();
  $("acClip").hidden = false;
  $("acMic").addEventListener("click", () => {
    if (acGrabadora?.state === "recording") { acGrabadora.stop(); return; }
    if (!acOcupado) acGrabar();
  });
  $("acArchivo").addEventListener("change", async () => {
    const todos = [...($("acArchivo").files || [])];
    $("acArchivo").value = "";
    if (!todos.length || acOcupado) return;
    const buenos = todos.filter((f) => f.size >= 1000).slice(0, MAX_AUDIOS_ASISTENTE);
    if (!buenos.length) { notaAsistenteConfig("Los archivos están vacíos o casi vacíos.", true); return; }
    if (todos.length > MAX_AUDIOS_ASISTENTE) notaAsistenteConfig("Máximo " + MAX_AUDIOS_ASISTENTE + " audios a la vez: tomé los primeros.", true);
    await acDeAudios(buenos);
  });

  const PASOS_CONFIG = {
    identidad: ["Identidad", "Si el agente contesta y quién dice ser."],
    instrucciones: ["Instrucciones", "Cuéntale al asistente qué cambiar, o abre cada punto para editarlo: cómo habla, reglas por tema y afinación de criterio."],
    velocidad: ["Velocidad y botones", "Botones y listas de WhatsApp, cuánto recuerda el agente y qué hace ante un «sí» sin nombre."],
    diagnostico: ["Diagnóstico", "Cuánto tarda cada respuesta y dónde se va el tiempo. Marca las repetidas y las lentas."],
    cobro: ["Cómo cobras", "Tu Yape, Plin o cuenta, y el abono para separar: es lo que el agente le dice a quien quiere pagar."],
    horario: ["Horario", "Cuándo puede ofrecer citas y cuánto dura cada una."],
    whatsapp: ["WhatsApp", "El número por el que atiende el agente."],
    modalidad: ["Modalidad", "Si tu WhatsApp agenda citas o vende productos."],
  };

  // El paso que se ve ahora: la propuesta vive fuera del bloque del Asistente y debe esconderse con él.
  // «Instrucciones» junta varios bloques (el Asistente, cómo habla, reglas por tema y afinación de criterio).
  const BLOQUES_DEL_PASO = {instrucciones: ["asistente", "instrucciones", "momentos", "criterio"]};
  let pasoElegidoConfig = "identidad";
  const pasoActualConfig = () => pasoElegidoConfig;

  function verPasoConfig(paso) {
    if (!Object.hasOwn(PASOS_CONFIG, paso)) paso = "identidad";
    for (const b of document.querySelectorAll("[data-ir-paso]")) {
      b.classList.toggle("activo", b.dataset.irPaso === paso);
    }
    const propios = BLOQUES_DEL_PASO[paso] || [paso];
    for (const bloque of $("vistaMejora").querySelectorAll("[data-paso]")) {
      bloque.hidden = !propios.includes(bloque.dataset.paso);
      // «Reglas por tema» solo se ofrece cuando el negocio vende y la base lo permite (lo decide cargarReglasModulos).
      if (bloque.dataset.paso === "momentos" && $("pasoMomentosBoton").hidden) bloque.hidden = true;
    }
    $("formConfig").hidden = paso === "whatsapp" || paso === "modalidad" || paso === "diagnostico";
    if (paso === "diagnostico") cargarDiagnostico();
    if (paso === "instrucciones") abrirAsistenteConfig();
    $("pasoTitulo").textContent = PASOS_CONFIG[paso][0];
    $("pasoChipIA").hidden = paso !== "instrucciones";
    pasoElegidoConfig = paso;
    if (acCargado) pintarAsistenteConfig();
    $("pasoDescripcion").textContent = PASOS_CONFIG[paso][1];
  }

  for (const b of document.querySelectorAll("[data-ir-paso]")) {
    b.addEventListener("click", () => verPasoConfig(b.dataset.irPaso));
  }
  verPasoConfig("instrucciones");

  // ── Ver lo que el agente lee ahora ──────────────────────
  //
  // Pide a `vista-previa-prompt` el prompt armado para un mensaje de ejemplo y lo enseña de solo lectura.
  // Todo con textContent: lo que vuelve incluye texto escrito por el dueño y por clientes.
  async function verLoQueLee() {
    const boton = $("botonVistaPrevia");
    const resumen = $("vpResumen");
    const caja = $("vpTexto");
    boton.disabled = true;
    resumen.textContent = "Armando la vista previa…";
    caja.hidden = true;
    try {
      const {data: {session}} = await db.auth.getSession();
      const r = await fetch(cfg.url + "/functions/v1/vista-previa-prompt", {
        method: "POST",
        headers: {Authorization: "Bearer " + (session?.access_token || ""), "content-type": "application/json"},
        body: JSON.stringify({mensaje: $("vpMensaje").value}),
      });
      const respuesta = await r.json().catch(() => ({}));
      if (!r.ok || !respuesta.ok) throw new Error(respuesta.error || "No se pudo armar la vista previa.");
      const lleva = [];
      if (Array.isArray(respuesta.modulos)) lleva.push("módulos: " + respuesta.modulos.join(", "));
      if (respuesta.temas?.length) lleva.push("temas activados: " + respuesta.temas.join(", "));
      resumen.textContent = "Para «" + respuesta.mensaje + "» el agente lee" + (lleva.length ? " (" + lleva.join("; ") + ")" : "") + ".";
      caja.textContent = respuesta.fijo + (respuesta.variable ? "\n\n────────\n\n" + respuesta.variable : "");
      caja.hidden = false;
    } catch (e) {
      resumen.textContent = e.message || "No se pudo armar la vista previa.";
    } finally {
      boton.disabled = false;
    }
  }
  $("botonVistaPrevia").addEventListener("click", verLoQueLee);

  // ── Modalidad: agendar citas o vender productos ──────────
  //
  // Dos pasadas contra `cambiar-modo`: la primera NO cambia nada y devuelve lo que queda pendiente
  // (citas futuras, pedidos); la segunda, ya con el sí, cambia. Nada se cancela ni se borra al
  // cambiar: lo que había sigue ahí y lo atiende quien lo tenga.
  const NOMBRE_MODO = {servicios: "Agendar citas", ecommerce: "Vender productos"};
  let modoPendiente = null;

  async function pedirCambioDeModo(modo, confirmar) {
    const {data: {session}} = await db.auth.getSession();
    const r = await fetch(cfg.url + "/functions/v1/cambiar-modo", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + (session?.access_token || ""),
        "content-type": "application/json",
      },
      body: JSON.stringify({modo, confirmar}),
    });
    const respuesta = await r.json().catch(() => ({}));
    if (!r.ok || !respuesta.ok) throw new Error(respuesta.error || "No se pudo cambiar. Inténtalo de nuevo.");
    return respuesta;
  }

  function pintarModo() {
    const modo = modoActual();
    const soyDueno = !!cuenta && (cuenta.rol === "admin" || cuenta.rol === "agencia");
    $("modoActualTexto").textContent = "Ahora tu WhatsApp está en: " + NOMBRE_MODO[modo] + ".";
    for (const b of document.querySelectorAll(".modo-opcion")) {
      const es = b.dataset.modo === modo;
      b.setAttribute("aria-pressed", es ? "true" : "false");
      b.classList.toggle("elegido", es);
      // El estado no depende solo del color: lleva un texto.
      b.dataset.estado = es ? "Elegido" : "";
      b.disabled = !soyDueno;
    }
    $("modoSoloAdmin").hidden = soyDueno;
  }

  async function elegirModoEnAlta(modo) {
    const aviso = $("modoAltaAviso");
    if (modo === modoActual()) { aviso.textContent = ""; return; }
    aviso.className = "pequeno suave";
    aviso.textContent = "Guardando…";
    try {
      const previo = await pedirCambioDeModo(modo, false);
      if (previo.citas_futuras > 0 || previo.pedidos_pendientes > 0) {
        aviso.textContent = "Tienes citas o pedidos pendientes. Cámbialo en Configuración → Modalidad, donde te explicamos qué pasa con ellos.";
        return;
      }
      await pedirCambioDeModo(modo, true);
      cuenta.modo = modo;
      aplicarModo();
      pintarModo();
      aviso.textContent = "Listo: " + NOMBRE_MODO[modo] + ".";
    } catch (err) {
      aviso.className = "pequeno aviso malo";
      aviso.textContent = mensajeDeError(err);
    }
  }

  function textoDelCambio(modo, previo) {
    const queSeOculta = modo === "ecommerce"
      ? "Se oculta la Agenda y el agente deja de ofrecer horarios."
      : "Se ocultan Mis Productos, Ventas y Anuncios y el agente deja de hablar de productos.";
    const pendientes = [];
    if (previo.citas_futuras > 0) {
      pendientes.push(previo.citas_futuras + (previo.citas_futuras === 1 ? " cita agendada" : " citas agendadas"));
    }
    if (previo.pedidos_pendientes > 0) {
      pendientes.push(previo.pedidos_pendientes + (previo.pedidos_pendientes === 1 ? " pedido pendiente" : " pedidos pendientes"));
    }
    const resto = pendientes.length
      ? " Tienes " + pendientes.join(" y ") + ": NO se cancelan ni se borran, siguen ahí y los atiendes tú."
      : "";
    return queSeOculta + resto + " No se borra nada: tus citas, productos y ventas quedan guardados y vuelven si cambias de nuevo.";
  }

  function iniciarCambioEnConfig(modo) {
    const aviso = $("modoAviso");
    aviso.textContent = "";
    if (modo === modoActual()) return;
    $("modoConfirmar").disabled = true;
    pedirCambioDeModo(modo, false).then((previo) => {
      modoPendiente = modo;
      $("modoConfirmaTexto").textContent = "¿Cambiar a «" + NOMBRE_MODO[modo] + "»? " + textoDelCambio(modo, previo);
      $("modoConfirma").hidden = false;
      $("modoConfirmar").disabled = false;
    }).catch((err) => {
      aviso.className = "pequeno aviso malo";
      aviso.textContent = mensajeDeError(err);
    });
  }

  for (const b of document.querySelectorAll(".modo-opcion")) {
    b.addEventListener("click", () => {
      if (b.closest("#tarjetaModo")) elegirModoEnAlta(b.dataset.modo);
      else iniciarCambioEnConfig(b.dataset.modo);
    });
  }
  $("modoCancelar").addEventListener("click", () => {
    modoPendiente = null;
    $("modoConfirma").hidden = true;
  });
  $("modoConfirmar").addEventListener("click", async () => {
    if (!modoPendiente) return;
    const aviso = $("modoAviso");
    $("modoConfirmar").disabled = true;
    aviso.className = "pequeno suave";
    aviso.textContent = "Cambiando…";
    try {
      await pedirCambioDeModo(modoPendiente, true);
      cuenta.modo = modoPendiente;
      modoPendiente = null;
      $("modoConfirma").hidden = true;
      aplicarModo();
      pintarModo();
      aviso.textContent = "Listo. Tu WhatsApp ahora está en: " + NOMBRE_MODO[cuenta.modo] + ".";
    } catch (err) {
      aviso.className = "pequeno aviso malo";
      aviso.textContent = mensajeDeError(err);
      $("modoConfirmar").disabled = false;
    }
  });

  // ── El panel lateral, minimizable ───────────────────────────────────────
  // Igual que en LR Suite: una franja de iconos (con el nombre como tooltip) que deja todo el ancho al trabajo.
  // La preferencia vive en este navegador. En pantallas angostas el panel ya es una barra de arriba y no se pliega.
  const LATERAL_CLAVE = "lr-agente-lateral-colapsado";
  function aplicarLateral(colapsado, guardar) {
    document.querySelector(".disposicion").classList.toggle("lateral-colapsado", colapsado);
    const t = $("lateralToggle");
    const etiqueta = colapsado ? "Expandir panel" : "Minimizar panel";
    t.setAttribute("aria-expanded", String(!colapsado));
    t.setAttribute("aria-label", etiqueta);
    t.title = etiqueta;
    for (const m of document.querySelectorAll(".lateral .modulo")) {
      const nombre = m.querySelector(".modulo-nombre")?.textContent.trim();
      if (colapsado && nombre) { m.title = nombre; m.setAttribute("aria-label", nombre); }
      else { m.removeAttribute("title"); m.removeAttribute("aria-label"); }
    }
    if (guardar) { try { localStorage.setItem(LATERAL_CLAVE, colapsado ? "1" : "0"); } catch { /* sin almacenamiento: no se recuerda */ } }
  }
  $("lateralToggle").addEventListener("click", () =>
    aplicarLateral(!document.querySelector(".disposicion").classList.contains("lateral-colapsado"), true));
  // Sin preferencia guardada arranca minimizado: el trabajo se lleva todo el ancho y quien quiere el menú lo abre.
  try { aplicarLateral(localStorage.getItem(LATERAL_CLAVE) !== "0", false); } catch { aplicarLateral(true, false); }

  // ── Mis Productos ───────────────────────────────────
  //
  // El navegador solo muestra y manda. Qué es un producto válido, cuánto cuesta cada mensaje y qué se
  // guarda lo decide `asistente-catalogo`; el borrador vive en el servidor, así que cambiar de
  // pestaña, de celular o cerrar el navegador no lo pierde. Todo lo que se pinta lo escribió un
  // dueño o lo redactó un modelo: `textContent` siempre.
  const MAX_FOTOS_TURNO = 6;
  const BUCKET_PRODUCTOS = "productos-catalogo";
  let prodBorrador = null;      // lo último que dijo el servidor del borrador
  let prodDatos = [];           // los productos guardados, tal como llegaron de la base
  let prodFiltro = "todos";     // pestaña del catálogo: todos | venta | agotados | borradores
  let prodAdjuntas = [];        // rutas subidas que irán en el próximo mensaje
  let prodOp = null;            // clave del mensaje en curso: un reintento NO cobra dos veces
  let prodOcupado = false;
  const urlsFotos = new Map();  // ruta → enlace firmado de corta duración (nunca se guarda en la base)

  // Igual que formatoSoles de _compartido/catalogo.js: «S/ 1,250.00».
  function solesPrecio(valor) {
    const n = Number(valor);
    if (!Number.isFinite(n)) return "S/ —";
    const [ent, dec] = Math.abs(n).toFixed(2).split(".");
    return (n < 0 ? "-" : "") + "S/ " + ent.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + "." + dec;
  }

  async function llamarCatalogo(cuerpo) {
    const {data: {session}} = await db.auth.getSession();
    const r = await fetch(cfg.url + "/functions/v1/asistente-catalogo", {
      method: "POST",
      headers: {Authorization: "Bearer " + (session?.access_token || ""), "content-type": "application/json"},
      body: JSON.stringify(cuerpo),
    });
    const respuesta = await r.json().catch(() => ({}));
    if (!r.ok || !respuesta.ok) {
      const e = new Error(respuesta.error || "No se pudo completar. Inténtalo de nuevo.");
      e.motivo = respuesta.motivo;
      throw e;
    }
    return respuesta;
  }

  async function firmarFotos(rutas) {
    const faltan = rutas.filter((r) => r && !urlsFotos.has(r));
    if (faltan.length) {
      const {data} = await db.storage.from(BUCKET_PRODUCTOS).createSignedUrls(faltan, 3600);
      for (const f of data || []) if (f.signedUrl) urlsFotos.set(f.path, f.signedUrl);
    }
  }

  function foto(ruta, alt, clase) {
    const img = nodo("img", clase || "prod-foto");
    img.alt = alt || "Foto del producto";
    img.loading = "lazy";
    img.decoding = "async";   // decodificar la foto fuera del hilo principal: el chat no se traba al llegar el lote
    const url = urlsFotos.get(ruta);
    if (url) img.src = url;
    return img;
  }

  // `ocupado`: algo está en marcha (subir fotos). Sale grande y con rueda, para que no pase desapercibido.
  function avisoProd(texto, malo, ocupado) {
    const a = $("prodAviso");
    a.className = ocupado ? "prod-ocupado" : "pequeno" + (malo ? " aviso malo" : " suave");
    a.textContent = texto || "";
  }

  // Como en Claude: el asistente habla sin caja y lo tuyo va en una burbuja suave. El nombre de quien
  // habla se queda solo para lectores de pantalla.
  function burbuja(rol, texto, extra) {
    const b = nodo("div", "prod-burbuja " + rol + (extra ? " " + extra : ""));
    // Sin renglones en blanco: el asistente escribe en bloques pegados, y si el modelo deja uno vacío aquí se quita.
    const limpio = String(texto ?? "").replace(/\n[ \t]*\n+/g, "\n").trim();
    b.append(nodo("span", "solo-lectores", rol === "yo" ? "Tú: " : "Asistente: "), nodo("p", null, limpio));
    $("prodHilo").append(b);
    $("prodHilo").scrollTop = $("prodHilo").scrollHeight;
    return b;
  }

  // La caja de escribir crece con el texto (hasta un tope) y el botón de enviar solo se enciende
  // cuando hay algo que enviar.
  function autoalto(ta) {
    ta.style.height = "auto";
    ta.style.height = Math.min(ta.scrollHeight, 200) + "px";
  }
  function refrescarEnvioProd() {
    $("prodEnviar").disabled = prodOcupado || (!$("prodTexto").value.trim() && !prodAdjuntas.length);
  }

  // Lo que dice el asistente antes de que el dueño escriba nada. Es texto fijo, no una llamada al
  // modelo: no gasta tokens y el saludo sale al instante.
  const SALUDO_PRODUCTOS = "Hola 👋 Vamos a armar tu tienda, de a un producto por vez.\n" +
    "Sube una o varias fotos del primero y dime cómo se llama. Yo te iré preguntando lo que falte: " +
    "precio, tallas o colores, si está en oferta… Todo lo que me digas es lo que tu agente le contará a tus clientes.";
  const SALUDO_OTRO = "¡Listo! Tu producto ya está en el catálogo. ¿Cargamos otro?";
  const SALUDO_REINICIO = "¡Listo! Empezamos de nuevo. Envíame una foto o cuéntame qué producto quieres subir.";
  let prodAcabaDeGuardar = false;
  let prodAcabaDeReiniciar = false;

  function pintarSugerenciasProd() {
    const caja = $("prodSugerencias");
    caja.replaceChildren();
    const b = prodBorrador;
    const vacio = !(b?.turnos || []).length && !(b && b.listo);
    if (!vacio) return;
    const opciones = prodAcabaDeGuardar
      ? [["📷 Subir fotos del siguiente", () => $("prodArchivos").click()]]
      : [["📷 Subir fotos", () => $("prodArchivos").click()],
         ["✍️ Prefiero escribirlo", () => $("prodTexto").focus()]];
    for (const [texto, accion] of opciones) {
      const bt = nodo("button", "boton", texto);
      bt.type = "button";
      bt.addEventListener("click", accion);
      caja.append(bt);
    }
  }

  async function pintarBorrador() {
    const b = prodBorrador;
    const hilo = $("prodHilo");
    hilo.replaceChildren();
    if (!(b?.turnos || []).length) {
      burbuja("asistente", prodAcabaDeReiniciar ? SALUDO_REINICIO : prodAcabaDeGuardar ? SALUDO_OTRO : SALUDO_PRODUCTOS);
    }
    for (const t of (b?.turnos || [])) {
      if (t.usuario) burbuja("yo", t.usuario);
      burbuja("asistente", t.asistente);
    }
    pintarSugerenciasProd();
    // Las firmas de todas las fotos del panel, en UNA sola petición: antes cada bloque pedía las suyas y
    // esperaba a la anterior. El chat ya está pintado arriba, así que lo que se ve primero es el texto.
    await firmarFotos([...(b?.ficha?.fotos || []), ...(b?.cola || []).flatMap((c) => c.producto?.fotos || [])]);
    await pintarFilaBorrador();
    await pintarVistaPrevia();
    await pintarCola();
    // La tarjeta cambia de alto al aparecer el avance: se vuelve al último mensaje.
    hilo.scrollTop = hilo.scrollHeight;
  }

  // «Vista previa en tiempo real»: el producto en curso, en una tarjeta que se corrige con el lápiz de cada campo
  // y se aprueba o se elimina desde ahí. Es la misma tarjeta que usan los de la lista «Por aprobar».
  async function pintarVistaPrevia() {
    const b = prodBorrador;
    const f = b?.ficha;
    const hay = !!f && !!(f.nombre || f.precio || (f.fotos || []).length || Object.keys(f.atributos || {}).length);
    const caja = $("prodActual");
    if (!hay) {
      const q = (b?.cola || []).length;
      $("prodPrevTitulo").textContent = q ? "Cola de aprobación (" + q + (q === 1 ? " pendiente)" : " pendientes)") : "Aquí verás cómo va quedando tu producto.";
      caja.replaceChildren();
      return;
    }
    const n = 1 + (b.cola || []).length;
    $("prodPrevTitulo").textContent = "Cola de aprobación (" + n + (n === 1 ? " pendiente)" : " pendientes)");
    await firmarFotos(f.fotos);
    caja.replaceChildren(tarjetaFicha(f, "actual", !!b.listo));
  }

  // Todo el panel derecho de una vez: se llama al cambiar un campo, sin tocar el chat.
  async function repintarPanel() {
    await pintarFilaBorrador();
    await pintarVistaPrevia();
    await pintarCola();
  }

  async function pintarAdjuntas() {
    await firmarFotos(prodAdjuntas);
    const caja = $("prodAdjuntas");
    caja.replaceChildren(...prodAdjuntas.map((r) => {
      const c = nodo("div", "prod-adjunta");
      const quitar = nodo("button", "prod-quitar", "Quitar");
      quitar.type = "button";
      quitar.setAttribute("aria-label", "Quitar esta foto del mensaje");
      quitar.addEventListener("click", () => { prodAdjuntas = prodAdjuntas.filter((x) => x !== r); pintarAdjuntas(); });
      c.append(foto(r, "Foto para enviar", "prod-foto-mini"), quitar);
      return c;
    }));
    $("prodTopeFotos").textContent = prodAdjuntas.length
      ? prodAdjuntas.length + " de " + MAX_FOTOS_TURNO + " fotos. Si tienes más, en otro mensaje."
      : "Hasta " + MAX_FOTOS_TURNO + " fotos por mensaje";
    refrescarEnvioProd();
  }

  // Se achica la foto antes de subirla: 1600 px de lado alcanzan para que el asistente la vea bien, y
  // una foto de celular de 8 MB no entra al límite de 4 MB ni cuesta lo que costaría en tokens.
  async function achicar(archivo) {
    const bmp = await createImageBitmap(archivo);
    const escala = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const lienzo = document.createElement("canvas");
    lienzo.width = Math.round(bmp.width * escala);
    lienzo.height = Math.round(bmp.height * escala);
    lienzo.getContext("2d").drawImage(bmp, 0, 0, lienzo.width, lienzo.height);
    const blob = await new Promise((ok) => lienzo.toBlob(ok, "image/jpeg", 0.85));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let bin = "";
    for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(bin);
  }

  async function subirFotos(archivos) {
    const sitio = MAX_FOTOS_TURNO - prodAdjuntas.length;
    const lista = [...archivos].slice(0, Math.max(sitio, 0));
    if (archivos.length > lista.length) {
      avisoProd("Solo caben " + MAX_FOTOS_TURNO + " fotos por mensaje. Puse las primeras " + lista.length + "; manda las demás en otro mensaje.", true);
    }
    const recortado = archivos.length > lista.length;
    prodOcupado = true;
    $("prodSubir").disabled = true;
    try {
      for (const [i, f] of lista.entries()) {
        // Si ya se avisó que no caben todas, ese aviso se queda.
        if (!recortado) avisoProd("Subiendo foto " + (i + 1) + " de " + lista.length + "…", false, true);
        const base64 = await achicar(f);
        const r = await llamarCatalogo({accion: "subir_foto", base64});
        prodAdjuntas.push(r.ruta);
        prodBorrador = r.borrador;
      }
      if (!recortado) avisoProd("");
      await pintarAdjuntas();
    } catch (err) {
      avisoProd(mensajeDeError(err), true);
    } finally {
      prodOcupado = false;
      $("prodSubir").disabled = false;
      $("prodArchivos").value = "";
      // Las miniaturas se pintaron mientras seguía ocupado: sin esto la flecha quedaba apagada.
      refrescarEnvioProd();
    }
  }

  async function enviarProd(ev) {
    ev.preventDefault();
    if (prodOcupado) return;
    const texto = $("prodTexto").value.trim();
    if (!texto && !prodAdjuntas.length) { avisoProd("Escribe algo o sube una foto.", true); return; }
    prodOcupado = true;
    $("prodEnviar").disabled = true;
    avisoProd("");
    // Al instante: el texto y las fotos pasan de la caja a la conversación, para que se vea que ya salió.
    // Si falla, vuelven a la caja.
    const enviadas = prodAdjuntas;
    const mio = burbuja("yo", texto);
    if (enviadas.length) {
      const fila = nodo("div", "prod-adjuntas");
      fila.append(...enviadas.map((r) => foto(r, "Foto enviada", "prod-foto-mini")));
      mio.append(fila);
    }
    prodAdjuntas = [];
    $("prodTexto").value = "";
    autoalto($("prodTexto"));
    $("prodSubir").disabled = true;
    pintarAdjuntas();
    const pensando = burbuja("asistente", "Pensando", "pensando");
    // La clave se queda hasta que el mensaje sale bien: si falla la red y se vuelve a enviar, es la
    // misma operación y no se cobra dos veces.
    prodOp = prodOp || (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));
    try {
      const r = await llamarCatalogo({accion: "turno", op_id: prodOp, mensaje: texto, fotos: enviadas});
      prodBorrador = r.borrador;
      prodOp = null;
      avisoProd("");
      prodAcabaDeGuardar = false;
      // «Borra el chat» escrito: el servidor ya lo hizo y avisa con reset. Es lo mismo que el botón.
      prodAcabaDeReiniciar = !!r.reset;
      $("prodReiniciarConf").hidden = true;
      await pintarBorrador();
      await pintarAdjuntas();
      // El asistente pudo crear una columna: se vuelve a leer la lista.
      await cargarColumnasCat();
      pintarCatalogo();
    } catch (err) {
      pensando.remove();
      mio.remove();
      prodAdjuntas = enviadas;
      if (!$("prodTexto").value) $("prodTexto").value = texto;
      autoalto($("prodTexto"));
      await pintarAdjuntas();
      avisoProd(mensajeDeError(err) + (err.motivo ? "" : " Tu mensaje sigue escrito: vuelve a enviarlo."), true);
    } finally {
      prodOcupado = false;
      $("prodSubir").disabled = false;
      refrescarEnvioProd();
    }
  }

  // El botón «Reiniciar chat»: primero pregunta en la misma tarjeta; al confirmar, el servidor vacía el
  // hilo, el producto en curso y las fotos sueltas. Lo ya guardado y la lista «Por aprobar» no se tocan.
  async function reiniciarChatProductos() {
    if (prodOcupado) return;
    prodOcupado = true;
    $("prodReiniciarSi").disabled = true;
    try {
      const r = await llamarCatalogo({accion: "reiniciar"});
      prodBorrador = r.borrador;
      prodAdjuntas = [];
      prodOp = null;
      prodAcabaDeGuardar = false;
      prodAcabaDeReiniciar = true;
      $("prodTexto").value = "";
      autoalto($("prodTexto"));
      avisoProd("");
      $("prodReiniciarConf").hidden = true;
      await pintarBorrador();
      await pintarAdjuntas();
    } catch (err) {
      avisoProd(mensajeDeError(err), true);
    } finally {
      prodOcupado = false;
      $("prodReiniciarSi").disabled = false;
      refrescarEnvioProd();
    }
  }

  async function descartarBorrador() {
    if (prodOcupado) return;
    try {
      await llamarCatalogo({accion: "descartar"});
      const r = await llamarCatalogo({accion: "estado_borrador"});
      prodBorrador = r.borrador;
      prodAdjuntas = [];
      prodOp = null;
      prodAcabaDeGuardar = false;
      prodAcabaDeReiniciar = false;
      avisoProd("");
      await pintarBorrador();
      await pintarAdjuntas();
    } catch (err) {
      avisoProd(mensajeDeError(err), true);
    }
  }

  // ── Columnas de la tabla del catálogo ───────────────────────────────────
  // Foto y Producto van siempre al principio; Estado y Acciones, al final. Entre medio, las columnas base
  // (marca, precio, atributos, envío) y las que crea el dueño o el asistente: todas se mueven arrastrando el
  // encabezado. El dato de una columna propia vive en `atributos.<clave>` de cada producto; aquí solo se guarda
  // la lista (nombre, tipo, orden, si se ve) en la configuración del negocio.
  const COLS_BASE = [
    {key: "marca", label: "Marca"}, {key: "precio", label: "Precio / Oferta"},
    {key: "atributos", label: "Atributos"}, {key: "entrega", label: "Envío y condiciones"},
  ];
  const COLS_RESERVADAS = new Set(["foto", "producto", "nombre", "estado", "acciones", ...COLS_BASE.map((c) => c.key)]);
  const MAX_COLS_PROPIAS = 12;
  const claveCol = (t) => String(t ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().slice(0, 40);
  const nombreCol = (t) => String(t ?? "").replace(/\s+/g, " ").trim().slice(0, 30);

  function completarCols(guardadas) {
    const vistas = new Set();
    const salida = [];
    for (const c of Array.isArray(guardadas) ? guardadas : []) {
      if (!c || typeof c !== "object") continue;
      const key = String(c.key ?? "");
      const base = COLS_BASE.find((b) => b.key === key);
      if (vistas.has(key) || (!base && (!key || COLS_RESERVADAS.has(key) || key !== claveCol(key)))) continue;
      const label = base ? base.label : nombreCol(c.label);
      if (!label) continue;
      vistas.add(key);
      salida.push({key, label, base: !!base, tipo: base ? "texto" : (["texto", "numero", "lista"].includes(c.tipo) ? c.tipo : "texto"),
        visible: c.visible !== false, orden: Number.isFinite(Number(c.orden)) ? Number(c.orden) : 999});
    }
    salida.sort((x, y) => x.orden - y.orden);
    for (const b of COLS_BASE) if (!vistas.has(b.key)) salida.push({key: b.key, label: b.label, base: true, tipo: "texto", visible: true, orden: 999});
    return salida.slice(0, 16).map((c, i) => ({...c, orden: i + 1}));
  }

  let colsCat = completarCols([]);
  let colsDisponible = false;   // false mientras falte correr 420-columnas-del-catalogo.sql
  let colsApp = null;           // app_id de la fila de configuración, para saber por dónde escribir

  async function cargarColumnasCat() {
    const r = await db.from("lr_suite_agenda_config").select("app_id, columnas_catalogo").maybeSingle();
    if (r.error) { colsDisponible = false; colsCat = completarCols([]); return; }
    colsDisponible = true;
    colsApp = r.data?.app_id || null;
    colsCat = completarCols(r.data?.columnas_catalogo);
  }

  async function guardarColsCat() {
    const lista = colsCat.map((c, i) => ({key: c.key, label: c.label, tipo: c.tipo, visible: c.visible, base: c.base, orden: i + 1}));
    colsCat = completarCols(lista);
    const aviso = $("prodListaAviso");
    try {
      if (colsApp) {
        const r = await db.from("lr_suite_agenda_config").update({columnas_catalogo: lista}).eq("app_id", colsApp);
        if (r.error) throw r.error;
      } else {
        const r = await db.from("lr_suite_agenda_config")
          .insert({app_id: cuenta.tenant_id, tenant_id: cuenta.tenant_id, columnas_catalogo: lista}).select("app_id").maybeSingle();
        if (r.error) throw r.error;
        colsApp = r.data?.app_id || cuenta.tenant_id;
      }
      if (!aviso.querySelector("button")) aviso.textContent = "";
    } catch (err) {
      aviso.className = "pequeno aviso malo";
      aviso.textContent = "No se pudo guardar el orden de las columnas. " + mensajeDeError(err);
    }
  }

  const valorDeColumna = (a, key) => {
    const k = Object.keys(a || {}).find((x) => claveCol(x) === key);
    return k ? String(a[k] ?? "").trim() : "";
  };

  // Mueve `key` antes o después de `ref`.
  async function moverCol(key, ref, despues) {
    if (key === ref) return;
    const de = colsCat.findIndex((c) => c.key === key);
    if (de < 0 || !colsCat.some((c) => c.key === ref)) return;
    const [c] = colsCat.splice(de, 1);
    const a = colsCat.findIndex((x) => x.key === ref);
    colsCat.splice(despues ? a + 1 : a, 0, c);
    pintarCatalogo();
    await guardarColsCat();
  }

  // Un paso a la izquierda o a la derecha, saltando las columnas ocultas.
  async function pasoCol(key, delta) {
    const visibles = colsCat.filter((c) => c.visible);
    const i = visibles.findIndex((c) => c.key === key);
    const vecino = visibles[i + delta];
    if (i < 0 || !vecino) return;
    await moverCol(key, vecino.key, delta > 0);
  }

  function cerrarPanelCol() { $("colPanel").hidden = true; }

  function pintarCabeceraCatalogo() {
    const fila = $("prodCabecera");
    const th = (texto) => { const e = nodo("th", null, texto); e.scope = "col"; return e; };
    const celdas = [th("Foto"), th("Producto y descripción")];
    let soltando = null; // {key, despues}
    const limpiar = () => { for (const e of fila.querySelectorAll(".suelta-antes, .suelta-despues")) e.classList.remove("suelta-antes", "suelta-despues"); };
    for (const c of colsCat.filter((x) => x.visible)) {
      const e = th("");
      e.className = "col-mov";
      e.dataset.col = c.key;
      const caja = nodo("span", "col-th");
      caja.append(nodo("span", "col-nombre", c.label));
      if (colsDisponible) {
        e.draggable = true;
        e.title = "Arrastra para mover esta columna";
        const op = nodo("button", "col-btn", "▾");
        op.type = "button";
        op.setAttribute("aria-label", "Opciones de la columna " + c.label);
        op.addEventListener("click", (ev) => { ev.stopPropagation(); abrirPanelCol("editar", c); });
        caja.append(op);
        e.addEventListener("dragstart", (ev) => {
          ev.dataTransfer.effectAllowed = "move";
          ev.dataTransfer.setData("text/plain", c.key);
          e.classList.add("arrastrando");
        });
        e.addEventListener("dragend", () => { e.classList.remove("arrastrando"); limpiar(); soltando = null; });
        e.addEventListener("dragover", (ev) => {
          if (!fila.querySelector(".arrastrando") || e.classList.contains("arrastrando")) return;
          ev.preventDefault();
          const r = e.getBoundingClientRect();
          const despues = ev.clientX > r.left + r.width / 2;
          limpiar();
          e.classList.add(despues ? "suelta-despues" : "suelta-antes");
          soltando = {key: c.key, despues};
        });
        e.addEventListener("drop", (ev) => {
          ev.preventDefault();
          const origen = ev.dataTransfer.getData("text/plain");
          const destino = soltando;
          limpiar();
          soltando = null;
          if (origen && destino) moverCol(origen, destino.key, destino.despues);
        });
      }
      e.append(caja);
      celdas.push(e);
    }
    celdas.push(th("Estado"));
    const acc = th("");
    const cajaAcc = nodo("span", "col-th");
    cajaAcc.append(nodo("span", "col-nombre", "Acciones"));
    if (colsDisponible) {
      const mas = nodo("button", "col-btn col-mas", "+");
      mas.type = "button";
      mas.title = "Agregar una columna";
      mas.setAttribute("aria-label", "Agregar una columna a la tabla");
      mas.addEventListener("click", (ev) => { ev.stopPropagation(); abrirPanelCol("crear"); });
      cajaAcc.append(mas);
    }
    acc.append(cajaAcc);
    celdas.push(acc);
    fila.replaceChildren(...celdas);
  }

  // Un solo panel, fuera de la tabla (la tabla se desplaza y recortaría un menú): crea una columna o edita una.
  function abrirPanelCol(modo, col) {
    const p = $("colPanel");
    p.replaceChildren();
    p.hidden = false;
    const nota = nodo("p", "pequeno", "");
    const cierra = nodo("button", "boton sin-marco", "Cerrar");
    cierra.type = "button";
    cierra.addEventListener("click", cerrarPanelCol);
    const error = (t) => { nota.className = "pequeno aviso malo"; nota.textContent = t; };
    const boton = (texto, alClick, clase) => {
      const b = nodo("button", "boton" + (clase ? " " + clase : ""), texto);
      b.type = "button";
      b.addEventListener("click", alClick);
      return b;
    };
    const campoNombre = (valor) => {
      const l = nodo("label", "col-campo", "Nombre de la columna");
      const i = nodo("input");
      i.type = "text"; i.maxLength = 30; i.value = valor || "";
      i.placeholder = "Ej.: Uso, Tipo de pisada, Tonalidad";
      l.append(i);
      return [l, i];
    };
    if (modo === "crear") {
      p.append(nodo("h3", null, "Agregar una columna"));
      const [lNombre, iNombre] = campoNombre("");
      const lTipo = nodo("label", "col-campo", "Qué se guarda");
      const sTipo = nodo("select");
      for (const [v, t] of [["texto", "Texto"], ["lista", "Lista de opciones"], ["numero", "Número"]]) {
        const o = nodo("option", null, t);
        o.value = v;
        sTipo.append(o);
      }
      lTipo.append(sTipo);
      const crear = boton("Crear columna", async () => {
        const nombre = nombreCol(iNombre.value);
        const key = claveCol(nombre);
        if (!nombre || !key) return error("Escribe el nombre de la columna.");
        if (COLS_RESERVADAS.has(key)) return error("«" + nombre + "» ya es una columna de la tabla.");
        const ya = colsCat.find((c) => c.key === key);
        if (ya) {
          if (ya.visible) return error("Ya tienes una columna «" + ya.label + "».");
          ya.visible = true;
        } else {
          if (colsCat.filter((c) => !c.base).length >= MAX_COLS_PROPIAS) return error("Ya hay " + MAX_COLS_PROPIAS + " columnas propias, que es el máximo.");
          colsCat.push({key, label: nombre, base: false, tipo: sTipo.value, visible: true, orden: 999});
        }
        cerrarPanelCol();
        pintarCatalogo();
        await guardarColsCat();
      }, "primario");
      p.append(lNombre, lTipo, nota);
      const acciones = nodo("div", "col-acciones");
      acciones.append(crear, cierra);
      p.append(acciones);
      const ocultas = colsCat.filter((c) => !c.visible);
      if (ocultas.length) {
        p.append(nodo("p", "pequeno suave", "Columnas ocultas:"));
        const l = nodo("div", "col-acciones");
        for (const c of ocultas) l.append(boton("Mostrar «" + c.label + "»", async () => { c.visible = true; cerrarPanelCol(); pintarCatalogo(); await guardarColsCat(); }));
        p.append(l);
      }
      iNombre.focus();
      return;
    }
    p.append(nodo("h3", null, "Columna «" + col.label + "»"));
    if (!col.base) {
      const [lNombre, iNombre] = campoNombre(col.label);
      p.append(lNombre);
      p.append(boton("Guardar nombre", async () => {
        const nombre = nombreCol(iNombre.value);
        if (!nombre) return error("Escribe el nombre de la columna.");
        if (claveCol(nombre) !== col.key) return error("Solo puedes cambiar mayúsculas o tildes. Para otra palabra, crea una columna nueva.");
        col.label = nombre;
        cerrarPanelCol();
        pintarCatalogo();
        await guardarColsCat();
      }));
    }
    const acciones = nodo("div", "col-acciones");
    acciones.append(
      boton("‹ Mover a la izquierda", () => pasoCol(col.key, -1)),
      boton("Mover a la derecha ›", () => pasoCol(col.key, 1)),
      boton("Ocultar columna", async () => { col.visible = false; cerrarPanelCol(); pintarCatalogo(); await guardarColsCat(); }),
    );
    if (!col.base) {
      let seguro = false;
      const eliminar = boton("Eliminar columna", async () => {
        if (!seguro) {
          seguro = true;
          eliminar.textContent = "Sí, eliminar";
          nota.className = "pequeno suave";
          nota.textContent = "Los datos de tus productos no se pierden: se vuelven a ver en «Atributos».";
          return;
        }
        colsCat = colsCat.filter((c) => c.key !== col.key);
        cerrarPanelCol();
        pintarCatalogo();
        await guardarColsCat();
      });
      acciones.append(eliminar);
    }
    acciones.append(cierra);
    p.append(nota, acciones);
  }
  document.addEventListener("click", (ev) => { if (!ev.target.closest?.("#colPanel, .col-th")) cerrarPanelCol(); });

  // Una celda de la tabla. `etiqueta` es el título de la columna: en el celular la tabla se apila y cada
  // dato lleva su título delante (ver .prod-tabla en estilos.css).
  function celdaTabla(etiqueta, ...hijos) {
    const td = nodo("td");
    td.dataset.etiqueta = etiqueta;
    td.append(...hijos);
    return td;
  }

  function textoAtributos(a) {
    const v = Object.values(a || {}).filter(Boolean);
    return v.length ? v.join(" · ") : "";
  }

  // Lleva al chat para seguir con un producto: el asistente conoce el catálogo y lo edita por su id.
  function irAlChat(texto) {
    pestanaProductos("chat");
    $("prodHilo").scrollIntoView({block: "center", behavior: "smooth"});
    const t = $("prodTexto");
    if (texto) { t.value = texto; autoalto(t); refrescarEnvioProd(); }
    t.focus();
  }

  // Las celdas comunes a una fila de producto y a la del borrador.
  // Atributos como en una ficha: «Color: negro», una línea cada uno. Hasta dos; el resto, «+N más».
  // La marca tiene su propia columna: no se repite entre los atributos.
  const marcaDeAtributos = (a) => {
    const clave = Object.keys(a || {}).find((k) => k.toLowerCase() === "marca");
    return clave ? String(a[clave] || "").trim() : "";
  };

  const claveDeCategoria = (a) => Object.keys(a || {}).find((k) => /^(categor|tipo$)/i.test(k));

  // Atributos como etiquetas en una sola línea: primero color y talla, y el resto en «+N» (al pasar el cursor
  // se leen todos). La fila no crece por largos que sean.
  function atributosEnEtiquetas(a, excluir) {
    const peso = (k) => (/color/i.test(k) ? 0 : /talla/i.test(k) ? 1 : 2);
    const pares = Object.entries(a || {})
      .filter(([k, v]) => v && k.toLowerCase() !== "marca" && k !== claveDeCategoria(a) && !(excluir && excluir.has(claveCol(k))))
      .sort((x, y) => peso(x[0]) - peso(y[0]));
    if (!pares.length) return null;
    const caja = nodo("div", "prod-atributos");
    for (const [k, v] of pares.slice(0, 2)) {
      const e = nodo("span", "prod-atributo" + (/color/i.test(k) ? " color" : ""), String(v));
      e.title = k + ": " + v;
      caja.append(e);
    }
    if (pares.length > 2) {
      const mas = nodo("span", "prod-atributo mas", "+" + (pares.length - 2));
      mas.title = pares.slice(2).map(([k, v]) => k + ": " + v).join("\n");
      caja.append(mas);
    }
    return caja;
  }

  // El envío se corta en tres líneas en la tabla; el texto completo sale al pasar el cursor.
  function envioEnCelda(p) {
    const t = nodo("span", p.condiciones_entrega ? "prod-envio" : "suave", p.condiciones_entrega || (p.pendiente ? "Pendiente" : "Sin definir"));
    if (p.condiciones_entrega) t.title = p.condiciones_entrega;
    return t;
  }

  // Las celdas de una fila de la tabla. `p.pendiente` marca el borrador: lo que falta se lee «Por definir» / «Pendiente».
  function celdasDeProducto(p, estado) {
    const oferta = p.precio_oferta_pen != null && p.precio_oferta_pen !== "" && Number(p.precio_oferta_pen) < Number(p.precio_pen);
    const precio = nodo("div");
    if (Number.isFinite(Number(p.precio_pen)) && p.precio_pen !== null) {
      precio.append(nodo("p", "prod-precio", solesPrecio(oferta ? p.precio_oferta_pen : p.precio_pen)));
      if (oferta) precio.append(nodo("p", "pequeno suave", "Antes " + solesPrecio(p.precio_pen)));
    } else {
      precio.append(nodo("p", "suave", p.pendiente ? "Por definir" : "Falta el precio"));
    }
    const nombre = nodo("div");
    nombre.className = "prod-celda-nombre";
    const titulo = nodo("strong", null, p.nombre || "Sin nombre todavía");
    titulo.title = titulo.textContent;
    nombre.append(titulo);
    // Debajo, en una línea: marca y categoría; si no hay, la descripción.
    const categoria = claveDeCategoria(p.atributos);
    const sub = [marcaDeAtributos(p.atributos), categoria ? p.atributos[categoria] : ""].filter(Boolean).join(" · ") || p.descripcion_comercial;
    if (sub) {
      const linea = nodo("p", "pequeno suave", sub);
      linea.title = p.descripcion_comercial || sub;
      nombre.append(linea);
    }
    // Lo que tiene su propia columna no se repite entre los atributos.
    const propias = colsCat.filter((c) => !c.base && c.visible);
    const atributos = atributosEnEtiquetas(p.atributos, new Set(propias.map((c) => c.key))) || nodo("span", "suave", p.pendiente ? "Pendiente" : "Sin definir");
    const base = {
      marca: celdaTabla("Marca", marcaDeAtributos(p.atributos)
        ? nodo("strong", null, marcaDeAtributos(p.atributos))
        : nodo("span", "suave", p.pendiente ? "Pendiente" : "Sin marca")),
      precio: celdaTabla("Precio", precio),
      atributos: celdaTabla("Atributos", atributos),
      entrega: celdaTabla("Envío", envioEnCelda(p)),
    };
    const medio = colsCat.filter((c) => c.visible).map((c) => {
      if (c.base) return base[c.key];
      const v = valorDeColumna(p.atributos, c.key);
      return celdaTabla(c.label, v ? nodo("span", null, v) : nodo("span", "suave", p.pendiente ? "Pendiente" : "—"));
    });
    return [
      celdaTabla("Foto", foto(p.fotos?.[0], p.nombre, "prod-foto prod-foto-tabla")),
      celdaTabla("Producto", nombre),
      ...medio,
      // El estado va en palabras: no depende del color.
      celdaTabla("Estado", nodo("span", "prod-estado " + estado.clase, estado.texto)),
    ];
  }

  // Botón de solo ícono: lápiz, tres puntos…
  function botonIcono(trazos, etiqueta, alClick) {
    const b = nodo("button", "prod-icono-btn");
    b.type = "button";
    b.setAttribute("aria-label", etiqueta);
    b.title = etiqueta;
    b.append(iconoSvg(trazos, 19));
    if (alClick) b.addEventListener("click", alClick);
    return b;
  }
  const TRAZO_PUNTOS = ["M12 5h.01", "M12 12h.01", "M12 19h.01"];

  // Un solo menú abierto a la vez; se cierra al tocar fuera o con Escape.
  function cerrarMenus(salvo) {
    for (const l of document.querySelectorAll(".prod-menu-lista:not([hidden])")) {
      if (l === salvo) continue;
      l.hidden = true;
      l.previousElementSibling?.setAttribute("aria-expanded", "false");
    }
  }
  document.addEventListener("click", (ev) => { if (!ev.target.closest?.(".prod-menu")) cerrarMenus(null); });
  document.addEventListener("keydown", (ev) => { if (ev.key === "Escape") cerrarMenus(null); });

  function menuProducto(p, t) {
    const caja = nodo("div", "prod-menu");
    const abre = botonIcono(TRAZO_PUNTOS, "Más acciones de «" + p.nombre + "»");
    abre.setAttribute("aria-haspopup", "menu");
    abre.setAttribute("aria-expanded", "false");
    const lista = nodo("div", "prod-menu-lista");
    lista.hidden = true;
    lista.setAttribute("role", "menu");
    abre.addEventListener("click", () => {
      const abrir = lista.hidden;
      cerrarMenus(lista);
      lista.hidden = !abrir;
      abre.setAttribute("aria-expanded", String(abrir));
    });
    const item = (texto, alClick) => {
      const b = nodo("button", "prod-menu-item", texto);
      b.type = "button";
      b.setAttribute("role", "menuitem");
      b.addEventListener("click", () => { cerrarMenus(null); alClick(); });
      return b;
    };
    const falla = (err) => { $("prodListaAviso").className = "pequeno aviso malo"; $("prodListaAviso").textContent = mensajeDeError(err); };
    lista.append(
      item(p.activo ? "Marcar agotado" : "Volver a vender", async () => {
        try { await llamarCatalogo({accion: "estado", producto_id: p.id, activo: !p.activo}); await cargarListaProductos(); }
        catch (err) { falla(err); }
      }),
      item("Quitar del catálogo", () => {
        // Confirmar en el sitio: un toque de más no borra nada del catálogo.
        if (t.nextElementSibling?.classList.contains("prod-confirma-fila")) return;
        const fila = nodo("tr", "prod-confirma-fila");
        const td = nodo("td");
        td.colSpan = document.querySelectorAll("#prodCabecera th").length || 8;
        const pregunta = nodo("div", "prod-confirma");
        pregunta.append(nodo("p", null, "¿Quitar «" + p.nombre + "» de tu catálogo? Tu historial de ventas se conserva."));
        const si = nodo("button", "boton primario", "Sí, quitarlo");
        const no = nodo("button", "boton", "No");
        si.type = no.type = "button";
        no.addEventListener("click", () => fila.remove());
        si.addEventListener("click", async () => {
          si.disabled = true;
          try {
            await llamarCatalogo({accion: "archivar", producto_id: p.id});
            await cargarListaProductos();
            const aviso = $("prodListaAviso");
            aviso.className = "pequeno suave";
            aviso.textContent = "Quitaste «" + p.nombre + "». ";
            const deshacer = nodo("button", "boton", "Deshacer");
            deshacer.type = "button";
            deshacer.addEventListener("click", async () => {
              deshacer.disabled = true;
              try { await llamarCatalogo({accion: "archivar", producto_id: p.id, deshacer: true}); await cargarListaProductos(); }
              catch (err) { aviso.textContent = mensajeDeError(err); }
            });
            aviso.append(deshacer);
          } catch (err) { falla(err); }
        });
        pregunta.append(si, no);
        td.append(pregunta);
        fila.append(td);
        t.after(fila);
      }),
    );
    caja.append(abre, lista);
    return caja;
  }

  // «Sin pares» (stock 0) cuenta como agotado aunque siga marcado «En venta»; con 1 par se avisa.
  function estadoDeProducto(p) {
    if (!p.activo || p.stock_cantidad === 0) return {clase: "agotado", texto: "Agotado"};
    if (p.stock_cantidad === 1) return {clase: "ultimo", texto: "Último par"};
    const venta = {clase: "venta", texto: "En venta"};
    if (p.stock_cantidad > 1) venta.texto += " · " + p.stock_cantidad + " pares";
    return venta;
  }

  function tarjetaProducto(p) {
    const t = nodo("tr", estadoDeProducto(p).clase === "agotado" ? "agotado" : "");
    t.append(...celdasDeProducto(p, estadoDeProducto(p)));
    const acciones = nodo("div", "prod-acciones");
    acciones.append(botonIcono(TRAZO_LAPIZ, "Editar «" + p.nombre + "»", () => irAlChat("Quiero cambiar «" + p.nombre + "»: ")), menuProducto(p, t));
    t.append(celdaTabla("Acciones", acciones));
    return t;
  }

  // ── «Por aprobar» ───────────────────────────────────────────────────────
  // Los productos completos esperan aquí hasta que el dueño los aprueba; solo entonces bajan a la base y al
  // catálogo. Lo que se muestra lo escribió el dueño o el asistente: textContent siempre.
  let prodCampo = null;         // {id, clave}: el campo que se está editando
  let prodFotosAbierto = null;  // id de la tarjeta cuyo panel de fotos está abierto
  let prodEliminando = null;    // id de la tarjeta que pide confirmar «Eliminar»

  function avisoCola(texto, malo) {
    const a = $("prodColaAviso");
    a.className = "pequeno" + (malo ? " aviso malo" : " suave");
    a.textContent = texto || "";
  }

  async function accionCola(cuerpo, mensajeOk) {
    if (prodOcupado) return;
    prodOcupado = true;
    try {
      const r = await llamarCatalogo(cuerpo);
      prodBorrador = r.borrador;
      prodCampo = prodFotosAbierto = prodEliminando = null;
      await pintarBorrador();
      if (r.aprobados) await cargarListaProductos();
      const fallos = (r.fallos || []).length;
      avisoCola(fallos ? fallos + " no se pudo aprobar. Revisa su precio y su nombre." : (mensajeOk || ""), fallos > 0);
    } catch (err) {
      avisoCola(mensajeDeError(err), true);
    } finally {
      prodOcupado = false;
    }
  }

  // Cambia campos de una tarjeta («actual» o el id de la lista) y repinta solo el panel.
  async function editarFicha(id, campos) {
    if (prodOcupado) return false;
    prodOcupado = true;
    try {
      const r = await llamarCatalogo({accion: "editar_ficha", ficha_id: id, campos});
      prodBorrador = r.borrador;
      prodCampo = null;
      avisoCola("");
      await repintarPanel();
      return true;
    } catch (err) {
      avisoCola(mensajeDeError(err), true);
      return false;
    } finally {
      prodOcupado = false;
    }
  }

  // Los campos que tienen lápiz. `valor` es lo que se ve en el campo de edición; `tag`, la pastilla que se lee.
  const corto = (t, n) => (t.length > n ? t.slice(0, n - 1) + "…" : t);
  // Uso, pisada y tonalidad: listas cerradas, porque el agente de WhatsApp filtra por estos valores.
  const CLASIFICACION = [
    ["uso", "Uso", [["deportiva", "Deportiva"], ["vestir", "De vestir"], ["mixta", "Mixta"]]],
    ["pisada", "Pisada", [["neutra", "Neutra / normal"], ["pronador", "Pronador"], ["supinador", "Supinador"]]],
    ["tonalidad", "Tonalidad", [["oscura", "Oscura"], ["clara", "Clara"]]],
  ];
  const valorDeAtributo = (a, clave) => {
    const k = Object.keys(a || {}).find((x) => x.toLowerCase() === clave);
    return k ? String(a[k]) : "";
  };
  const textoDeOpcion = (opciones, v) => (opciones.find(([x]) => x === v) || [])[1] || "";
  // Estos campos solo salen en fichas con talla (calzado y ropa): no estorban en otros rubros.
  const esCalzado = (f) => Object.keys(f.atributos || {}).some((k) => /^(talla|uso|pisada|tonalidad)$/i.test(k));
  const CAMPOS_FICHA = [
    {clave: "nombre", etiqueta: "Nombre", valor: (f) => f.nombre || ""},
    {clave: "marca", etiqueta: "Marca", ayuda: "Ej.: Hoka, Brooks, Saucony",
      valor: (f) => marcaDeAtributos(f.atributos),
      tag: (f) => (marcaDeAtributos(f.atributos) ? {texto: "Marca: " + marcaDeAtributos(f.atributos)} : {texto: "Sin marca"})},
    {clave: "precio", etiqueta: "Precio",
      valor: (f) => (f.precio == null ? "" : String(f.precio)),
      tag: (f) => (f.precio == null ? {texto: "Falta precio", malo: true} : {texto: solesPrecio(f.precio)})},
    {clave: "oferta", etiqueta: "Oferta",
      valor: (f) => (f.oferta == null ? "" : String(f.oferta)),
      tag: (f) => (f.oferta == null ? {texto: "Sin oferta"} : {texto: "Oferta " + solesPrecio(f.oferta)})},
    {clave: "atributos", etiqueta: "Atributos", ayuda: "Ej.: Talla: M, L; Color: negro",
      valor: (f) => Object.entries(f.atributos || {}).map(([k, v]) => k + ": " + v).join("; "),
      tag: (f) => ({texto: corto(textoAtributos(f.atributos) || "Sin variantes", 26)})},
    {clave: "descripcion", etiqueta: "Descripción", ayuda: "Una o dos frases para vender el producto",
      valor: (f) => f.descripcion || "",
      tag: (f) => ({texto: f.descripcion ? "Descripción: " + corto(f.descripcion, 20) : "Sin descripción"})},
    {clave: "entrega", etiqueta: "Envío y condiciones",
      valor: (f) => f.entrega || "",
      tag: (f) => ({texto: f.entrega ? "Envío: " + corto(f.entrega, 20) : "Envío por definir"})},
    {clave: "disponible", etiqueta: "Estado", select: true,
      valor: (f) => (f.disponible === false ? "no" : "si"),
      tag: (f) => ({texto: f.disponible === false ? "Agotado" : "En venta"})},
    {clave: "stock", etiqueta: "Pares disponibles", ayuda: "Ej.: 3. Vacío = no llevo la cuenta",
      valor: (f) => (f.stock == null ? "" : String(f.stock)),
      tag: (f) => (f.stock == null ? {texto: "Pares sin controlar"}
        : f.stock === 0 ? {texto: "Sin pares", malo: true}
        : f.stock === 1 ? {texto: "Último par"} : {texto: f.stock + " pares"})},
    ...CLASIFICACION.map(([clave, etiqueta, opciones]) => ({
      clave, etiqueta, select: true, opciones: [["", "Sin definir"], ...opciones],
      visible: (f) => esCalzado(f),
      valor: (f) => valorDeAtributo(f.atributos, clave),
      tag: (f) => ({texto: etiqueta + ": " + (textoDeOpcion(opciones, valorDeAtributo(f.atributos, clave)) || "sin definir")})})),
  ];

  function repintarTarjetas() { pintarCola(); pintarVistaPrevia(); }

  // El lápiz de una pastilla: abre el campo para corregirlo ahí mismo.
  // Íconos de trazo fino (lápiz y papelera), dibujados con nodos SVG: se ven igual en todos los equipos.
  function iconoSvg(trazos, tam) {
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    for (const [k, v] of Object.entries({viewBox: "0 0 24 24", width: tam, height: tam, fill: "none", stroke: "currentColor",
      "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true"})) svg.setAttribute(k, v);
    for (const d of trazos) { const p = document.createElementNS(NS, "path"); p.setAttribute("d", d); svg.append(p); }
    return svg;
  }
  const TRAZO_LAPIZ = ["M17 3a2.83 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"];
  // Iconos de «Resultados de Venta» (mismo trazo fino que el resto).
  const TRAZO_RES = {
    telefono: ["M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z"],
    persona: ["M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2", "M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z"],
    check: ["M20 6L9 17l-5-5"],
    ojo: ["M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z", "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z"],
    etiqueta: ["M20.6 13.4l-7.2 7.2a2 2 0 0 1-2.8 0L2 12V2h10l8.6 8.6a2 2 0 0 1 0 2.8z", "M7 7h.01"],
    reloj: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z", "M12 6v6l4 2"],
    estrella: ["M12 2l3.1 6.3 6.9 1-5 4.9 1.2 6.9L12 17.8 5.8 21.1 7 14.2 2 9.3l6.9-1L12 2z"],
    consulta: ["M21 11.5a8.4 8.4 0 0 1-9 8.4 8.6 8.6 0 0 1-3.8-.9L3 21l1.9-5.2A8.4 8.4 0 1 1 21 11.5z"],
    carrito: ["M9 22a1 1 0 1 0 0-2 1 1 0 0 0 0 2z", "M20 22a1 1 0 1 0 0-2 1 1 0 0 0 0 2z", "M1 1h4l2.7 13.4a2 2 0 0 0 2 1.6h9.7a2 2 0 0 0 2-1.6L23 6H6"],
    caja: ["M21 8l-9-5-9 5v8l9 5 9-5V8z", "M3 8l9 5 9-5", "M12 13v8"],
    anular: ["M3 7v6h6", "M21 17a9 9 0 0 0-15-6.7L3 13"],
    billete: ["M2 6h20v12H2z", "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z", "M6 12h.01", "M18 12h.01"],
    personas: ["M16 20v-1.5A3.5 3.5 0 0 0 12.5 15h-5A3.5 3.5 0 0 0 4 18.5V20", "M10 11.2a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4z", "M19 20v-1.5a3.5 3.5 0 0 0-2.4-3.3", "M15.5 5.2a3.2 3.2 0 0 1 0 5.6"],
    rayo: ["M13 2L3 14h9l-1 8 10-12h-9l1-8z"],
    aviso: ["M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z", "M12 9v4", "M12 17h.01"],
  };
  // Un icono suelto, listo para poner junto a un texto.
  function iconoRes(clave, tam) {
    const s = iconoSvg(TRAZO_RES[clave], tam || 14);
    s.setAttribute("class", "ico-res");
    return s;
  }
  // Un dato pequeño con su icono: «🗨 Consultas: 2».
  function datoRes(clave, texto) {
    const d = nodo("span", "res-dato");
    d.append(iconoRes(clave, 14), texto);
    return d;
  }
  const TRAZO_MAS = ["M12 5v14", "M5 12h14"];
  const TRAZO_BURBUJA = ["M21 11.5a8.4 8.4 0 0 1-9 8.4 8.6 8.6 0 0 1-3.8-.9L3 21l1.9-5.2A8.4 8.4 0 1 1 21 11.5z", "M8 10h8", "M8 14h5"];
  const TRAZO_PAPELERA = ["M3 6h18", "M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6", "M10 11v6", "M14 11v6", "M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"];

  function botonLapiz(clase, texto, etiqueta, alClick) {
    const b = nodo("button", clase);
    b.type = "button";
    b.setAttribute("aria-label", etiqueta);
    b.title = etiqueta;
    if (texto) { const l = nodo("span", "prod-tag-lapiz"); l.append(iconoSvg(TRAZO_LAPIZ, 13)); b.append(l, nodo("span", null, texto)); }
    else b.append(iconoSvg(TRAZO_LAPIZ, 17));
    b.addEventListener("click", alClick);
    return b;
  }

  // El campo abierto para corregir, con Guardar y Cancelar. Enter guarda; Escape cancela.
  function editorCampo(def, f, id) {
    const fila = nodo("div", "prod-editor");
    fila.append(nodo("label", "prod-campo-etiqueta", def.etiqueta));
    let entrada;
    if (def.select) {
      entrada = nodo("select");
      for (const [v, t] of (def.opciones || [["si", "En venta"], ["no", "Agotado"]])) { const o = nodo("option", null, t); o.value = v; entrada.append(o); }
      entrada.value = def.valor(f);
    } else {
      entrada = nodo("input");
      entrada.type = "text";
      entrada.maxLength = def.clave === "entrega" || def.clave === "atributos" || def.clave === "descripcion" ? 300 : def.clave === "marca" ? 40 : 120;
      entrada.value = def.valor(f);
      if (def.clave === "precio" || def.clave === "oferta") entrada.inputMode = "decimal";
      if (def.ayuda) entrada.placeholder = def.ayuda;
    }
    entrada.setAttribute("aria-label", def.etiqueta);
    const ok = nodo("button", "boton primario", "Guardar");
    const no = nodo("button", "boton", "Cancelar");
    ok.type = no.type = "button";
    no.addEventListener("click", () => { prodCampo = null; repintarTarjetas(); });
    const guardar = async () => {
      let v = entrada.value;
      if (def.clave === "precio" || def.clave === "oferta") v = v.trim().replace(",", ".");
      if (def.clave === "disponible") v = v === "si";
      if (def.clave === "stock") v = v.trim();
      ok.disabled = true;
      if (!(await editarFicha(id, {[def.clave]: v}))) ok.disabled = false;
    };
    ok.addEventListener("click", guardar);
    entrada.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") { ev.preventDefault(); guardar(); }
      if (ev.key === "Escape") no.click();
    });
    const acciones = nodo("div", "prod-botones");
    acciones.append(ok, no);
    fila.append(entrada, acciones);
    // Ayuda con IA para lo que se redacta. La ficha la lee el servidor; aquí solo se dice cuál es.
    const claveIA = {nombre: "nombre_producto", descripcion: "descripcion_producto", entrega: "entrega_producto"}[def.clave];
    if (claveIA) adjuntarBotonIA(entrada, {campo: claveIA, fichaId: id, despuesDe: acciones});
    setTimeout(() => entrada.focus(), 0);
    return fila;
  }

  // Sube fotos nuevas y las pone en ESTA tarjeta (el chat no se entera: no son un mensaje).
  async function agregarFotosA(id, archivos) {
    if (prodOcupado) return;
    prodOcupado = true;
    avisoCola("Subiendo…");
    try {
      const rutas = [];
      for (const f of [...archivos].slice(0, MAX_FOTOS_TURNO)) {
        const r = await llamarCatalogo({accion: "subir_foto", base64: await achicar(f)});
        rutas.push(r.ruta);
      }
      const r = await llamarCatalogo({accion: "editar_ficha", ficha_id: id, campos: {fotos_agregar: rutas}});
      prodBorrador = r.borrador;
      avisoCola("");
      await repintarPanel();
    } catch (err) {
      avisoCola(mensajeDeError(err), true);
    } finally {
      prodOcupado = false;
    }
  }

  // La tarjeta se desvanece y se desliza, y su altura se cierra: las de abajo suben solas a ocupar su lugar.
  function salirTarjeta(el) {
    const quieto = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!el || quieto) return Promise.resolve();
    el.style.maxHeight = el.offsetHeight + "px";
    void el.offsetHeight;
    el.classList.add("saliendo");
    return new Promise((ok) => setTimeout(ok, 320));
  }

  // El orden de la lista «Por aprobar»: se arrastra con ⋮⋮ (o con las flechas ↑ ↓ sobre el asa).
  async function ordenarColaPor(ids) {
    if (prodOcupado || !prodBorrador) return;
    const por = new Map((prodBorrador.cola || []).map((c) => [c.id, c]));
    prodBorrador.cola = ids.map((x) => por.get(x)).filter(Boolean);
    pintarCola();
    prodOcupado = true;
    try {
      const r = await llamarCatalogo({accion: "ordenar_cola", ids});
      prodBorrador = r.borrador;
    } catch (err) {
      avisoCola(mensajeDeError(err), true);
    } finally {
      prodOcupado = false;
      pintarCola();
    }
  }
  let prodArrastrando = null;

  // Una pastilla compacta: foto con lápiz, título y micro-tags con lápiz, y Aprobar / Eliminar a la derecha.
  // Es la misma para el producto en curso («actual») y para los de la lista.
  function tarjetaFicha(f, id, listo) {
    const t = nodo("article", "prod-cola-item prod-pastilla" + (id === "actual" ? " en-curso" : ""));
    t.dataset.id = id;
    const fotos = f.fotos || [];

    if (id !== "actual") {
      const asa = nodo("button", "prod-arrastre");
      for (let k = 0; k < 6; k++) asa.append(nodo("i"));
      asa.type = "button";
      asa.setAttribute("aria-label", "Mover «" + (f.nombre || "producto") + "» (flechas arriba y abajo, o arrastrar)");
      asa.title = "Arrastra para cambiar el orden";
      asa.addEventListener("pointerdown", () => { t.draggable = true; });
      asa.addEventListener("pointerup", () => { t.draggable = false; });
      asa.addEventListener("keydown", (ev) => {
        if (ev.key !== "ArrowUp" && ev.key !== "ArrowDown") return;
        ev.preventDefault();
        const ids = (prodBorrador?.cola || []).map((c) => c.id);
        const k = ids.indexOf(id);
        const n = k + (ev.key === "ArrowUp" ? -1 : 1);
        if (k < 0 || n < 0 || n >= ids.length) return;
        [ids[k], ids[n]] = [ids[n], ids[k]];
        ordenarColaPor(ids).then(() => document.querySelector('#prodCola [data-id="' + id + '"] .prod-arrastre')?.focus());
      });
      t.addEventListener("dragstart", (ev) => { prodArrastrando = id; t.classList.add("arrastrando"); ev.dataTransfer.effectAllowed = "move"; ev.dataTransfer.setData("text/plain", id); });
      t.addEventListener("dragend", () => { prodArrastrando = null; t.draggable = false; t.classList.remove("arrastrando"); });
      t.addEventListener("dragover", (ev) => { if (prodArrastrando && prodArrastrando !== id) { ev.preventDefault(); t.classList.add("sobre"); } });
      t.addEventListener("dragleave", () => t.classList.remove("sobre"));
      t.addEventListener("drop", (ev) => {
        ev.preventDefault();
        t.classList.remove("sobre");
        if (!prodArrastrando || prodArrastrando === id) return;
        const ids = (prodBorrador?.cola || []).map((c) => c.id).filter((x) => x !== prodArrastrando);
        ids.splice(ids.indexOf(id), 0, prodArrastrando);
        ordenarColaPor(ids);
      });
      t.append(asa);
    }

    const marco = nodo("div", "prod-foto-marco");
    marco.append(fotos[0] ? foto(fotos[0], f.nombre, "prod-foto") : nodo("span", "prod-foto-vacia", "Sin foto"));
    marco.append(botonLapiz("prod-lapiz prod-lapiz-foto", "", "Cambiar las fotos", () => { prodFotosAbierto = prodFotosAbierto === id ? null : id; repintarTarjetas(); }));
    t.append(marco);

    const cuerpo = nodo("div", "prod-pastilla-cuerpo");
    const tit = nodo("div", "prod-pastilla-titulo");
    // El nombre se corrige tocándolo: es el mismo campo, sin un lápiz más que ocupe lugar.
    const nom = nodo("button", "prod-nombre", f.nombre || "Sin nombre todavía");
    nom.type = "button";
    nom.setAttribute("aria-label", "Editar nombre: " + (f.nombre || "sin nombre"));
    nom.title = "Editar nombre";
    nom.addEventListener("click", () => { prodCampo = {id, clave: "nombre"}; prodEliminando = null; repintarTarjetas(); });
    tit.append(nom);
    tit.append(nodo("span", "prod-etiqueta", "Borrador"));
    cuerpo.append(tit);
    const tags = nodo("div", "prod-tags");
    for (const def of CAMPOS_FICHA) {
      if (!def.tag) continue;
      if (def.visible && !def.visible(f)) continue;
      if (def.clave === "disponible" && f.disponible !== false) continue;   // «En venta» es lo normal: solo se marca «Agotado»
      const g = def.tag(f);
      const b = botonLapiz("prod-tag" + (g.malo ? " malo" : ""), g.texto, "Editar " + def.etiqueta.toLowerCase() + ": " + g.texto,
        () => { prodCampo = {id, clave: def.clave}; prodEliminando = null; repintarTarjetas(); });
      tags.append(b);
    }
    cuerpo.append(tags);

    const botones = nodo("div", "prod-botones prod-pastilla-acciones");
    const aprobar = nodo("button", "boton primario", "Aprobar");
    const eliminar = nodo("button", "boton prod-eliminar");
    eliminar.textContent = "Eliminar";
    const papelera = nodo("button", "boton prod-papelera");
    papelera.append(iconoSvg(TRAZO_PAPELERA, 19));
    papelera.setAttribute("aria-label", "Eliminar este producto");
    aprobar.type = eliminar.type = papelera.type = "button";
    aprobar.disabled = !listo;
    if (!listo) aprobar.title = "Falta el nombre o el precio";
    aprobar.addEventListener("click", async () => {
      if (prodOcupado) return;
      aprobar.disabled = true;
      await salirTarjeta(t);
      await accionCola(
        id === "actual" ? {accion: "aprobar", ficha_id: "actual", borrador_id: prodBorrador.borrador_id} : {accion: "aprobar", ficha_id: id},
        "Aprobado. Tu agente ya puede venderlo.");
    });
    const pedirEliminar = () => { prodEliminando = id; prodCampo = null; repintarTarjetas(); };
    eliminar.addEventListener("click", pedirEliminar);
    papelera.addEventListener("click", pedirEliminar);
    botones.append(aprobar, eliminar, papelera);
    cuerpo.append(botones);
    t.append(cuerpo);

    // Lo que se abre debajo ocupa todo el ancho de la pastilla.
    const abierto = prodCampo && prodCampo.id === id ? CAMPOS_FICHA.find((d) => d.clave === prodCampo.clave) : null;
    if (abierto) t.append(editorCampo(abierto, f, id));

    if (prodFotosAbierto === id) {
      const panel = nodo("div", "prod-fotos-panel");
      fotos.forEach((r, k) => {
        const c = nodo("div", "prod-adjunta");
        c.append(foto(r, f.nombre, "prod-foto-mini"));
        const acc = nodo("div", "prod-adjunta-acc");
        if (k > 0) {
          const primera = nodo("button", "prod-quitar", "Primera");
          primera.type = "button";
          primera.setAttribute("aria-label", "Poner esta foto de primera");
          primera.addEventListener("click", () => editarFicha(id, {fotos_primera: r}));
          acc.append(primera);
        }
        const quitar = nodo("button", "prod-quitar", "Quitar");
        quitar.type = "button";
        quitar.setAttribute("aria-label", "Quitar esta foto");
        quitar.addEventListener("click", () => editarFicha(id, {fotos_quitar: [r]}));
        acc.append(quitar);
        c.append(acc);
        panel.append(c);
      });
      const mas = nodo("button", "boton", "+ Agregar fotos");
      mas.type = "button";
      const archivos = nodo("input");
      archivos.type = "file";
      archivos.accept = "image/jpeg,image/png,image/webp";
      archivos.multiple = true;
      archivos.hidden = true;
      archivos.addEventListener("change", () => { if (archivos.files.length) agregarFotosA(id, archivos.files); });
      mas.addEventListener("click", () => archivos.click());
      panel.append(mas, archivos);
      t.append(panel);
    }

    if (prodEliminando === id) {
      const q = nodo("div", "prod-confirma");
      q.append(nodo("p", null, "¿Eliminar este producto? No se guarda en tu catálogo."));
      const si = nodo("button", "boton primario", "Sí, eliminarlo");
      const no = nodo("button", "boton", "No");
      si.type = no.type = "button";
      no.addEventListener("click", () => { prodEliminando = null; repintarTarjetas(); });
      si.addEventListener("click", async () => {
        await salirTarjeta(t);
        if (id === "actual") { prodEliminando = null; await descartarBorrador(); await cargarListaProductos(); }
        else await accionCola({accion: "quitar", ficha_id: id}, "Lo eliminaste de la lista.");
      });
      q.append(si, no);
      t.append(q);
    }
    return t;
  }

  async function pintarCola() {
    const cola = prodBorrador?.cola || [];
    $("prodColaCaja").hidden = cola.length === 0;
    $("prodColaN").textContent = cola.length ? "(" + cola.length + ")" : "";
    $("prodAprobarTodos").hidden = cola.length < 2;
    ponerZonaCarga();
    if (!cola.length) { $("prodCola").replaceChildren(); return; }
    await firmarFotos(cola.flatMap((c) => c.producto?.fotos || []));
    $("prodCola").replaceChildren(...cola.map((c) => tarjetaFicha(c.producto || {nombre: "", fotos: []}, c.id, !!c.producto)));
  }

  // La fila «Borrador»: lo que la ficha lleva reunido aunque todavía no se pueda guardar. Si el dueño
  // cierra la ventana a mitad, esto sigue ahí y el asistente retoma por el paso que falta.
  async function pintarFilaBorrador() {
    const b = prodBorrador;
    const f = b?.ficha;
    const hay = !!f && !!(f.nombre || f.precio || (f.fotos || []).length || Object.keys(f.atributos || {}).length);
    const caja = $("prodFilaBorrador");
    const bloque = $("prodProgreso");
    bloque.hidden = !hay;
    if (!hay) { caja.replaceChildren(); pintarCatalogo(); return; }
    const pr = b.progreso || {paso: 1, total: 6, pct: 0};
    $("prodProgresoTexto").textContent = "Paso " + pr.paso + " de " + pr.total + " · Completitud del producto: " + pr.pct + "%";
    $("prodBarra").setAttribute("aria-valuenow", String(pr.pct));
    $("prodBarraRelleno").style.width = pr.pct + "%";
    // Cada dato en palabras y con marca: no depende solo del color.
    const nombres = ["Foto y nombre", "Precio y oferta", "Variantes", "Entrega", "Disponibilidad"];
    $("prodChips").replaceChildren(...nombres.map((n, k) => {
      const hecho = !!(pr.hechos || [])[k];
      return nodo("li", "prod-chip" + (hecho ? " hecho" : ""), (hecho ? "✓ " : "") + n);
    }));

    await firmarFotos(f.fotos);
    const fila = nodo("tr", "prod-borrador-fila");
    fila.append(...celdasDeProducto({
      nombre: f.nombre || "Producto en creación…", descripcion_comercial: "Borrador · paso " + pr.paso + " de " + pr.total, precio_pen: f.precio, precio_oferta_pen: f.oferta,
      atributos: f.atributos, condiciones_entrega: f.entrega, fotos: f.fotos,
      pendiente: true,
    }, {clase: "incompleto", texto: "Incompleto"}));
    const completar = nodo("button", "boton prod-continuar", "Continuar");
    completar.type = "button";
    completar.addEventListener("click", () => irAlChat(""));
    const accionesB = nodo("div", "prod-acciones");
    accionesB.append(completar, botonIcono(TRAZO_LAPIZ, "Seguir con este producto en el chat", () => irAlChat("")));
    fila.append(celdaTabla("Acciones", accionesB));
    caja.replaceChildren(fila);
    pintarCatalogo();
  }

  async function cargarListaProductos() {
    // Sin filtro por negocio: lo hace la política de la base.
    const pedir = (columnas) => db.from("lr_agente_productos").select(columnas)
      .is("archivado_at", null).order("created_at", {ascending: false}).limit(200);
    const base = "id, nombre, descripcion_comercial, precio_pen, precio_oferta_pen, atributos, fotos, activo";
    let {data, error} = await pedir(base + ", condiciones_entrega, stock_cantidad");
    // Mientras una columna nueva (entrega, stock) no exista en la base, la tabla sigue funcionando sin ella.
    if (error && /stock_cantidad/.test(error.message || "")) ({data, error} = await pedir(base + ", condiciones_entrega"));
    if (error && /condiciones_entrega/.test(error.message || "")) ({data, error} = await pedir(base));
    const aviso = $("prodListaAviso");
    if (error) {
      aviso.className = "pequeno aviso malo";
      aviso.textContent = "No pudimos cargar tus productos. Toca «Actualizar» para reintentar.";
      return;
    }
    if (!aviso.querySelector("button")) aviso.textContent = "";
    await firmarFotos((data || []).map((p) => p.fotos?.[0]));
    await cargarColumnasCat();
    prodDatos = data || [];
    pintarCatalogo();
  }

  // Lo que se ve en la tabla según la pestaña y lo que se busque. Todo en el navegador: son hasta 200 filas.
  function pintarCatalogo() {
    pintarCabeceraCatalogo();
    const q = $("prodBuscar").value.trim().toLowerCase();
    const coincide = (nombre) => !q || String(nombre || "").toLowerCase().includes(q);
    const f = prodFiltro;
    const visibles = prodDatos.filter((p) =>
      coincide(p.nombre) && (f === "todos" || (f === "venta" && p.activo) || (f === "agotados" && !p.activo)));
    $("prodFilas").replaceChildren(...visibles.map(tarjetaProducto));
    // La fila Borrador acompaña a «Todos» y a «Borradores».
    const filaBorrador = $("prodFilaBorrador");
    const borrador = prodBorrador?.ficha;
    const quiereBorrador = (f === "todos" || f === "borradores") && coincide(borrador?.nombre);
    filaBorrador.hidden = !quiereBorrador;
    const hayBorrador = !$("prodProgreso").hidden && quiereBorrador;
    const vacio = $("prodVacio");
    vacio.hidden = visibles.length > 0 || hayBorrador;
    vacio.textContent = prodDatos.length === 0 && !q
      ? "Todavía no tienes productos. Sube una foto y cuéntame qué es: en un minuto tienes el primero."
      : "No hay productos que coincidan con lo que elegiste.";
    ponerZonaCarga();
  }

  // La zona del asistente de carga (chat y vista previa) se pliega cuando ya hay productos y no queda
  // nada a medias ni por aprobar: lo que se mira entonces es la tabla. La persona la abre y la cierra
  // con la barra de arriba, y lo que elija se respeta hasta que recargue la página.
  let cargaAbierta = null; // null: la decide la pantalla
  function ponerZonaCarga() {
    const hayProductos = prodDatos.length > 0;
    const enCurso = (prodBorrador?.cola || []).length > 0 || !$("prodProgreso").hidden;
    const abierta = !hayProductos || (cargaAbierta ?? enCurso);
    $("prodArriba").hidden = !abierta;
    $("prodCargaBarra").hidden = !hayProductos;
    const boton = $("prodCargaToggle");
    boton.setAttribute("aria-expanded", String(abierta));
    boton.replaceChildren(
      document.createTextNode(abierta ? "Ocultar el asistente de carga " : "Cargar más productos con el asistente "),
      nodo("span", "", abierta ? "▴" : "▾"),
    );
    boton.lastChild.setAttribute("aria-hidden", "true");
  }
  $("prodCargaToggle").addEventListener("click", () => {
    cargaAbierta = $("prodArriba").hidden;
    ponerZonaCarga();
  });

  async function cargarProductos() {
    try {
      const r = await llamarCatalogo({accion: "estado_borrador"});
      prodBorrador = r.borrador;
      await pintarBorrador();
    } catch (err) {
      avisoProd(mensajeDeError(err), true);
    }
    await pintarAdjuntas();
    await cargarListaProductos();
  }

  function pestanaProductos(cual) {
    $("prodLayout").dataset.pestana = cual;
    for (const [id, c] of [["prodTabChat", "chat"], ["prodTabLista", "lista"]]) {
      $(id).classList.toggle("activa", c === cual);
      $(id).setAttribute("aria-selected", c === cual ? "true" : "false");
    }
  }
  $("prodTabChat").addEventListener("click", () => pestanaProductos("chat"));
  $("prodTabLista").addEventListener("click", () => pestanaProductos("lista"));
  $("prodSubir").addEventListener("click", () => $("prodArchivos").click());
  $("prodArchivos").addEventListener("change", (ev) => { if (ev.target.files.length) subirFotos(ev.target.files); });
  $("formProd").addEventListener("submit", enviarProd);
  $("prodReiniciar").addEventListener("click", () => {
    if (prodOcupado) return;
    const conf = $("prodReiniciarConf");
    conf.hidden = !conf.hidden;
    if (!conf.hidden) $("prodReiniciarNo").focus();
  });
  $("prodReiniciarNo").addEventListener("click", () => { $("prodReiniciarConf").hidden = true; $("prodReiniciar").focus(); });
  $("prodReiniciarSi").addEventListener("click", reiniciarChatProductos);
  $("prodTexto").addEventListener("input", () => { autoalto($("prodTexto")); refrescarEnvioProd(); });
  // Enter envía y Mayús+Enter baja de línea, como en cualquier chat.
  $("prodTexto").addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) { ev.preventDefault(); $("formProd").requestSubmit(); }
  });
  for (const b of document.querySelectorAll(".prod-filtro")) {
    b.addEventListener("click", () => {
      prodFiltro = b.dataset.filtro;
      for (const x of document.querySelectorAll(".prod-filtro")) {
        x.classList.toggle("activo", x === b);
        x.setAttribute("aria-pressed", x === b ? "true" : "false");
      }
      pintarCatalogo();
    });
  }
  $("prodBuscar").addEventListener("input", pintarCatalogo);
  // «Agregar producto»: con un borrador a medias se pregunta antes de descartarlo.
  $("prodNuevo").addEventListener("click", () => {
    if (!$("prodProgreso").hidden) { $("prodConfirmaNuevo").hidden = false; return; }
    irAlChat("");
  });
  $("prodNuevoNo").addEventListener("click", () => { $("prodConfirmaNuevo").hidden = true; });
  $("prodNuevoSi").addEventListener("click", async () => {
    $("prodConfirmaNuevo").hidden = true;
    await descartarBorrador();
    irAlChat("");
  });
  $("prodAprobarTodos").addEventListener("click", async () => {
    if (prodOcupado) return;
    for (const t of document.querySelectorAll("#prodCola .prod-cola-item")) salirTarjeta(t);
    await new Promise((ok) => setTimeout(ok, 330));
    await accionCola({accion: "aprobar_todos"}, "Aprobaste todos. Ya están en tu catálogo.");
  });

  // El asistente y la vista previa miden lo que queda de pantalla bajo la barra de arriba; el catálogo queda debajo.
  // Se mide contra la VENTANA, nunca contra la propia vista: si dependiera de su contenido, cada medida
  // la agrandaría y la página no terminaría nunca de crecer.
  const vistaProd = $("vistaProductos");
  function ajustarAltoProductos() {
    const arriba = vistaProd.querySelector(".prod-arriba");
    if (vistaProd.hidden || !arriba) return;
    const y = arriba.getBoundingClientRect().top + window.scrollY;
    arriba.style.setProperty("--prod-alto", Math.max(window.innerHeight - y - 16, 480) + "px");
  }
  window.addEventListener("resize", ajustarAltoProductos);
  window.addEventListener("hashchange", () => setTimeout(ajustarAltoProductos, 0));
  if (window.ResizeObserver) new ResizeObserver(ajustarAltoProductos).observe(document.querySelector(".superior"));
  setTimeout(ajustarAltoProductos, 0);

  // ── Anuncios (Meta Ads, solo lectura) ──────────────────────────────────
  //
  // El permiso de Meta se pide con la ventana de Facebook y devuelve un `code` de un solo uso; el canje
  // y el token viven en `anuncios-meta`, nunca aquí. Lo que se pinta (nombres de anuncios, campañas)
  // lo escribió alguien en Meta: `textContent` siempre.
  const anu = {dias: 7, ocupado: false};

  async function llamarAnuncios(cuerpo) {
    const {data: {session}} = await db.auth.getSession();
    const r = await fetch(cfg.url + "/functions/v1/anuncios-meta", {
      method: "POST",
      headers: {Authorization: "Bearer " + (session?.access_token || ""), "content-type": "application/json"},
      body: JSON.stringify(cuerpo),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.ok) {
      const e = new Error(j.error || "No se pudo completar. Inténtalo de nuevo.");
      e.reconectar = j.reconectar === true;
      throw e;
    }
    return j;
  }

  function avisoAnu(texto, malo) {
    const a = $("anuAviso");
    a.className = "pequeno" + (malo ? " aviso malo" : " suave");
    a.textContent = texto || "";
  }

  // Meta entrega el gasto en la moneda de la cuenta: en soles se escribe «S/», en otra, el código.
  function dineroAnu(valor, moneda) {
    if (!moneda || moneda === "PEN") return solesPrecio(valor);
    const n = Number(valor) || 0;
    return moneda + " " + n.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }

  // Misma regla que `veredicto` de _compartido/anuncios.js: solo hechos, nunca «rentable».
  function veredictoAnu(a) {
    if (a.ventas > 0) return {clave: "ventas", texto: a.ventas === 1 ? "Te trajo 1 venta" : "Te trajo " + a.ventas + " ventas"};
    if (a.clientes > 0 || a.mensajes > 0) return {clave: "mensajes", texto: "Trae mensajes, todavía sin ventas confirmadas"};
    if (a.gasto > 0) return {clave: "nada", texto: "Gastó y no trajo mensajes"};
    return {clave: "sin_datos", texto: "Sin movimiento en estos días"};
  }

  function pintarAnuncios(r) {
    const m = r.moneda;
    const t = r.totales;
    $("anuCuenta").textContent = "Cuenta conectada: " + (r.cuenta || "—") +
      (r.ultima_sync ? " · Actualizado " + new Date(r.ultima_sync).toLocaleString("es-PE", {timeZone: "America/Lima", dateStyle: "short", timeStyle: "short"}) : "");
    $("anuGasto").textContent = dineroAnu(t.gasto, m);
    $("anuMensajes").textContent = String(t.mensajes);
    $("anuVentas").textContent = String(t.ventas);
    $("anuIngresos").textContent = t.ventas ? "Por " + solesPrecio(t.ingresos) : "Confirmadas por ti";
    $("anuCosto").textContent = t.costoPorVenta == null ? "—" : dineroAnu(t.costoPorVenta, m);
    $("anuVacio").hidden = r.filas.length > 0;
    $("anuLista").replaceChildren(...r.filas.map((a) => {
      const v = veredictoAnu(a);
      const fila = nodo("article", "anu-fila");
      fila.append(nodo("h4", null, a.nombre));
      if (a.campana) fila.append(nodo("p", "anu-campana", "Campaña: " + a.campana));
      fila.append(nodo("span", "anu-veredicto " + v.clave, v.texto));
      const num = nodo("dl", "anu-numeros");
      const dato = (et, val) => { const d = nodo("div"); d.append(nodo("dt", null, et), nodo("dd", null, val)); num.append(d); };
      dato("Gastaste", dineroAnu(a.gasto, m));
      dato("Mensajes", String(a.mensajes));
      dato("Ventas", a.ventas ? a.ventas + " · " + solesPrecio(a.ingresos) : "0");
      dato("Costo por venta", a.ventas ? dineroAnu(a.gasto / a.ventas, m) : "—");
      fila.append(num);
      return fila;
    }));
  }

  function mostrarAnu(cual) {
    $("anuConectar").hidden = cual !== "conectar";
    $("anuElegir").hidden = cual !== "elegir";
    $("anuPanel").hidden = cual !== "panel";
  }

  function pintarCuentasAnu(lista) {
    $("anuCuentas").replaceChildren(...lista.map((c) => {
      const b = nodo("button", "boton", c.nombre + (c.moneda ? " (" + c.moneda + ")" : ""));
      b.type = "button";
      b.addEventListener("click", async () => {
        if (anu.ocupado) return;
        anu.ocupado = true;
        avisoAnu("Guardando…");
        try {
          await llamarAnuncios({accion: "elegir", ad_account_id: c.id});
          await cargarAnuncios(true);
        } catch (err) {
          avisoAnu(mensajeDeError(err), true);
        } finally {
          anu.ocupado = false;
        }
      });
      return b;
    }));
  }

  async function cargarAnuncios(forzar) {
    avisoAnu("");
    try {
      const e = await llamarAnuncios({accion: "estado"});
      $("anuSoloAdmin").hidden = e.puede_cambiar;
      $("anuBotonConectar").hidden = !e.puede_cambiar;
      if (e.estado === "elegir_cuenta") {
        const c = await llamarAnuncios({accion: "cuentas"});
        pintarCuentasAnu(c.cuentas);
        return mostrarAnu("elegir");
      }
      if (!e.conectado) {
        mostrarAnu("conectar");
        if (e.estado === "error") avisoAnu("Meta pide que vuelvas a conectar tu cuenta de anuncios.", true);
        return;
      }
      mostrarAnu("panel");
      $("anuActualizar").hidden = $("anuDesconectar").hidden = !e.puede_cambiar;
      // Si hace más de 6 horas que no se actualiza, se actualiza solo al entrar.
      const vieja = !e.ultima_sync || Date.now() - Date.parse(e.ultima_sync) > 6 * 3600 * 1000;
      if (e.puede_cambiar && (forzar || vieja)) {
        avisoAnu("Trayendo tus anuncios de Meta…");
        try { await llamarAnuncios({accion: "actualizar"}); } catch (err) {
          if (err.reconectar) return cargarAnuncios();
          avisoAnu(mensajeDeError(err), true);
        }
      }
      const r = await llamarAnuncios({accion: "resultados", dias: anu.dias});
      pintarAnuncios(r);
      if (!$("anuAviso").classList.contains("malo")) avisoAnu("");
    } catch (err) {
      avisoAnu(mensajeDeError(err), true);
    }
  }

  async function conectarAnuncios() {
    if (anu.ocupado) return;
    const meta = window.LR_AGENTE_CONFIG?.meta;
    if (!meta?.appId) return avisoAnu("La conexión con Meta todavía no está configurada en este sitio.", true);
    anu.ocupado = true;
    $("anuBotonConectar").disabled = true;
    avisoAnu("Abriendo la ventana de Meta…");
    try {
      const FB = await cargarSdkDeMeta(meta.appId);
      const opciones = meta.adsConfigId
        ? {config_id: meta.adsConfigId, response_type: "code", override_default_response_type: true}
        : {scope: "ads_read", response_type: "code", override_default_response_type: true};
      const respuesta = await new Promise((resolver) => FB.login(resolver, opciones));
      const code = respuesta?.authResponse?.code;
      if (!code) { avisoAnu("No se completó la conexión. Puedes intentarlo cuando quieras."); return; }
      avisoAnu("Conectando…");
      const r = await llamarAnuncios({accion: "conectar", code});
      if (r.cuentas && r.cuentas.length) { pintarCuentasAnu(r.cuentas); mostrarAnu("elegir"); avisoAnu(""); }
      else await cargarAnuncios(true);
    } catch (err) {
      avisoAnu(err.message === "bloqueado"
        ? "No se pudo cargar la ventana de Meta. Suele ser un bloqueador de anuncios: desactívalo para este sitio."
        : mensajeDeError(err), true);
    } finally {
      anu.ocupado = false;
      $("anuBotonConectar").disabled = false;
    }
  }

  $("anuBotonConectar").addEventListener("click", conectarAnuncios);
  $("anuActualizar").addEventListener("click", async () => {
    if (anu.ocupado) return;
    anu.ocupado = true;
    $("anuActualizar").disabled = true;
    await cargarAnuncios(true);
    anu.ocupado = false;
    $("anuActualizar").disabled = false;
  });
  $("anuDesconectar").addEventListener("click", () => {
    if ($("anuPanel").querySelector(".prod-confirma")) return;
    const pregunta = nodo("div", "prod-confirma");
    pregunta.append(nodo("p", null, "¿Desconectar tu cuenta de anuncios? Se borra el permiso; lo que ya se trajo se conserva."));
    const si = nodo("button", "boton primario", "Sí, desconectar");
    const no = nodo("button", "boton", "No");
    si.type = no.type = "button";
    no.addEventListener("click", () => pregunta.remove());
    si.addEventListener("click", async () => {
      si.disabled = true;
      try { await llamarAnuncios({accion: "desconectar"}); await cargarAnuncios(); }
      catch (err) { avisoAnu(mensajeDeError(err), true); }
    });
    pregunta.append(si, no);
    $("anuPanel").prepend(pregunta);
  });
  for (const b of document.querySelectorAll("#anuPanel .res-filtro")) {
    b.addEventListener("click", async () => {
      anu.dias = Number(b.dataset.dias);
      for (const x of document.querySelectorAll("#anuPanel .res-filtro")) {
        x.classList.toggle("activo", x === b);
        x.setAttribute("aria-pressed", x === b ? "true" : "false");
      }
      try { pintarAnuncios(await llamarAnuncios({accion: "resultados", dias: anu.dias})); } catch (err) { avisoAnu(mensajeDeError(err), true); }
    });
  }

  // ── Resultados de Venta y pedidos ───────────────────────────────────────
  //
  // Lo que se lee (resultados, pedidos, líneas, catálogo) viene directo de la base con las reglas de
  // acceso de cada cuenta. Lo que se ESCRIBE pasa por `gestionar-pedidos`, que comprueba el rol y deja
  // que la base calcule el total: aquí nunca se manda el importe de una venta, solo el descuento.
  // Los totales de la pantalla son para que la persona vea lo mismo que se va a guardar.

  let resPeriodo = "hoy";
  let resCatalogo = [];                  // productos activos, para agregar a un pedido
  let ed = null;                         // el pedido que se está revisando
  let anulando = null;                   // la venta o pedido que se va a anular
  let resOcupado = false;
  const esDueno = () => !!cuenta && (cuenta.rol === "admin" || cuenta.rol === "agencia");

  const centimos = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
  const subtotalRes = (lineas) => centimos(lineas.reduce((s, l) => s + l.cantidad * l.precio, 0));
  const precioDeHoy = (p) =>
    p.precio_oferta_pen != null && Number(p.precio_oferta_pen) > 0 && Number(p.precio_oferta_pen) < Number(p.precio_pen)
      ? Number(p.precio_oferta_pen) : Number(p.precio_pen);
  const ETIQUETA_PAGO = {yape: "Yape", plin: "Plin", transferencia: "Transferencia", efectivo: "Efectivo", otro: "Otro", mercadopago: "Mercado Pago"};

  function haceCuanto(iso) {
    const min = Math.floor((Date.now() - Date.parse(iso)) / 60000);
    if (!Number.isFinite(min) || min < 0) return "";
    if (min < 1) return "hace un momento";
    if (min < 60) return "hace " + min + " min";
    const h = Math.floor(min / 60);
    if (h < 24) return "hace " + h + " h";
    const d = Math.floor(h / 24);
    return d === 1 ? "hace 1 día" : "hace " + d + " días";
  }

  async function llamarPedidos(cuerpo) {
    const {data: {session}} = await db.auth.getSession();
    const r = await fetch(cfg.url + "/functions/v1/gestionar-pedidos", {
      method: "POST",
      headers: {Authorization: "Bearer " + (session?.access_token || ""), "content-type": "application/json"},
      body: JSON.stringify(cuerpo),
    });
    const respuesta = await r.json().catch(() => ({}));
    if (!r.ok || !respuesta.ok) throw new Error(respuesta.error || "No se pudo completar. Inténtalo de nuevo.");
    return respuesta;
  }

  function avisoRes(id, texto, malo) {
    const a = $(id);
    a.className = "pequeno" + (malo ? " aviso malo" : " suave");
    a.textContent = texto || "";
  }

  async function contarPendientes() {
    if (!cuenta?.tenant_id || modoActual() !== "ecommerce") return;
    const {count} = await db.from("lr_agente_pedidos").select("id", {count: "exact", head: true})
      .eq("tenant_id", cuenta.tenant_id).eq("estado", "pendiente");
    const c = $("resContador");
    c.hidden = !count;
    c.textContent = count ? String(count) : "";
    c.setAttribute("aria-label", count + (count === 1 ? " pedido por atender" : " pedidos por atender"));
  }

  async function cargarResultados() {
    avisoRes("resAviso", "");
    try {
      const {data, error} = await db.rpc("lr_agente_resultados_venta", {p_tenant: cuenta.tenant_id, p_periodo: resPeriodo});
      if (error) throw error;
      $("resConsultados").textContent = miles(data.productos_consultados);
      $("resListos").textContent = miles(data.clientes_listos);
      $("resConfirmados").textContent = miles(data.pedidos_confirmados);
      $("resVentas").textContent = solesPrecio(data.ventas_estimadas_pen);
      await pintarRanking(data.ranking || []);
    } catch (err) {
      avisoRes("resAviso", "No se pudieron cargar los resultados. Inténtalo de nuevo.", true);
    }
  }

  async function pintarRanking(filas) {
    const activos = filas.filter((f) => f.consultas || f.intenciones || f.unidades).slice(0, 10);
    $("resRankingVacio").hidden = activos.length > 0;
    await firmarFotos(activos.map((f) => f.foto).filter(Boolean));
    $("resRanking").replaceChildren(...activos.map((f, i) => {
      const li = nodo("li", "res-fila");
      const puesto = nodo("span", "res-puesto" + (i === 0 ? " primero" : ""));
      puesto.append(iconoRes("estrella", 20), nodo("span", null, "#" + (i + 1)));
      li.append(puesto);
      li.append(f.foto ? foto(f.foto, f.nombre, "res-foto") : nodo("span", "res-foto res-sin-foto", "Sin foto"));
      const t = nodo("div", "res-datos");
      t.append(
        nodo("b", null, f.nombre),
        nodo("span", "suave", solesPrecio(f.precio_pen)),
      );
      const metas = nodo("span", "res-meta pequeno");
      metas.append(
        datoRes("consulta", "Consultas: " + f.consultas),
        datoRes("carrito", "Quieren comprarlo: " + f.intenciones),
        datoRes("caja", "Vendidos: " + f.unidades + (f.unidades === 1 ? " unidad" : " unidades")));
      t.append(metas);
      li.append(t);
      return li;
    }));
  }

  async function leerLineas(ids) {
    if (!ids.length) return new Map();
    const {data} = await db.from("lr_agente_pedido_lineas")
      .select("pedido_id, producto_id, nombre_snapshot, cantidad, precio_unitario_pen")
      .eq("tenant_id", cuenta.tenant_id).in("pedido_id", ids);
    const mapa = new Map();
    for (const l of data || []) {
      if (!mapa.has(l.pedido_id)) mapa.set(l.pedido_id, []);
      mapa.get(l.pedido_id).push({
        producto_id: l.producto_id, nombre: l.nombre_snapshot,
        cantidad: l.cantidad, precio: Number(l.precio_unitario_pen),
      });
    }
    return mapa;
  }

  const resumenLineas = (ls) => ls.map((l) => l.cantidad + " × " + l.nombre).join(", ") || "Sin productos";

  async function cargarPedidos() {
    const {data: pend} = await db.from("lr_agente_pedidos")
      .select("id, wa_id, creado_at, descuento_pen").eq("tenant_id", cuenta.tenant_id).eq("estado", "pendiente")
      .order("creado_at", {ascending: false}).limit(50);
    const {data: conf} = await db.from("lr_agente_pedidos")
      .select("id, wa_id, confirmado_at, total_final_pen, metodo_pago").eq("tenant_id", cuenta.tenant_id)
      .eq("estado", "confirmado").order("confirmado_at", {ascending: false}).limit(20);
    const lineas = await leerLineas([...(pend || []), ...(conf || [])].map((p) => p.id));

    $("resPendientesN").textContent = pend?.length ? "(" + pend.length + ")" : "";
    $("resPendientesVacio").hidden = !!pend?.length;
    $("resPendientes").replaceChildren(...(pend || []).map((p) => {
      const ls = lineas.get(p.id) || [];
      const f = nodo("div", "res-pedido");
      const t = nodo("div", "res-datos");
      const cliente = nodo("b", "res-cliente", p.wa_id ? "Cliente +" + p.wa_id : "Venta anotada a mano");
      if (p.wa_id) cliente.append(iconoRes("telefono", 14), iconoRes("persona", 14));
      const meta = nodo("span", "res-meta suave pequeno");
      meta.append(datoRes("etiqueta", "Total estimado " + solesPrecio(subtotalRes(ls))), datoRes("reloj", haceCuanto(p.creado_at)));
      t.append(cliente, nodo("span", null, resumenLineas(ls)), meta);
      f.append(t);
      const b = nodo("button", "boton");
      b.append(iconoRes(esDueno() ? "check" : "ojo", 16), esDueno() ? "Revisar y confirmar" : "Ver pedido");
      b.type = "button";
      b.addEventListener("click", () => abrirEditor(p, ls));
      f.append(b);
      return f;
    }));

    $("resVentasVacio").hidden = !!conf?.length;
    $("resVentasLista").replaceChildren(...(conf || []).map((p) => {
      const ls = lineas.get(p.id) || [];
      const f = nodo("div", "res-pedido");
      const t = nodo("div", "res-datos");
      const metaV = nodo("span", "res-meta suave pequeno");
      if (p.wa_id) metaV.append(datoRes("telefono", "Cliente +" + p.wa_id));
      metaV.append(datoRes("reloj", new Date(p.confirmado_at).toLocaleString("es-PE", {dateStyle: "medium", timeStyle: "short"})));
      t.append(
        nodo("b", null, solesPrecio(p.total_final_pen) + " · " + (ETIQUETA_PAGO[p.metodo_pago] || "")),
        nodo("span", null, resumenLineas(ls)),
        metaV,
      );
      f.append(t);
      if (esDueno()) {
        const b = nodo("button", "boton");
        b.append(iconoRes("anular", 16), "Anular venta");
        b.type = "button";
        b.addEventListener("click", () => abrirAnular(p.id, "Vas a anular una venta de " + solesPrecio(p.total_final_pen) +
          ". Dejará de contar en tus resultados."));
        f.append(b);
      }
      return f;
    }));
    await contarPendientes();
  }

  async function cargarCatalogoRes() {
    const {data} = await db.from("lr_agente_productos")
      .select("id, nombre, precio_pen, precio_oferta_pen").eq("tenant_id", cuenta.tenant_id)
      .eq("activo", true).is("archivado_at", null).order("nombre").limit(300);
    resCatalogo = data || [];
    const sel = $("resAgregarProd");
    const primera = nodo("option", null, resCatalogo.length ? "Elige un producto" : "Todavía no tienes productos en venta");
    primera.value = "";
    sel.replaceChildren(primera, ...resCatalogo.map((p) => {
      const o = nodo("option", null, p.nombre + " — " + solesPrecio(precioDeHoy(p)));
      o.value = p.id;
      return o;
    }));
  }

  async function cargarVentas() {
    await Promise.all([cargarResultados(), cargarPedidos(), cargarCatalogoRes()]);
  }

  for (const b of document.querySelectorAll(".res-filtro")) {
    b.addEventListener("click", () => {
      resPeriodo = b.dataset.periodo;
      for (const x of document.querySelectorAll(".res-filtro")) {
        x.classList.toggle("activo", x === b);
        x.setAttribute("aria-pressed", x === b ? "true" : "false");
      }
      cargarResultados();
    });
  }

  // ── El pedido que se revisa ───────────────────────────
  function abrirEditor(pedido, lineas) {
    ed = {
      id: pedido ? pedido.id : null,
      lineas: lineas.map((l) => ({...l})),
      quitadas: new Set(),
      sucio: !pedido,
      claveCrear: crypto.randomUUID(),
      claveConfirmar: crypto.randomUUID(),
      actualizarPrecios: false,
    };
    $("resAnular").hidden = true;
    $("resEditor").hidden = false;
    $("resEditorTitulo").textContent = pedido ? "Revisar pedido" : "Marcar una venta";
    $("resEditorCliente").textContent = pedido
      ? (pedido.wa_id ? "Cliente +" + pedido.wa_id + " · " + haceCuanto(pedido.creado_at) : "Venta anotada a mano")
      : "Elige los productos que vendiste y cuántas unidades.";
    $("resDescuento").value = pedido && Number(pedido.descuento_pen) > 0 ? String(pedido.descuento_pen) : "";
    $("resMetodo").value = "";
    avisoRes("resEditorAviso", "");
    const dueno = esDueno();
    for (const id of ["resConfirmar", "resGuardar", "resPrecios", "resAnularPedido", "resAgregar"]) $(id).hidden = !dueno;
    $("resAgregarProd").disabled = !dueno;
    $("resDescuento").disabled = !dueno;
    $("resMetodo").disabled = !dueno;
    $("resAnularPedido").hidden = !dueno || !ed.id;
    $("resPrecios").hidden = !dueno || !ed.id;
    $("resGuardar").hidden = !dueno || !ed.id;
    if (!dueno) avisoRes("resEditorAviso", "Solo quien administra el negocio puede confirmar o anular.");
    pintarEditor();
    $("resEditor").scrollIntoView({behavior: "smooth", block: "start"});
  }

  function pintarEditor() {
    const dueno = esDueno();
    $("resLineas").replaceChildren(...ed.lineas.map((l, i) => {
      const f = nodo("div", "res-linea");
      f.append(nodo("b", "res-linea-nombre", l.nombre), nodo("span", "suave", solesPrecio(l.precio) + " c/u"));
      const c = nodo("input", "res-cant");
      c.type = "number"; c.min = "1"; c.max = "99"; c.step = "1"; c.inputMode = "numeric";
      c.value = String(l.cantidad);
      c.setAttribute("aria-label", "Cantidad de " + l.nombre);
      c.disabled = !dueno;
      c.addEventListener("input", () => {
        const n = Math.trunc(Number(c.value));
        if (Number.isInteger(n) && n >= 1 && n <= 99) { l.cantidad = n; ed.sucio = true; actualizarTotales(); }
      });
      const q = nodo("button", "boton", "Quitar");
      q.type = "button"; q.hidden = !dueno;
      q.addEventListener("click", () => {
        ed.quitadas.add(l.producto_id);
        ed.lineas.splice(i, 1);
        ed.sucio = true;
        pintarEditor();
      });
      f.append(c, nodo("span", "res-linea-total", solesPrecio(l.cantidad * l.precio)), q);
      return f;
    }));
    if (!ed.lineas.length) $("resLineas").append(nodo("p", "suave", "El pedido no tiene productos. Agrega uno."));
    actualizarTotales();
  }

  function actualizarTotales() {
    const sub = subtotalRes(ed.lineas);
    const d = Number($("resDescuento").value || 0);
    $("resSubtotal").textContent = solesPrecio(sub);
    const valido = Number.isFinite(d) && d >= 0 && centimos(d) <= sub;
    $("resTotal").textContent = valido ? solesPrecio(centimos(sub - d)) : "Revisa el descuento";
  }
  $("resDescuento").addEventListener("input", () => { if (ed) actualizarTotales(); });

  $("resMarcarVenta").addEventListener("click", () => {
    if (!esDueno()) return avisoRes("resAviso", "Solo quien administra el negocio puede registrar ventas.", true);
    abrirEditor(null, []);
  });

  $("resAgregar").addEventListener("click", () => {
    const id = $("resAgregarProd").value;
    const p = resCatalogo.find((x) => x.id === id);
    if (!p || !ed) return avisoRes("resEditorAviso", "Elige un producto de la lista.", true);
    const ya = ed.lineas.find((l) => l.producto_id === id);
    if (ya) ya.cantidad = Math.min(99, ya.cantidad + 1);
    else { ed.lineas.push({producto_id: id, nombre: p.nombre, cantidad: 1, precio: precioDeHoy(p)}); ed.quitadas.delete(id); }
    ed.sucio = true;
    avisoRes("resEditorAviso", "");
    $("resAgregarProd").value = "";
    pintarEditor();
  });

  $("resCerrar").addEventListener("click", () => { ed = null; $("resEditor").hidden = true; });

  const itemsDelEditor = () => [
    ...ed.lineas.map((l) => ({producto_id: l.producto_id, cantidad: l.cantidad})),
    ...[...ed.quitadas].map((id) => ({producto_id: id, cantidad: 0})),
  ];

  // Guarda los cambios de un pedido que ya existe. Devuelve el id del pedido.
  async function guardarEditor() {
    if (!ed.id) {
      const r = await llamarPedidos({accion: "crear_manual", items: ed.lineas.map((l) => ({producto_id: l.producto_id, cantidad: l.cantidad})), clave: ed.claveCrear});
      ed.id = r.pedido_id;
      ed.sucio = false;
      return ed.id;
    }
    if (ed.sucio || ed.actualizarPrecios) {
      await llamarPedidos({accion: "editar", pedido_id: ed.id, items: itemsDelEditor(), actualizar_precios: ed.actualizarPrecios});
      ed.quitadas.clear();
      ed.sucio = false;
      ed.actualizarPrecios = false;
    }
    return ed.id;
  }

  async function conOcupado(boton, hacer) {
    if (resOcupado) return;
    resOcupado = true;
    boton.disabled = true;
    try { await hacer(); } finally { resOcupado = false; boton.disabled = false; }
  }

  $("resGuardar").addEventListener("click", () => conOcupado($("resGuardar"), async () => {
    if (!ed.lineas.length) return avisoRes("resEditorAviso", "Agrega al menos un producto o anula el pedido.", true);
    try {
      await guardarEditor();
      avisoRes("resEditorAviso", "Cambios guardados.");
      await cargarPedidos();
    } catch (err) { avisoRes("resEditorAviso", err.message, true); }
  }));

  $("resPrecios").addEventListener("click", () => conOcupado($("resPrecios"), async () => {
    try {
      ed.actualizarPrecios = true;
      await guardarEditor();
      const {data} = await db.from("lr_agente_pedido_lineas").select("producto_id, nombre_snapshot, cantidad, precio_unitario_pen")
        .eq("tenant_id", cuenta.tenant_id).eq("pedido_id", ed.id);
      ed.lineas = (data || []).map((l) => ({producto_id: l.producto_id, nombre: l.nombre_snapshot, cantidad: l.cantidad, precio: Number(l.precio_unitario_pen)}));
      pintarEditor();
      avisoRes("resEditorAviso", "Precios actualizados a los de hoy.");
    } catch (err) { avisoRes("resEditorAviso", err.message, true); }
  }));

  $("resConfirmar").addEventListener("click", () => conOcupado($("resConfirmar"), async () => {
    if (!ed.lineas.length) return avisoRes("resEditorAviso", "Agrega al menos un producto.", true);
    if (!$("resMetodo").value) return avisoRes("resEditorAviso", "Elige cómo pagó el cliente.", true);
    const sub = subtotalRes(ed.lineas);
    const d = Number($("resDescuento").value || 0);
    if (!Number.isFinite(d) || d < 0 || centimos(d) > sub) return avisoRes("resEditorAviso", "El descuento no puede ser mayor que la venta.", true);
    avisoRes("resEditorAviso", "Confirmando…");
    try {
      const id = await guardarEditor();
      const r = await llamarPedidos({accion: "confirmar", pedido_id: id, descuento: d, metodo: $("resMetodo").value, clave: ed.claveConfirmar});
      avisoRes("resAviso", "Venta confirmada: " + solesPrecio(r.total) + " (" + r.unidades + (r.unidades === 1 ? " unidad" : " unidades") + ").");
      ed = null;
      $("resEditor").hidden = true;
      await Promise.all([cargarResultados(), cargarPedidos()]);
    } catch (err) {
      // El pedido puede haber quedado creado aunque no se confirmara: sigue en la lista de pendientes.
      avisoRes("resEditorAviso", err.message, true);
      cargarPedidos();
    }
  }));

  // ── Anular ────────────────────────────────────────────
  function abrirAnular(id, texto) {
    anulando = {id};
    $("resAnularTexto").textContent = texto;
    $("resAnularMotivo").value = "";
    avisoRes("resAnularAviso", "");
    $("resAnular").hidden = false;
    $("resAnular").scrollIntoView({behavior: "smooth", block: "start"});
    $("resAnularMotivo").focus();
  }
  $("resAnularPedido").addEventListener("click", () => {
    if (ed?.id) abrirAnular(ed.id, "Vas a anular este pedido. No se podrá confirmar después.");
  });
  $("resAnularNo").addEventListener("click", () => { anulando = null; $("resAnular").hidden = true; });
  $("resAnularSi").addEventListener("click", () => conOcupado($("resAnularSi"), async () => {
    const motivo = $("resAnularMotivo").value.trim();
    if (motivo.length < 3) return avisoRes("resAnularAviso", "Escribe el motivo de la anulación.", true);
    try {
      await llamarPedidos({accion: "anular", pedido_id: anulando.id, motivo});
      avisoRes("resAviso", "Anulado.");
      if (ed?.id === anulando.id) { ed = null; $("resEditor").hidden = true; }
      anulando = null;
      $("resAnular").hidden = true;
      await Promise.all([cargarResultados(), cargarPedidos()]);
    } catch (err) { avisoRes("resAnularAviso", err.message, true); }
  }));

  // ── Mi negocio: la conversación privada del dueño ────────────────────────
  // El asistente PROPONE y la base APLICA. Aquí solo se manda el texto que escribió el dueño: no hay
  // ningún botón que cambie precios ni registre ventas, y el «Confirmar 42» lo lee el servidor. Todo
  // lo que se pinta (incluido lo que dice el asistente) entra por textContent.
  const negocio = {enviando: false, op: null, opTexto: ""};

  async function llamarNegocio(cuerpo) {
    const {data: {session}} = await db.auth.getSession();
    const r = await fetch(cfg.url + "/functions/v1/mi-negocio", {
      method: "POST",
      headers: {Authorization: "Bearer " + (session?.access_token || ""), "content-type": "application/json"},
      body: JSON.stringify(cuerpo),
    });
    const respuesta = await r.json().catch(() => ({}));
    if (!r.ok || !respuesta.ok) throw new Error(respuesta.error || "No se pudo completar. Inténtalo de nuevo.");
    return respuesta;
  }

  function negocioBurbuja(rol, texto, extra) {
    const hilo = $("negocioHilo");
    const b = nodo("div", "negocio-msg " + rol + (extra ? " " + extra : ""), texto);
    hilo.appendChild(b);
    hilo.scrollTop = hilo.scrollHeight;
    return b;
  }

  function negocioAviso(texto, error) {
    const a = $("negocioAviso");
    a.textContent = texto || "";
    a.classList.toggle("error", !!error);
  }

  function saludoNegocio(r) {
    if (r.modo === "ecommerce") {
      return r.primer_producto
        ? "Hola. Para empezar, sube la foto y el precio de tu primer producto en «Mis Productos». Después yo te ayudo con las ventas."
        : "Hola. Pregúntame por tus ventas o dime qué quieres hacer. Por ejemplo: «¿Cuánto vendí esta semana?»";
    }
    return "Hola. Soy tu asistente privado. Por ahora te oriento con el panel; tus citas las ves en «Agenda».";
  }

  function pintarSugerenciasNegocio(lista) {
    const caja = $("negocioSugerencias");
    caja.replaceChildren();
    for (const texto of lista || []) {
      const b = nodo("button", "boton secundario", texto);
      b.type = "button";
      b.addEventListener("click", () => enviarNegocio(texto));
      caja.appendChild(b);
    }
  }

  // ── Vincular el WhatsApp personal ─────────────────────────────────────────
  // El código se pide con la sesión del panel y se muestra aquí, una vez. Lo que se pinta lo manda el
  // servidor (teléfonos enmascarados): `textContent` siempre.
  const vinculo = {reloj: null, fin: 0};

  async function llamarVinculo(cuerpo) {
    const {data: {session}} = await db.auth.getSession();
    const r = await fetch(cfg.url + "/functions/v1/vincular-whatsapp", {
      method: "POST",
      headers: {Authorization: "Bearer " + (session?.access_token || ""), "content-type": "application/json"},
      body: JSON.stringify(cuerpo),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.ok) throw new Error(j.error || "No se pudo completar. Inténtalo de nuevo.");
    return j;
  }

  function pararRelojVinculo() {
    if (vinculo.reloj) clearInterval(vinculo.reloj);
    vinculo.reloj = null;
  }

  async function cargarVinculo() {
    pararRelojVinculo();
    const caja = $("negocioVinculo");
    let e;
    try { e = await llamarVinculo({accion: "estado"}); } catch { caja.hidden = true; return; }
    if (!e.puede_vincular) { caja.hidden = true; return; }
    caja.hidden = false;
    const numero = window.LR_AGENTE_CONFIG?.negocioWhatsapp || "";
    $("vinculoCodigo").hidden = true;
    $("vinculoAbrir").hidden = true;
    $("vinculoPedir").hidden = true;
    $("vinculoQuitar").hidden = true;
    if (!e.disponible || !numero) {
      $("vinculoTexto").textContent = "Pronto podrás usar «Mi negocio» también desde tu WhatsApp.";
      return;
    }
    if (e.telefonos.length) {
      $("vinculoTexto").textContent = "Tu WhatsApp está vinculado (" + e.telefonos.map((t) => t.telefono).join(", ") + "). Escríbele a «Mi negocio · Lima Retail» cuando quieras.";
      $("vinculoAbrir").href = "https://wa.me/" + encodeURIComponent(numero);
      $("vinculoAbrir").hidden = false;
      $("vinculoQuitar").hidden = false;
      return;
    }
    $("vinculoTexto").textContent = "Usa «Mi negocio» también desde tu WhatsApp. Es privado: solo tu teléfono, vinculado con un código.";
    $("vinculoPedir").hidden = false;
  }

  $("vinculoPedir").addEventListener("click", async () => {
    $("vinculoPedir").disabled = true;
    try {
      const r = await llamarVinculo({accion: "codigo"});
      const numero = window.LR_AGENTE_CONFIG?.negocioWhatsapp || "";
      $("vinculoCifra").textContent = r.codigo.slice(0, 3) + " " + r.codigo.slice(3);
      $("vinculoPasos").textContent = "Escribe este código desde tu WhatsApp al número «Mi negocio · Lima Retail». Vale " + r.vence_en_minutos + " minutos y solo sirve una vez.";
      $("vinculoCodigo").hidden = false;
      $("vinculoPedir").hidden = true;
      $("vinculoAbrir").href = "https://wa.me/" + encodeURIComponent(numero) + "?text=" + encodeURIComponent(r.codigo);
      $("vinculoAbrir").hidden = false;
      // Se mira cada pocos segundos si ya lo escribió; pasados 10 minutos, el código se oculta.
      pararRelojVinculo();
      vinculo.fin = Date.now() + r.vence_en_minutos * 60000;
      vinculo.reloj = setInterval(async () => {
        if (Date.now() > vinculo.fin) return cargarVinculo();
        try {
          const e = await llamarVinculo({accion: "estado"});
          if (e.telefonos.length) cargarVinculo();
        } catch { /* se reintenta en la siguiente vuelta */ }
      }, 4000);
    } catch (err) {
      negocioAviso(err.message, true);
    } finally {
      $("vinculoPedir").disabled = false;
    }
  });

  $("vinculoQuitar").addEventListener("click", async () => {
    $("vinculoQuitar").disabled = true;
    try { await llamarVinculo({accion: "desvincular"}); await cargarVinculo(); }
    catch (err) { negocioAviso(err.message, true); }
    finally { $("vinculoQuitar").disabled = false; }
  });

  async function cargarNegocio() {
    negocioAviso("");
    cargarVinculo().catch(() => {});
    try {
      const r = await llamarNegocio({accion: "inicio"});
      $("negocioHilo").replaceChildren();
      if (!r.hilo.length) negocioBurbuja("asistente", saludoNegocio(r));
      for (const m of r.hilo) negocioBurbuja(m.rol, m.texto);
      pintarSugerenciasNegocio(r.sugerencias);
      if (r.modo === "ecommerce" && r.primer_producto) {
        const ir = nodo("button", "boton primario", "Ir a Mis Productos");
        ir.type = "button";
        ir.addEventListener("click", () => { location.hash = "#productos"; mostrarVista("productos"); });
        $("negocioSugerencias").appendChild(ir);
      }
    } catch (e) {
      negocioAviso(e.message, true);
    }
  }

  function autoaltoNegocio() {
    const ta = $("negocioTexto");
    ta.style.height = "auto";
    ta.style.height = Math.min(ta.scrollHeight, 200) + "px";
  }
  function refrescarEnvioNegocio() {
    $("negocioEnviar").disabled = negocio.enviando || !$("negocioTexto").value.trim();
  }
  $("negocioTexto").addEventListener("input", () => { autoaltoNegocio(); refrescarEnvioNegocio(); });

  async function enviarNegocio(texto) {
    texto = String(texto || "").trim();
    if (!texto || negocio.enviando) return;
    negocio.enviando = true;
    $("negocioEnviar").disabled = true;
    negocioAviso("");
    // Un identificador por intento: si se corta la red y se reenvía el MISMO texto, es el mismo
    // intento y el servidor devuelve lo ya contestado, sin cobrar otra vez.
    if (!negocio.op || negocio.opTexto !== texto) { negocio.op = crypto.randomUUID(); negocio.opTexto = texto; }
    const mia = negocioBurbuja("usuario", texto);
    const pensando = negocioBurbuja("asistente", "Pensando", "pensando");
    try {
      const r = await llamarNegocio({accion: "mensaje", texto, op_id: negocio.op});
      pensando.remove();
      negocioBurbuja("asistente", r.texto);
      negocio.op = null;
      $("negocioTexto").value = "";
      autoaltoNegocio();
      pintarSugerenciasNegocio([]);
      // Si confirmó una venta o una oferta, las otras pantallas tienen que volver a mirar.
      cargados.delete("resultados");
      cargados.delete("productos");
      if (modoActual() === "ecommerce" && typeof contarPendientes === "function") contarPendientes().catch(() => {});
    } catch (e) {
      pensando.remove();
      mia.remove();
      negocioAviso(e.message + " Tu mensaje sigue aquí: puedes enviarlo otra vez.", true);
    } finally {
      negocio.enviando = false;
      refrescarEnvioNegocio();
      $("negocioTexto").focus();
    }
  }

  $("negocioForm").addEventListener("submit", (ev) => {
    ev.preventDefault();
    enviarNegocio($("negocioTexto").value);
  });
  // Enter envía; Mayús + Enter baja de línea.
  $("negocioTexto").addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) {
      ev.preventDefault();
      enviarNegocio($("negocioTexto").value);
    }
  });
  // El nombre de la marca lleva a la pantalla de inicio. No hay botón nuevo en el menú.
  const irAInicio = () => { location.hash = "#negocio"; mostrarVista("negocio"); };
  $("irAInicio").addEventListener("click", irAInicio);
  $("irAInicio").addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); irAInicio(); }
  });

  // ── Super Admin ─────────────────────────────────────────────────────────────
  //
  // La sección solo se enseña si `es_super_admin()` dice que sí, pero eso es comodidad, no
  // seguridad: cada acción la vuelve a comprobar `admin-acciones` en el servidor, y quien no esté en
  // `lr_agente_super_admins` recibe 403 aunque abra la sección a mano desde las herramientas de
  // desarrollo.
  //
  // Todo lo que se pinta aquí lo escribió alguien —nombre del negocio, correo, el último error de la
  // bitácora—: `textContent` siempre, `innerHTML` nunca.
  let soyAdmin = false;
  let adminDatos = {kpis: null, cuentas: []};
  let adminFiltro = "todos";
  let adminElegida = null;

  const ESTADOS_ADMIN = {
    active: "Activo", trial: "En prueba", past_due: "Cobro atrasado",
    suspended: "Suspendido", inactive: "Sin plan",
  };
  const FILTROS_ADMIN = [
    ["todos", "Todos", () => true],
    ["active", "Activos", (c) => c.estado === "active"],
    ["trial", "En prueba", (c) => c.estado === "trial"],
    ["por_vencer", "Por vencer", (c) => c.por_vencer],
    ["suspended", "Suspendidos", (c) => c.estado === "suspended"],
    ["error", "Con errores", (c) => !!c.error_at],
  ];

  const solesAdmin = (n) => "S/ " + Number(n || 0).toLocaleString("es-PE", {maximumFractionDigits: 2});
  const fechaLarga = (iso) => iso
    ? new Date(iso).toLocaleDateString("es-PE", {day: "2-digit", month: "short", year: "numeric"})
    : "—";
  const aFechaInput = (iso) => (iso ? new Date(iso).toISOString().slice(0, 10) : "");

  async function averiguarSiSoyAdmin() {
    try {
      const {data, error} = await db.rpc("es_super_admin");
      return !error && data === true;
    } catch {
      return false;
    }
  }

  async function llamarAdmin(accion, tenantId, payload, nota) {
    const {data: {session}} = await db.auth.getSession();
    const r = await fetch(cfg.url + "/functions/v1/admin-acciones", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + (session?.access_token || ""),
        "content-type": "application/json",
      },
      body: JSON.stringify({accion, tenant_id: tenantId, payload: payload || {}, nota: nota || ""}),
    });
    const cuerpo = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(cuerpo.error || "No se pudo completar la acción.");
    return cuerpo;
  }

  async function cargarAdmin() {
    const aviso = $("adminAvisoLista");
    aviso.hidden = true;
    try {
      const r = await llamarAdmin("listar_dashboard");
      adminDatos = {kpis: r.kpis, cuentas: r.cuentas || []};
      pintarAdmin();
      cargarCupones();
      cargarPrompt();
    } catch (e) {
      aviso.hidden = false;
      aviso.textContent = "No se pudo cargar: " + mensajeDeError(e);
    }
  }

  // ── Cupones de cortesía (Super Admin) ───────────────────────────────────────

  let cuponesDatos = {cupones: [], canjes: []};

  // ── «✨ Sugerir con IA» en los campos de texto ────────────────────────────────────────────────────

  // «✨ Sugerir con IA» y sus pastillas. Vacío ofrece «Sugerir»; con texto, «Mejorar». La propuesta (3 alternativas) sale en una
  // tarjeta debajo y NUNCA reemplaza lo escrito hasta que la persona pulsa «Aplicar sugerencia». El servidor
  // (asistente-campo-ia) decide con qué se escribe: aquí solo se manda el campo, lo que hay escrito, el ajuste elegido y un
  // identificador de la solicitud para que un reintento no se cobre dos veces.
  function adjuntarBotonIA(campo, opciones) {
    if (!campo || campo.dataset.ia) return;
    // `despuesDe`: dónde se pone el botón cuando el campo está en una fila que no debe romperse (reglas).
    campo.dataset.ia = opciones.campo;
    // Una regla «Siempre» o «Nunca» va en una sola fila (campo, botón de IA y Quitar): sus pastillas salen dentro de la tarjeta.
    const compacta = opciones.campo === "regla_siempre" || opciones.campo === "regla_nunca" || opciones.campo === "regla_derivar";
    const caja = nodo("div", "ia-caja" + (compacta ? " ia-compacta" : ""));
    const fila = nodo("div", "ia-fila");
    const boton = nodo("button", "boton pequeno ia-boton");
    boton.type = "button";
    fila.appendChild(boton);
    const pastillaDe = (clave) => {
      const p = nodo("button", "ia-pastilla", PASTILLAS_IA[clave]);
      p.type = "button";
      p.dataset.ajuste = clave;
      return p;
    };
    const pastillas = (PASTILLAS_POR_CAMPO[opciones.campo] || ["casual", "corto", "claro"]).map(pastillaDe);
    if (!compacta) fila.append(...pastillas);
    const tarjeta = nodo("div", "ia-tarjeta");
    tarjeta.hidden = true;
    caja.append(fila, tarjeta);
    (opciones.despuesDe || campo.closest("label") || campo).after(caja);

    const grupo = "ia-alt-" + (++contadorIA);
    let solicitud = null;
    let alternativas = [];
    let elegida = 0;
    let ocupado = false;
    let verTonos = false;
    const rotular = () => { boton.textContent = campo.value.trim() ? "✨ Mejorar con IA" : "✨ Sugerir con IA"; };
    rotular();
    campo.addEventListener("input", rotular);

    const cerrar = () => { tarjeta.hidden = true; tarjeta.replaceChildren(); alternativas = []; verTonos = false; };
    const mostrarError = (texto) => {
      tarjeta.replaceChildren();
      tarjeta.hidden = false;
      tarjeta.className = "ia-tarjeta ia-error";
      tarjeta.appendChild(nodo("p", "ia-texto", texto));
    };

    function pintar() {
      tarjeta.replaceChildren();
      tarjeta.hidden = false;
      tarjeta.className = "ia-tarjeta";
      const cab = nodo("div", "ia-tarjeta-cab");
      cab.appendChild(nodo("span", "ia-tarjeta-titulo", "✦ Sugerencia de IA"));
      const x = nodo("button", "ia-cerrar", "×");
      x.type = "button";
      x.setAttribute("aria-label", "Cerrar la sugerencia");
      x.addEventListener("click", cerrar);
      cab.appendChild(x);
      tarjeta.appendChild(cab);
      if (compacta) {
        const ajustes = nodo("div", "ia-tonos ia-ajustes");
        ajustes.append(...pastillas);
        tarjeta.appendChild(ajustes);
      }
      tarjeta.appendChild(nodo("p", "suave pequeno ia-sub",
        "La IA propone " + alternativas.length + (alternativas.length === 1 ? " alternativa" : " alternativas") + ". Elige una:"));
      const lista = nodo("div", "ia-alts");
      alternativas.forEach((a, i) => {
        const fila2 = nodo("label", "ia-alt" + (i === elegida ? " elegida" : ""));
        const radio = nodo("input");
        radio.type = "radio";
        radio.name = grupo;
        radio.checked = i === elegida;
        radio.addEventListener("change", () => {
          elegida = i;
          for (const [k, el] of [...lista.children].entries()) el.classList.toggle("elegida", k === i);
        });
        const cuerpo = nodo("span", "ia-alt-cuerpo");
        cuerpo.appendChild(nodo("span", "ia-alt-texto", a.texto));
        if (a.etiqueta) cuerpo.appendChild(nodo("small", "suave ia-alt-etiqueta", a.etiqueta));
        fila2.append(radio, cuerpo);
        lista.appendChild(fila2);
      });
      tarjeta.appendChild(lista);
      const acciones = nodo("div", "ia-acciones");
      const aplicarSug = nodo("button", "boton primario pequeno", "Aplicar sugerencia");
      const regenerar = nodo("button", "boton pequeno", "Regenerar");
      const tono = nodo("button", "boton pequeno", "Ajustar tono");
      const descartar = nodo("button", "boton pequeno", "Descartar");
      for (const b of [aplicarSug, regenerar, tono, descartar]) b.type = "button";
      aplicarSug.addEventListener("click", () => {
        campo.value = alternativas[elegida].texto;
        campo.dispatchEvent(new Event("input", {bubbles: true}));
        cerrar();
      });
      regenerar.addEventListener("click", () => pedir(""));
      tono.addEventListener("click", () => { verTonos = !verTonos; pintar(); });
      descartar.addEventListener("click", cerrar);
      acciones.append(aplicarSug, regenerar, tono, descartar);
      tarjeta.appendChild(acciones);
      if (verTonos) {
        const tonos = nodo("div", "ia-tonos");
        for (const clave of PASTILLAS_DE_TONO) {
          const p = pastillaDe(clave);
          p.addEventListener("click", () => pedir(clave));
          tonos.appendChild(p);
        }
        tarjeta.appendChild(tonos);
      }
    }

    // Pide 3 alternativas. Con una pastilla, el ajuste se aplica sobre la alternativa elegida (si hay tarjeta) o sobre el campo.
    async function pedir(ajuste) {
      if (ocupado) return;
      ocupado = true;
      boton.disabled = true;
      for (const p of pastillas) p.disabled = true;
      boton.textContent = "Pensando…";
      solicitud = solicitud || (crypto.randomUUID ? crypto.randomUUID() : null);
      const base = !tarjeta.hidden && alternativas.length ? alternativas[elegida].texto : campo.value.trim();
      try {
        const {data: {session}} = await db.auth.getSession();
        const r = await fetch(cfg.url + "/functions/v1/asistente-campo-ia", {
          method: "POST",
          headers: {Authorization: "Bearer " + (session?.access_token || ""), "content-type": "application/json"},
          body: JSON.stringify({
            campo: opciones.campo, valor_actual: base, solicitud_id: solicitud, varias: true,
            ...(ajuste ? {ajuste} : {}),
            ...(opciones.fichaId ? {ficha_id: opciones.fichaId} : {}),
            contexto_extra: typeof opciones.contexto === "function" ? opciones.contexto() : (opciones.contexto || ""),
          }),
        });
        const cuerpo = await r.json().catch(() => ({}));
        if (!r.ok || !Array.isArray(cuerpo.alternativas) || !cuerpo.alternativas.length) throw new Error(cuerpo.error || "No pude preparar la sugerencia.");
        solicitud = null;
        alternativas = cuerpo.alternativas.filter((a) => a && typeof a.texto === "string");
        elegida = 0;
        pintar();
      } catch (e) {
        mostrarError(mensajeDeError(e));
      } finally {
        ocupado = false;
        boton.disabled = false;
        for (const p of pastillas) p.disabled = false;
        rotular();
      }
    }

    boton.addEventListener("click", () => pedir(""));
    for (const p of pastillas) p.addEventListener("click", () => pedir(p.dataset.ajuste));
  }

  // Mejora tu Agente → Instrucciones y datos del negocio.
  for (const [id, clave] of [
    ["cfgNegocioServicios", "servicios"], ["cfgTono", "tono"], ["cfgSaludo", "saludo"], ["cfgSiempre", "siempre"],
    ["cfgNunca", "nunca"], ["cfgRespuestaSegura", "respuesta_segura"], ["cfgDerivarSi", "derivar"],
    ["cfgMotivoReunion", "motivo_cita"], ["cfgCobroAbono", "cobro_abono"], ["cfgCobroOtros", "cobro_otros"],
  ]) adjuntarBotonIA($(id), {campo: clave, ...(LISTAS_DE_REGLAS.includes(id) ? {despuesDe: $(id + "Filas")} : {})});

  // Siempre, Nunca y «Cuándo te pasa»: una casilla por regla, como en «Reglas por tema». El textarea (oculto) sigue
  // siendo el valor: lo que se guarda, lo que lee la IA de campo y lo que escribe el asistente. Cada vez que algo le
  // pone un valor, las casillas se vuelven a pintar; cada vez que se escribe en una casilla, el textarea se actualiza.
  function enlazarListaDeReglas(id) {
    const ta = $(id), cont = $(id + "Filas");
    if (!ta || !cont) return;
    const original = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
    const pintar = () => montarReglas(cont, lineas(original.get.call(ta)));
    Object.defineProperty(ta, "value", {
      configurable: true,
      get() { return original.get.call(this); },
      set(v) { original.set.call(this, v); pintar(); },
    });
    cont.addEventListener("input", () => {
      original.set.call(ta, reglasDe(cont).join("\n"));
      ta.dispatchEvent(new Event("input", {bubbles: true}));
    });
    pintar();
  }
  for (const id of LISTAS_DE_REGLAS) enlazarListaDeReglas(id);

  // ── Prompt Maestro del Asistente de Configuración (Super Admin) ─────────────────────────────────
  let promptDatos = {versiones: [], activa: null, fabrica: null, modelos: [], clave: "asistente_configuracion", claves: []};

  function estadoPrompt(texto, malo) {
    const p = $("promptEstado");
    p.className = "pequeno" + (malo ? " aviso malo" : "");
    p.textContent = texto;
  }

  function cuentaPrompt() {
    $("promptCuenta").textContent = $("promptTexto").value.length + " de 12000 letras";
  }

  function pintarPrompt() {
    const sel = $("promptModelo");
    const selClave = $("promptClave");
    selClave.replaceChildren(...(promptDatos.claves || []).map((k) => {
      const o = nodo("option", "", k.nombre);
      o.value = k.clave;
      return o;
    }));
    selClave.value = promptDatos.clave;
    sel.replaceChildren(...(promptDatos.modelos || []).map((m) => {
      const o = nodo("option", "", m.nombre);
      o.value = m.id;
      return o;
    }));
    const base = promptDatos.activa || promptDatos.fabrica;
    if (base) {
      $("promptTexto").value = base.prompt || "";
      sel.value = base.modelo;
    }
    cuentaPrompt();
    estadoPrompt(promptDatos.activa
      ? "En uso: versión " + promptDatos.activa.version + " · " + (promptDatos.activa.modelo || "")
      : "En uso: el texto de fábrica (todavía no guardaste ninguna versión).");
    const caja = $("promptVersiones");
    caja.textContent = "";
    if (!promptDatos.versiones.length) {
      caja.appendChild(nodo("p", "suave pequeno", "Aún no hay versiones guardadas."));
      return;
    }
    for (const v of promptDatos.versiones) {
      const fila = nodo("div", "admin-prompt-version" + (v.activa ? " activa" : ""));
      const info = nodo("div", "admin-prompt-info");
      info.appendChild(nodo("b", "", "Versión " + v.version + (v.activa ? " · en uso" : "")));
      info.appendChild(nodo("span", "suave pequeno", " " + v.modelo + " · " + fechaLarga(v.creado_at)));
      if (v.nota) info.appendChild(nodo("div", "suave pequeno", v.nota));
      const ver = nodo("button", "boton pequeno", "Ver en el editor");
      ver.type = "button";
      ver.addEventListener("click", () => verVersionPrompt(v.version));
      fila.append(info, ver);
      if (!v.activa) {
        const act = nodo("button", "boton pequeno", "Usar esta versión");
        act.type = "button";
        act.addEventListener("click", () => activarVersionPrompt(v.version, act));
        fila.appendChild(act);
      }
      caja.appendChild(fila);
    }
  }

  async function cargarPrompt() {
    try {
      const r = await llamarAdmin("prompt_config_leer", null, {clave: promptDatos.clave});
      promptDatos = {
        versiones: r.versiones || [], activa: r.activa || null, fabrica: r.fabrica || null, modelos: r.modelos || [],
        clave: r.clave || promptDatos.clave, claves: r.claves || [],
      };
      pintarPrompt();
    } catch (e) {
      estadoPrompt("No se pudo cargar: " + mensajeDeError(e), true);
    }
  }

  async function verVersionPrompt(numero) {
    try {
      const r = await llamarAdmin("prompt_config_ver", null, {clave: promptDatos.clave, version: numero});
      $("promptTexto").value = r.version.prompt;
      $("promptModelo").value = r.version.modelo;
      cuentaPrompt();
      estadoPrompt("Estás viendo la versión " + numero + " en el editor. Si la guardas, será una versión nueva.");
    } catch (e) {
      estadoPrompt("No se pudo abrir: " + mensajeDeError(e), true);
    }
  }

  async function activarVersionPrompt(numero, boton) {
    boton.disabled = true;
    try {
      await llamarAdmin("prompt_config_activar", null, {clave: promptDatos.clave, version: numero});
      await cargarPrompt();
    } catch (e) {
      estadoPrompt("No se pudo activar: " + mensajeDeError(e), true);
      boton.disabled = false;
    }
  }

  $("promptClave").addEventListener("change", () => {
    promptDatos.clave = $("promptClave").value;
    cargarPrompt();
  });
  $("promptTexto").addEventListener("input", cuentaPrompt);
  $("promptFabrica").addEventListener("click", () => {
    if (!promptDatos.fabrica) return;
    $("promptTexto").value = promptDatos.fabrica.prompt;
    $("promptModelo").value = promptDatos.fabrica.modelo;
    cuentaPrompt();
    estadoPrompt("Cargué el texto de fábrica en el editor. Aún no se guardó.");
  });
  $("promptGuardar").addEventListener("click", async () => {
    const boton = $("promptGuardar");
    boton.disabled = true;
    estadoPrompt("Guardando…");
    try {
      const r = await llamarAdmin("prompt_config_guardar", null, {
        clave: promptDatos.clave, prompt: $("promptTexto").value, modelo: $("promptModelo").value, nota: $("promptNota").value.trim(),
      });
      $("promptNota").value = "";
      await cargarPrompt();
      estadoPrompt("Listo: la versión " + r.version + " ya está en uso.");
    } catch (e) {
      estadoPrompt("No se pudo guardar: " + mensajeDeError(e), true);
    } finally {
      boton.disabled = false;
    }
  });

  // ── «Sugerir mejora» del Prompt Maestro ───────────────────────────────
  // La IA solo propone. «Usar esta propuesta» la pasa al editor sin guardar; guardar sigue siendo el botón de
  // siempre, con su nota y su versión. El texto propuesto se pinta con textContent como todo lo demás.
  function pintarSugerenciaPrompt(r) {
    const caja = $("promptSugerencia");
    caja.hidden = false;
    caja.replaceChildren();
    caja.append(nodo("h4", "ac-titulo", "Propuesta de mejora de la IA"));
    caja.append(nodo("p", "ac-prop-sub", "Esto es lo que cambiaría. No se guarda nada hasta que la uses y pulses «Guardar como versión nueva»."));
    const lista = document.createElement("ul");
    lista.className = "prompt-cambios";
    for (const c of r.cambios || []) lista.append(nodo("li", null, c));
    caja.append(lista);
    for (const a of r.avisos || []) caja.append(nodo("div", "ac-aviso", a));
    const texto = document.createElement("textarea");
    texto.className = "prompt-propuesto";
    texto.readOnly = true;
    texto.rows = 10;
    texto.value = r.prompt;
    caja.append(texto);
    const usar = nodo("button", "boton primario", "Usar esta propuesta");
    const descartar = nodo("button", "boton sin-marco", "Descartar");
    usar.type = descartar.type = "button";
    usar.addEventListener("click", () => {
      $("promptTexto").value = r.prompt;
      if (!$("promptNota").value.trim()) $("promptNota").value = "Mejora sugerida por IA";
      cuentaPrompt();
      caja.hidden = true;
      estadoPrompt("Puse la propuesta en el editor. Aún no se guardó: revísala y pulsa «Guardar como versión nueva».");
      $("promptTexto").focus();
    });
    descartar.addEventListener("click", () => { caja.hidden = true; });
    const acciones = nodo("div", "ac-acciones");
    acciones.append(usar, descartar);
    caja.append(acciones);
  }
  $("promptSugerir").addEventListener("click", async () => {
    const boton = $("promptSugerir");
    boton.disabled = true;
    $("promptSugerencia").hidden = true;
    estadoPrompt("Pensando una mejora… puede tardar unos segundos.");
    try {
      const r = await llamarAdmin("prompt_sugerir", null, {
        clave: promptDatos.clave, prompt: $("promptTexto").value, modelo: $("promptModelo").value,
        indicacion: $("promptIndicacion").value.trim(),
      });
      estadoPrompt("");
      pintarSugerenciaPrompt(r);
    } catch (e) {
      estadoPrompt("No se pudo sugerir: " + mensajeDeError(e), true);
    } finally {
      boton.disabled = false;
    }
  });

  async function cargarCupones() {
    const aviso = $("cuponAdmAviso");
    try {
      const r = await llamarAdmin("listar_cupones");
      cuponesDatos = {cupones: r.cupones || [], canjes: r.canjes || []};
      pintarCupones();
    } catch (e) {
      aviso.className = "pequeno aviso malo";
      aviso.textContent = "No se pudieron cargar los cupones: " + mensajeDeError(e);
    }
  }

  function pintarCupones() {
    const caja = $("adminCuponesLista");
    caja.textContent = "";
    if (!cuponesDatos.cupones.length) {
      caja.appendChild(nodo("p", "suave pequeno", "Todavía no hay cupones."));
      return;
    }
    const ahora = Date.now();
    for (const c of cuponesDatos.cupones) {
      const fila = nodo("div", "admin-cupon");
      const expirado = c.expira_at && Date.parse(c.expira_at) <= ahora;
      const agotado = c.usos_actuales >= c.max_usos;
      const estado = !c.activo ? (agotado ? "Agotado" : "Desactivado") : expirado ? "Expirado" : "Activo";

      const cab = nodo("div", "admin-cupon-cab");
      cab.appendChild(nodo("b", "admin-cupon-codigo", c.codigo));
      cab.appendChild(nodo("span", "chip" + (estado === "Activo" ? " activa" : ""), estado));
      fila.appendChild(cab);

      const topes = [
        c.tokens_asignados ? Number(c.tokens_asignados).toLocaleString("es-PE") + " Tokens LR" : "Tokens del plan",
        c.leads_asignados ? c.leads_asignados + " conversaciones" : "conversaciones del plan",
      ].join(" · ");
      fila.appendChild(nodo("div", "pequeno",
        "Plan " + c.plan + " · " + c.dias_vigencia + " días · " + c.usos_actuales + "/" + c.max_usos +
        " usos · " + topes + (c.expira_at ? " · canjeable hasta " + c.expira_at.slice(0, 10) : "")));
      if (c.descripcion) fila.appendChild(nodo("div", "suave pequeno", c.descripcion));

      const quienes = cuponesDatos.canjes.filter((x) => x.cupon_id === c.id);
      for (const q of quienes) {
        const negocio = q.lr_agente_tenants && q.lr_agente_tenants.nombre ? " (" + q.lr_agente_tenants.nombre + ")" : "";
        fila.appendChild(nodo("div", "pequeno", "Canjeado por " + q.user_email + negocio + " · " +
          String(q.canjeado_at).slice(0, 10)));
      }

      if (c.activo) {
        const b = nodo("button", "boton pequeno", "Desactivar");
        b.type = "button";
        b.addEventListener("click", async () => {
          b.disabled = true;
          try {
            await llamarAdmin("desactivar_cupon", null, {id: c.id});
            await cargarCupones();
          } catch (e) {
            b.disabled = false;
            const aviso = $("cuponAdmAviso");
            aviso.className = "pequeno aviso malo";
            aviso.textContent = mensajeDeError(e);
          }
        });
        fila.appendChild(b);
      }
      caja.appendChild(fila);
    }
  }

  $("formCuponAdmin").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const aviso = $("cuponAdmAviso");
    const boton = $("cuponAdmCrear");
    boton.disabled = true;
    aviso.className = "pequeno suave";
    aviso.textContent = "Creando…";
    try {
      const r = await llamarAdmin("crear_cupon", null, {
        codigo: $("cuponAdmCodigo").value,
        plan: $("cuponAdmPlan").value,
        dias_vigencia: $("cuponAdmDias").value,
        max_usos: $("cuponAdmUsos").value,
        tokens_asignados: $("cuponAdmTokens").value,
        leads_asignados: $("cuponAdmLeads").value,
        expira_at: $("cuponAdmExpira").value ? $("cuponAdmExpira").value + "T23:59:59-05:00" : "",
        descripcion: $("cuponAdmNota").value,
      });
      aviso.className = "pequeno suave";
      aviso.textContent = "Cupón creado: " + r.cupon.codigo;
      $("cuponAdmCodigo").value = "";
      $("cuponAdmNota").value = "";
      await cargarCupones();
    } catch (e) {
      aviso.className = "pequeno aviso malo";
      aviso.textContent = mensajeDeError(e);
    } finally {
      boton.disabled = false;
    }
  });

  // La misma tarjeta que en «Resultados de Venta»: el icono en un cuadro de color y, al lado, etiqueta, cifra y pie.
  function tarjetaKpi(nombre, cifra, pie, icono, tono) {
    const t = nodo("div", "admin-kpi");
    const cuadro = nodo("span", "res-icono tono-" + tono);
    const dibujo = iconoSvg(TRAZO_RES[icono], 22);
    dibujo.setAttribute("class", "ico-tarjeta");
    cuadro.append(dibujo);
    const texto = nodo("div", "admin-kpi-texto");
    texto.append(nodo("div", "admin-kpi-nombre", nombre), nodo("div", "admin-kpi-cifra", cifra), nodo("div", "admin-kpi-pie", pie));
    t.append(cuadro, texto);
    return t;
  }

  function pintarAdmin() {
    const k = adminDatos.kpis;
    const cuentas = adminDatos.cuentas;

    const cajaKpis = $("adminKpis");
    cajaKpis.textContent = "";
    if (k) {
      const costo = "US$ " + Number(k.costo_usd).toFixed(2) +
        (k.costo_pen !== null && k.costo_pen !== undefined
          ? " · " + solesAdmin(k.costo_pen)
          : " · sin tipo de cambio para soles");
      cajaKpis.appendChild(tarjetaKpi("Ingreso mensual activo", solesAdmin(k.ingreso_mensual_pen),
        "Sin contar a Lima Retail", "billete", "esmeralda"));
      cajaKpis.appendChild(tarjetaKpi("Clientes",
        k.activos + " activos · " + k.en_prueba + " en prueba",
        k.por_vencer + " vencen en 3 días o menos", "personas", "azul"));
      cajaKpis.appendChild(tarjetaKpi("Consumo del ciclo", miles(k.tokens_usados) + " tokens",
        "Costo de la API: " + costo, "rayo", "ambar"));
      cajaKpis.appendChild(tarjetaKpi("Alertas", String(k.con_error + k.saldo_bajo),
        k.con_error + " con error esta semana · " + k.saldo_bajo + " con menos del 10 % de tokens", "aviso", "rojo"));
    }

    const cajaFiltros = $("adminFiltros");
    cajaFiltros.textContent = "";
    for (const [clave, nombre, regla] of FILTROS_ADMIN) {
      const b = nodo("button", "chip" + (clave === adminFiltro ? " activa" : ""),
        nombre + " " + cuentas.filter(regla).length);
      b.type = "button";
      b.addEventListener("click", () => { adminFiltro = clave; pintarAdmin(); });
      cajaFiltros.appendChild(b);
    }

    const regla = FILTROS_ADMIN.find((f) => f[0] === adminFiltro)[2];
    const buscado = $("adminBuscar").value.trim().toLowerCase();
    const visibles = cuentas.filter(regla).filter((c) => !buscado ||
      [c.owner_email, c.nombre, c.clave].some((v) => String(v || "").toLowerCase().includes(buscado)));

    const lista = $("adminLista");
    lista.textContent = "";
    if (!visibles.length) {
      lista.appendChild(nodo("p", "suave admin-vacio", "No hay cuentas con ese filtro."));
      return;
    }
    for (const c of visibles) lista.appendChild(filaAdmin(c));
  }

  function nombreDePlan(clave) {
    if (clave === "prueba") return "Prueba";
    const p = (window.LR_AGENTE_PLANES || []).find((x) => x.clave === clave);
    return p ? p.nombre : (clave === "sin_plan" ? "Sin plan" : clave);
  }

  function celda(principal, secundario, claseSecundario) {
    const d = nodo("div");
    d.appendChild(nodo("div", "", principal));
    if (secundario) d.appendChild(nodo("div", "suave pequeno " + (claseSecundario || ""), secundario));
    return d;
  }

  function filaAdmin(c) {
    const fila = nodo("div", "admin-fila");

    const negocio = nodo("div");
    negocio.appendChild(nodo("div", "admin-negocio", c.nombre || c.clave));
    negocio.appendChild(nodo("div", "suave pequeno", c.owner_email || "sin dueño"));
    fila.appendChild(negocio);

    const plan = nodo("div");
    plan.appendChild(nodo("div", "", nombreDePlan(c.plan)));
    plan.appendChild(nodo("span", "admin-insignia " + c.estado, ESTADOS_ADMIN[c.estado] || c.estado));
    fila.appendChild(plan);

    fila.appendChild(celda(fechaLarga(c.vigente_hasta),
      c.dias_bono ? "incluye " + c.dias_bono + " días de bono" : "vence"));

    const tokens = nodo("div");
    tokens.appendChild(nodo("div", "pequeno", miles(c.tokens_usados) + " / " + miles(c.limite_tokens)));
    const barra = nodo("div", "barra");
    const dentro = nodo("div", "barra-dentro");
    const pct = c.limite_tokens > 0 ? Math.min(100, (c.tokens_usados / c.limite_tokens) * 100) : 0;
    dentro.style.width = pct.toFixed(1) + "%";
    dentro.className = "barra-dentro" + (pct >= 100 ? " lleno" : pct >= 80 ? " cerca" : "");
    barra.appendChild(dentro);
    tokens.appendChild(barra);
    fila.appendChild(tokens);

    const ws = nodo("div");
    ws.appendChild(nodo("div", "pequeno", c.numero || "Sin número"));
    if (c.error_at) ws.appendChild(nodo("div", "pequeno malo", "Error: " + (c.error_evento || "")));
    fila.appendChild(ws);

    const gestionar = nodo("button", "boton pequeno", "Gestionar");
    gestionar.type = "button";
    gestionar.addEventListener("click", () => abrirCajon(c.id));
    fila.appendChild(gestionar);
    return fila;
  }

  $("adminBuscar").addEventListener("input", () => pintarAdmin());

  // ── El cajón de gestión ─────────────────────────────────────────────────────

  const adminCuenta = () => adminDatos.cuentas.find((c) => c.id === adminElegida) || null;

  function verPestana(nombre) {
    for (const b of $("adminPestanas").querySelectorAll("[data-pestana]")) {
      b.classList.toggle("activa", b.dataset.pestana === nombre);
    }
    for (const s of $("adminCajon").querySelectorAll("[data-panel]")) {
      s.hidden = s.dataset.panel !== nombre;
    }
  }

  function avisoAdmin(texto, tono) {
    const a = $("adminAviso");
    a.hidden = !texto;
    a.className = "aviso" + (tono ? " " + tono : "");
    a.textContent = texto || "";
  }

  function abrirCajon(id, conservarPestana) {
    const c = adminDatos.cuentas.find((x) => x.id === id);
    if (!c) return;
    adminElegida = id;
    $("adminCajonTitulo").textContent = c.nombre || c.clave;
    $("adminCajonSub").textContent = (c.owner_email || "sin dueño") + " · " + c.clave;

    if ([...$("adminPlan").options].some((o) => o.value === c.plan)) $("adminPlan").value = c.plan;
    $("adminMeses").value = c.meses_contratados || 1;
    $("adminInicio").value = aFechaInput(c.fecha_inicio) || aFechaInput(new Date().toISOString());
    $("adminPago").value = aFechaInput(c.fecha_pago);
    $("adminTarifa").value = c.tarifa_personalizada_pen ?? "";

    $("adminTokensTexto").textContent = miles(c.tokens_usados) + " / " + miles(c.limite_tokens);
    pintarBarra("adminTokensBarra", c.tokens_usados, c.limite_tokens);
    $("adminLeadsTexto").textContent = miles(c.leads_usados) + " / " + miles(c.limite_leads);
    pintarBarra("adminLeadsBarra", c.leads_usados, c.limite_leads);
    $("adminCostoTexto").textContent = "Costo de la API en este ciclo: US$ " + Number(c.costo_usd).toFixed(4);

    $("adminWhatsapp").textContent = c.numero
      ? "Conectado: " + c.numero + " · número " + c.phone_number_id + " · cuenta " + c.waba_id
      : "Sin número conectado.";
    $("adminUltimoError").textContent = c.error_at
      ? "Último error (" + fechaLarga(c.error_at) + "): " + (c.error_evento || "")
      : "Sin errores en los últimos 7 días.";

    $("adminSuspender").hidden = !c.activo;
    $("adminReactivar").hidden = c.activo;
    $("adminDesvincular").disabled = !c.numero;

    $("adminNota").value = "";
    $("adminConfirmar").value = "";
    $("manualToken").value = "";
    avisoAdmin("");
    if (!conservarPestana) verPestana("plan");
    $("adminVelo").hidden = false;
    $("adminCajon").hidden = false;
  }

  function cerrarCajon() {
    adminElegida = null;
    $("adminVelo").hidden = true;
    $("adminCajon").hidden = true;
  }

  $("adminCerrar").addEventListener("click", cerrarCajon);
  $("adminVelo").addEventListener("click", cerrarCajon);
  $("adminPestanas").addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-pestana]");
    if (b) verPestana(b.dataset.pestana);
  });

  // Todas las acciones pasan por aquí: se bloquea el botón, se llama, se recarga el tablero y se
  // vuelve a pintar el cajón con lo que quedó. Lo que se enseña es lo que hay en la base, no lo que
  // el panel cree haber pedido.
  async function ejecutarAdmin(boton, accion, payload, confirmacion) {
    const c = adminCuenta();
    if (!c) return;
    if (confirmacion && !window.confirm(confirmacion)) return;
    avisoAdmin("");
    boton.disabled = true;
    try {
      const r = await llamarAdmin(accion, c.id, payload, $("adminNota").value);
      await cargarAdmin();
      if (accion === "eliminar_cuenta_completa") { cerrarCajon(); return; }
      abrirCajon(c.id, true);
      avisoAdmin("Hecho." + (r.aviso ? " " + r.aviso : ""), "bueno");
    } catch (e) {
      avisoAdmin(mensajeDeError(e), "malo");
    } finally {
      boton.disabled = false;
    }
  }

  $("adminActivarPlan").addEventListener("click", (ev) => {
    const c = adminCuenta();
    if (!c) return;
    const tarifa = $("adminTarifa").value.trim();
    ejecutarAdmin(ev.currentTarget, "activar_plan_manual", {
      plan: $("adminPlan").value,
      meses: Number($("adminMeses").value),
      fecha_inicio: $("adminInicio").value || undefined,
      fecha_pago: $("adminPago").value || undefined,
      tarifa: tarifa === "" ? null : Number(tarifa),
    }, "¿Activar el plan " + nombreDePlan($("adminPlan").value) + " a " + (c.nombre || c.clave) + "?");
  });

  for (const b of $("adminCajon").querySelectorAll("[data-trial]")) {
    b.addEventListener("click", (ev) => {
      ejecutarAdmin(ev.currentTarget, "activar_trial", {dias: Number(b.dataset.trial)},
        "¿Activar " + b.dataset.trial + " días de prueba? Si la cuenta tenía otro plan sin suscripción, se sustituye.");
    });
  }

  $("adminDarBono").addEventListener("click", (ev) => {
    ejecutarAdmin(ev.currentTarget, "regalar_bono_dias", {dias: Number($("adminBono").value)});
  });
  $("adminRecargar").addEventListener("click", (ev) => {
    ejecutarAdmin(ev.currentTarget, "recargar_tokens", {tokens: Number($("adminRecarga").value)});
  });
  $("adminSuspender").addEventListener("click", (ev) => {
    ejecutarAdmin(ev.currentTarget, "cambiar_estado_y_config", {estado: "suspended"},
      "¿Suspender la cuenta? El agente deja de contestar de inmediato.");
  });
  $("adminReactivar").addEventListener("click", (ev) => {
    ejecutarAdmin(ev.currentTarget, "cambiar_estado_y_config", {estado: "active"});
  });
  $("adminDesvincular").addEventListener("click", (ev) => {
    ejecutarAdmin(ev.currentTarget, "desvincular_whatsapp", {},
      "¿Desvincular el WhatsApp de esta cuenta? El agente deja de recibir mensajes.");
  });
  // Conectar número a mano. El token se vacía siempre al terminar, salga bien o mal: dejarlo escrito en
  // pantalla no aporta nada y se queda ahí.
  $("formConectarManual").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const c = adminCuenta();
    if (!c) return;
    const datos = {
      phone_number_id: $("manualNumeroId").value.trim(),
      waba_id: $("manualWabaId").value.trim(),
      token: $("manualToken").value.trim(),
      pin: $("manualPin").value.trim(),
    };
    if (!datos.phone_number_id || !datos.waba_id || !datos.token) {
      avisoAdmin("Faltan el ID del número, el de la cuenta de WhatsApp o el token.", "malo");
      return;
    }
    await ejecutarAdmin($("manualConectar"), "conectar_numero", datos,
      "¿Conectar este número a " + (c.nombre || c.clave) + "? Desde ahora el agente recibe y contesta sus mensajes.");
    $("manualToken").value = "";
    $("manualPin").value = "";
  });

  $("adminEliminar").addEventListener("click", (ev) => {
    const c = adminCuenta();
    if (!c) return;
    ejecutarAdmin(ev.currentTarget, "eliminar_cuenta_completa",
      {confirmar_correo: $("adminConfirmar").value},
      "Se eliminará " + (c.nombre || c.clave) + " con todos sus datos. No se puede deshacer. ¿Seguro?");
  });


  $("formClave").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const nueva = $("claveNueva").value;
    const repetida = $("claveNueva2").value;
    const nota = $("notaClave");
    nota.className = "pequeno";

    // Se comprueba aquí para no gastar una llamada, pero quien manda es Supabase: si algún día
    // exige más, el mensaje suyo es el que se enseña.
    if (nueva.length < 8) {
      nota.textContent = "La contraseña necesita ocho caracteres o más.";
      nota.className = "pequeno malo";
      return;
    }
    if (nueva !== repetida) {
      nota.textContent = "Las dos no coinciden.";
      nota.className = "pequeno malo";
      return;
    }

    $("botonCambiarClave").disabled = true;
    nota.textContent = "Cambiando…";
    try {
      const {error} = await db.auth.updateUser({password: nueva});
      if (error) throw error;
      // Se vacían los dos campos: dejar la contraseña nueva escrita en pantalla después de
      // guardarla no aporta nada y se queda ahí si alguien se levanta.
      $("claveNueva").value = "";
      $("claveNueva2").value = "";
      nota.textContent = "Cambiada. La próxima vez entra con la nueva.";
      nota.className = "pequeno bueno";
    } catch (e) {
      nota.textContent = mensajeDeError(e);
      nota.className = "pequeno malo";
    } finally {
      $("botonCambiarClave").disabled = false;
    }
  });

  // ── Estado de WhatsApp ──────────────────────────────────────────────────
  // Sale de `lr_agente_tenants.numero_conectado`. La tabla `lr_agente_numeros` guarda el token del
  // cliente y está cerrada entera a la sesión —ni un select—, así que desde aquí no se puede ni
  // enseñar el número: solo si está conectado o no. Es a propósito.
  function ponerEstadoWhatsApp(c) {
    const planActivo = !!(c && c.planAlDia);
    const conectado = !!(c && c.numero_conectado);
    const punto = $("puntoWhatsApp");

    punto.className = "punto" + (conectado ? " si" : planActivo ? " no" : "");
    $("estadoWhatsApp").textContent = conectado
      ? "Tu número está conectado."
      : planActivo ? "Todavía no has conectado tu número."
      : "Primero activa tu plan.";
    $("estadoWhatsAppNota").textContent = conectado
      ? "Los mensajes de WhatsApp los pagas tú a Meta, con tu propia cuenta."
      : "Se conecta en una ventana de Meta, con tu cuenta: no vemos tu contraseña.";
    // Conectado, el botón dice «Conectar otro número»: reconectar es el mismo camino, y un botón
    // apagado sin explicación deja a quien cambió de número sin saber qué hacer.
    $("botonConectarConfig").textContent = conectado ? "Conectar otro número" : "Conectar mi WhatsApp";
    $("botonConectarConfig").disabled = !planActivo;
    $("botonDesconectar").hidden = !conectado;
    if (conectado) cargarNumeroConectado();
  }

  // El número sale de `lr_agente_mi_numero()`, no de la tabla: `lr_agente_numeros` guarda el token
  // y está cerrada a cualquier sesión de navegador. La función devuelve el número y nada más.
  async function cargarNumeroConectado() {
    const {data, error} = await db.rpc("lr_agente_mi_numero");
    const fila = Array.isArray(data) ? data[0] : data;
    if (error || !fila?.numero) return;
    $("estadoWhatsApp").textContent = "Conectado: " + fila.numero;
  }

  // El mismo camino que el botón del paso 2, para que no haya dos formas distintas de conectar un
  // número que luego se comporten distinto.
  $("botonConectarConfig").addEventListener("click", () => $("botonConectar").click());

  $("botonDesconectar").addEventListener("click", async () => {
    // Se pregunta porque esto apaga el agente del negocio: deja de contestar a todo el mundo, y
    // volver atrás es rehacer la conexión en Meta. No es un botón del que se vuelva solo.
    if (!confirm("Tu agente dejará de recibir y contestar mensajes de WhatsApp. " +
                 "Para volver a activarlo tendrás que conectar el número otra vez. ¿Seguimos?")) return;
    if (!sesion?.access_token) return;

    $("botonDesconectar").disabled = true;
    $("notaDesconectar").textContent = "Desconectando…";
    $("notaDesconectar").className = "suave pequeno";
    try {
      const r = await fetch(cfg.url + "/functions/v1/conectar-whatsapp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Authorization: "Bearer " + sesion.access_token,
        },
        body: JSON.stringify({accion: "desconectar"}),
      });
      const cuerpo = await r.json().catch(() => ({}));
      if (!r.ok || !cuerpo.ok) throw new Error(cuerpo.error || "No se pudo desconectar.");
      $("notaDesconectar").textContent = "Desconectado.";
      await enrutar();
    } catch (e) {
      $("notaDesconectar").textContent = mensajeDeError(e);
      $("notaDesconectar").className = "aviso malo";
    } finally {
      $("botonDesconectar").disabled = false;
    }
  });

  // ── De quién es esta sesión ─────────────────────────────────────────────

  // Qué dice el token que somos. Existe porque un «permission denied» puede venir de dos sitios muy
  // distintos: que falte el permiso en la base, o que la consulta no esté llegando como
  // `authenticated` —si el token no se acepta, PostgREST cae a `anon`, y a `anon` se le quitó
  // todo—. Los dos dan el mismo mensaje y se arreglan en sitios opuestos, así que la app dice cuál
  // es en vez de dejar a alguien mirando la base durante una hora.
  async function quienDiceElToken() {
    const {data} = await db.auth.getSession();
    const bruto = data.session?.access_token;
    if (!bruto) return "sin token";
    try {
      const carga = JSON.parse(atob(bruto.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
      const quedan = Math.round((carga.exp * 1000 - Date.now()) / 1000);
      return `rol=${carga.role}` + (quedan <= 0 ? ` CADUCADO hace ${-quedan}s` : `, vence en ${quedan}s`);
    } catch {
      return "token ilegible";
    }
  }

  async function cargarCuenta() {
    // Se piden solo las columnas que se usan: en el plan gratuito el tráfico de salida se cuida, y
    // un select('*') aquí se paga en cada recarga de cada cliente.
    // Se intenta de lo más completo a lo más pelado, y vale el primero que funcione. No es por
    // insistir: las columnas del plan se añaden a la base en otro paso, y mientras no estén, pedir
    // una columna que no existe hace fallar la consulta entera. Así el panel entra igual —sin plan,
    // que es exactamente lo que hay— en vez de enseñar un error de base de datos a un cliente.
    // Y si falla hasta el último, el problema es la sesión o el permiso, y ahí sí hay que parar.
    const intentos = [
      "tenant_id, rol, lr_agente_tenants(nombre, plan, plan_activo, activo, vigente_hasta, numero_conectado, modo_negocio)",
      "tenant_id, rol, lr_agente_tenants(nombre, plan, plan_activo, activo, vigente_hasta, numero_conectado)",
      "tenant_id, rol, lr_agente_tenants(nombre)",
      "tenant_id, rol",
    ];

    let data = null;
    let error = null;
    for (const campos of intentos) {
      const r = await db.from("lr_agente_miembros").select(campos).limit(5);
      if (!r.error) { data = r.data; error = null; break; }
      error = r.error;
    }

    // Distinguir el error del vacío no es cosmético: si la consulta falla —falta la tabla, o la
    // política la bloquea— y lo tratamos como «no tiene cuenta», le decimos a un cliente que
    // conecte su número cuando lo que pasa es que la base está mal montada. Son dos problemas
    // distintos y cada uno se arregla en otro sitio.
    if (error) return {error};
    if (!data || !data.length) return {vacio: true};

    const fila = data[0];
    const t = fila.lr_agente_tenants || {};

    // Tres condiciones, y las tres tienen que darse. Son preguntas distintas y confundirlas sale
    // caro en direcciones opuestas:
    //   · `activo`      — Lima Retail habilitó la cuenta. Viene en true desde la migración del
    //                     multicliente, así que por sí solo no dice absolutamente nada del pago.
    //   · `plan_activo` — está pagado. Si la columna todavía no existe, queda en false, que es lo
    //                     correcto: nadie ha pagado.
    //   · la fecha      — un plan vencido no está al día aunque la columna siga en true.
    const vigente = !t.vigente_hasta || new Date(t.vigente_hasta).getTime() > Date.now();
    const habilitada = t.activo === undefined ? true : !!t.activo;

    return {
      cuenta: {
        tenant_id: fila.tenant_id,
        rol: fila.rol,
        nombre: t.nombre || "Tu cuenta",
        plan: t.plan || null,
        planAlDia: habilitada && !!t.plan_activo && vigente,
        numero_conectado: !!t.numero_conectado,
        // Sin la columna (migración 180 sin aplicar) todas las cuentas son de servicios, que es lo
        // que han sido siempre.
        modo: t.modo_negocio === "ecommerce" ? "ecommerce" : "servicios",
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
        .select("wa_id, nombre, estado, etapa, resumen, atencion, semaforo, mensajes_count, ultimo_mensaje_at")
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
    if (filtro === "verde" || filtro === "amarillo") {
      return conversaciones.filter((c) => c.semaforo === filtro);
    }
    if (filtro === "atencion") return conversaciones.filter((c) => c.atencion);
    if (filtro === "humano") return conversaciones.filter((c) => c.estado === "humano");
    return conversaciones;
  }

  function pintarResumen() {
    const n = conversaciones.length;
    const atencion = conversaciones.filter((c) => c.atencion).length;
    const partes = [n === 1 ? "1 conversación" : `${n} conversaciones`];
    // La atención va en su pastilla, no en el texto: es lo único de la línea que pide hacer algo.
    $("resumenBandeja").textContent = partes[0] + (atencion ? " ·" : "");
    $("resumenAtencion").hidden = !atencion;
    $("resumenAtencionTexto").textContent = atencion === 1 ? "1 requiere atención" : `${atencion} requieren atención`;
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
      const item = nodo("div", "conversacion-item" + (c.wa_id === elegida ? " elegida" : ""));
      const fila = nodo("button", "conversacion" + (c.wa_id === elegida ? " elegida" : ""));
      fila.dataset.wa = c.wa_id;

      const arriba = nodo("div", "conversacion-fila");
      const quien = nodo("span", "conversacion-nombre");
      // El semáforo va antes del nombre. Gris no pinta nada: «sin señal» no es una etiqueta que
      // haya que leer en cada fila.
      if (c.semaforo === "verde" || c.semaforo === "amarillo") {
        const punto = nodo("span", "punto " + c.semaforo);
        punto.title = c.semaforo === "verde" ? "Listo para cerrar" : "Interesado";
        quien.append(punto);
      }
      quien.append(c.nombre || c.wa_id);
      arriba.append(
        quien,
        nodo("span", "suave pequeno", cuando(c.ultimo_mensaje_at)));

      const abajo = nodo("div", "fila");
      abajo.style.marginTop = "6px";
      abajo.append(nodo("span", "etiqueta " + (c.estado === "humano" ? "humano" : "bot"),
        c.estado === "humano" ? "Control manual: la atiendes tú" : "Atiende tu vendedor IA"));
      if (c.etapa && c.etapa !== "nuevo") abajo.append(nodo("span", "etiqueta", c.etapa));
      if (c.atencion) abajo.append(nodo("span", "etiqueta atencion", "Atención"));

      fila.append(arriba);
      if (c.resumen) fila.append(nodo("div", "conversacion-resumen", c.resumen));
      fila.append(abajo);

      // La casilla solo existe para quien puede borrar. Quien solo mira no la ve ni la tiene.
      if (puedeEliminar()) {
        const marca = nodo("label", "conversacion-marca");
        const caja = document.createElement("input");
        caja.type = "checkbox";
        caja.dataset.wa = c.wa_id;
        caja.checked = marcados.has(c.wa_id);
        caja.setAttribute("aria-label", "Elegir a " + (c.nombre || c.wa_id));
        marca.append(caja);
        item.append(marca);
      }
      item.append(fila);
      return item;
    });

    $("listaCuerpo").replaceChildren(...trozos);
    pintarSeleccion();
  }

  $("listaCuerpo").addEventListener("click", (ev) => {
    const boton = ev.target.closest(".conversacion");
    if (boton) abrir(boton.dataset.wa);
  });

  // ── Eliminar contactos ──────────────────────────────────────────────────
  //
  // Lo borra la función `gestionar-contactos`, no el navegador: los archivos viven en Storage y el
  // negocio sale de la sesión, no de lo que mande esta página. Aquí solo se elige, se avisa y se pide.
  // Los dos números son los mismos de _compartido/contactos.js (hay una prueba que lo comprueba).
  const MAX_CONTACTOS = 100;
  const UMBRAL_ESCRIBIR = 10;
  const PALABRA_CONFIRMAR = "ELIMINAR";
  const marcados = new Set();

  const puedeEliminar = () => !!cuenta && (cuenta.rol === "admin" || cuenta.rol === "agencia");

  function pintarSeleccion() {
    // Lo que ya no está en la lista (se borró, o llegó otra carga) no puede seguir marcado.
    for (const w of [...marcados]) if (!conversaciones.some((c) => c.wa_id === w)) marcados.delete(w);
    $("barraSeleccion").hidden = !puedeEliminar() || marcados.size === 0;
    $("seleccionN").textContent = marcados.size === 1 ? "1 elegido" : `${marcados.size} elegidos`;
    $("botonEliminar").hidden = !puedeEliminar() || !elegida;
  }

  $("listaCuerpo").addEventListener("change", (ev) => {
    const caja = ev.target.closest("input[type=checkbox]");
    if (!caja) return;
    if (caja.checked) marcados.add(caja.dataset.wa); else marcados.delete(caja.dataset.wa);
    pintarSeleccion();
  });

  $("seleccionTodos").addEventListener("click", () => {
    for (const c of visibles().slice(0, MAX_CONTACTOS)) marcados.add(c.wa_id);
    pintarLista();
  });
  $("seleccionCancelar").addEventListener("click", () => { marcados.clear(); pintarLista(); });
  $("seleccionEliminar").addEventListener("click", () => eliminarContactos([...marcados]));
  $("botonEliminar").addEventListener("click", () => { if (elegida) eliminarContactos([elegida]); });

  // El aviso. Con varios contactos no basta un clic: hay que escribir la palabra, para que un clic
  // de más no se lleve una bandeja entera.
  function confirmarEliminar(waIds) {
    return new Promise((resolver) => {
      const uno = waIds.length === 1 ? conversaciones.find((c) => c.wa_id === waIds[0]) : null;
      const quien = uno ? `a ${uno.nombre || uno.wa_id}` : `${waIds.length} contactos`;
      const exige = waIds.length >= UMBRAL_ESCRIBIR;

      const fondo = nodo("div", "confirmar-fondo");
      const caja = nodo("div", "confirmar");
      caja.setAttribute("role", "dialog");
      caja.setAttribute("aria-modal", "true");
      caja.setAttribute("aria-label", "Eliminar contactos");
      const si = nodo("button", "boton peligro", waIds.length === 1 ? "Eliminar contacto" : `Eliminar ${waIds.length} contactos`);
      si.type = "button";
      const no = nodo("button", "boton", "Cancelar");
      no.type = "button";
      const campo = document.createElement("input");
      campo.type = "text";
      campo.autocomplete = "off";
      campo.placeholder = `Escribe ${PALABRA_CONFIRMAR} para confirmar`;

      caja.append(
        nodo("h2", null, `¿Eliminar ${quien}?`),
        nodo("p", null, "Se borran sus mensajes, fotos y audios. No se puede deshacer."),
        nodo("p", "suave", "Se conservan tus pedidos, las estadísticas de venta y el conteo de clientes del mes."));
      if (exige) {
        si.disabled = true;
        campo.addEventListener("input", () => { si.disabled = campo.value.trim() !== PALABRA_CONFIRMAR; });
        caja.append(campo);
      }
      const botones = nodo("div", "confirmar-botones");
      botones.append(no, si);
      caja.append(botones);
      fondo.append(caja);

      const cerrar = (valor) => {
        document.removeEventListener("keydown", teclas);
        fondo.remove();
        resolver(valor);
      };
      const teclas = (ev) => { if (ev.key === "Escape") cerrar(false); };
      document.addEventListener("keydown", teclas);
      fondo.addEventListener("click", (ev) => { if (ev.target === fondo) cerrar(false); });
      no.addEventListener("click", () => cerrar(false));
      si.addEventListener("click", () => cerrar(true));
      document.body.append(fondo);
      (exige ? campo : no).focus();
    });
  }

  async function eliminarContactos(waIds) {
    if (!puedeEliminar() || !waIds.length) return;
    if (waIds.length > MAX_CONTACTOS) return alert(`Elige hasta ${MAX_CONTACTOS} contactos por vez.`);
    if (!(await confirmarEliminar(waIds))) return;

    const botones = [$("botonEliminar"), $("seleccionEliminar")];
    for (const b of botones) b.disabled = true;
    try {
      const {data: {session: sesionActual}} = await db.auth.getSession();
      if (!sesionActual?.access_token) throw new Error("Entra de nuevo.");
      const r = await fetch(cfg.url + "/functions/v1/gestionar-contactos", {
        method: "POST",
        headers: {"content-type": "application/json", Authorization: "Bearer " + sesionActual.access_token},
        body: JSON.stringify({accion: "eliminar", wa_ids: waIds}),
      });
      const cuerpo = await r.json().catch(() => ({}));
      if (!r.ok || !cuerpo.ok) throw new Error(cuerpo.error || "No se pudo eliminar.");

      for (const w of waIds) marcados.delete(w);
      if (waIds.includes(elegida)) {
        elegida = null;
        $("hiloContenido").hidden = true;
        $("hiloVacio").hidden = false;
      }
      await cargarConversaciones();
      const n = cuerpo.eliminados || 0;
      $("resumenBandeja").textContent = n === 1 ? "Se eliminó 1 contacto." : `Se eliminaron ${n} contactos.`;
    } catch (e) {
      alert("No se pudo eliminar: " + mensajeDeError(e));
    } finally {
      for (const b of botones) b.disabled = false;
      pintarSeleccion();
    }
  }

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
    pintarSeleccion();
    const conv = conversaciones.find((c) => c.wa_id === waId);
    if (!conv) return;

    $("hiloVacio").hidden = true;
    $("hiloContenido").hidden = false;
    $("hiloNombre").textContent = conv.nombre || conv.wa_id;
    $("hiloMeta").textContent =
      [conv.wa_id, conv.etapa, `${conv.mensajes_count} mensajes`].filter(Boolean).join(" · ");
    $("botonTomar").textContent =
      conv.estado === "humano" ? "Reactivar IA" : "Tomar control manual (Pausar IA)";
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
  //
  // «En un solo sitio» era mentira y costó una tarde. Había dos caminos que escribían `sesion` y
  // llamaban aquí por su cuenta —el aviso de cambio de sesión y la lectura inicial—, y entre los
  // dos había una carrera: uno podía pasar la comprobación de abajo con un valor que el otro ya
  // había dejado obsoleto. El resultado era entrar sin sesión, consultar como anónimo y recibir un
  // «permission denied» de la base. El mensaje acusaba a los permisos, que estaban perfectos.
  //
  // Ahora la sesión se lee aquí dentro, recién sacada, y nadie más la escribe. Y lo que se exige no
  // es que haya un objeto de sesión, sino que haya **token**: un objeto sin token no sirve para
  // consultar, y era justo el que se colaba.
  let enrutando = false;
  let repetir = false;

  async function enrutar() {
    // Si llega otro aviso mientras este corre, se apunta y se repite al final en vez de solaparse.
    if (enrutando) { repetir = true; return; }
    enrutando = true;
    try {
      await enrutarAhora();
    } finally {
      enrutando = false;
      if (repetir) { repetir = false; enrutar(); }
    }
  }

  async function enrutarAhora() {
    const {data} = await db.auth.getSession();
    sesion = data.session;

    if (!sesion?.access_token) {
      // Al salir no queda nada de lo que veía el administrador: ni el menú ni los datos.
      personalidadHecha = false;
      asistAbierto = false;
      soyAdmin = false;
      adminDatos = {kpis: null, cuentas: []};
      cargados.delete("superadmin");
      $("moduloSuperAdmin").hidden = true;
      cerrarCajon();
      ponerModo("entrar");
      mostrar("puerta");
      return;
    }

    const r = await cargarCuenta();

    if (r.error) {
      // El mensaje lleva el rol del token porque sin él los dos fallos posibles son
      // indistinguibles: «falta el permiso en la base» y «la consulta no llegó como authenticated»
      // dicen lo mismo y se arreglan en sitios opuestos.
      fallaArranque(
        "La sesión es válida pero no se pudo leer la cuenta: " + mensajeDeError(r.error) +
        " · El token dice: " + (await quienDiceElToken()) +
        " — si pone rol=anon, la base no está aceptando la sesión; si pone rol=authenticated, " +
        "falta el permiso. Y si el proyecto es nuevo, falta aplicarle el esquema de producto/BBDD.");
      return;
    }

    // Se entre como se entre, el panel es el mismo. Quien todavía no tiene cuenta de cliente ve el
    // armazón de verdad con los dos pasos dentro, no una tarjeta suelta: lo que está a punto de
    // comprar tiene que verlo, y la bandeja vacía es parte de lo que compra.
    cuenta = r.vacio ? null : r.cuenta;
    aplicarModo();
    pintarModo();
    $("cuentaNombre").textContent = cuenta ? cuenta.nombre : "Tu cuenta";
    correoSesion = sesion.user?.email || "";
    $("cuentaCorreo").textContent = correoSesion;
    // La inicial del círculo: la del negocio o, si no hay, la del correo.
    $("cuentaInicial").textContent = ((cuenta ? cuenta.nombre : "") || correoSesion || "·").trim().charAt(0).toUpperCase() || "·";
    mostrar("app");
    pintarSoporte();
    personalidadHecha = cuenta ? await leerPersonalidad() : false;
    ponerActivacion(cuenta);
    // Antes de elegir la vista: si la dirección trae #superadmin, hay que saberlo ya.
    soyAdmin = await averiguarSiSoyAdmin();
    $("moduloSuperAdmin").hidden = !soyAdmin;
    ponerInterruptorModulos();
    mostrarVista(location.hash.replace(/^#/, ""));
    if (irAClaveNueva) {
      // Vino del correo de «olvidé mi contraseña»: se abre directo el formulario para elegir la nueva.
      irAClaveNueva = false;
      history.replaceState(null, "", location.pathname + "#usuarios");
      mostrarVista("usuarios");
      const nota = $("notaClave");
      nota.textContent = "Elige tu nueva contraseña y pulsa «Cambiar».";
      nota.className = "pequeno bueno";
      $("claveNueva").scrollIntoView({block: "center"});
      $("claveNueva").focus();
    }

    // Sin cuenta de cliente no hay conversaciones que pedir, y pedirlas sería gastar una consulta
    // para que la base devuelva cero filas por política. Con el medidor igual: sin cuenta no hay
    // ciclo que medir.
    if (cuenta) {
      const tareas = [cargarMedidor()];
      if (cuenta.numero_conectado) tareas.push(cargarConversaciones());
      await Promise.all(tareas);
      // Al final: necesita la sesión resuelta y la cuenta cargada, y puede cambiar de vista.
      await recogerVueltaDeGoogle();
    }
  }

  // Ninguno de los dos escribe `sesion`: solo avisan de que algo cambió. Quien la lee es
  // `enrutarAhora`, y la lee en el momento de usarla. Que los dos avisen no molesta, porque el
  // enrutado se serializa.
  db.auth.onAuthStateChange((evento) => {
    if (evento === "PASSWORD_RECOVERY") irAClaveNueva = true;
    enrutar();
  });

  if (enlaceVencido) {
    history.replaceState(null, "", location.pathname);
    avisar("Ese enlace venció o ya se usó. Escribe tu correo y pulsa «Olvidé mi contraseña» para pedir uno nuevo.", "malo");
  }

  enrutar().catch((e) => fallaArranque(mensajeDeError(e)));
})();
