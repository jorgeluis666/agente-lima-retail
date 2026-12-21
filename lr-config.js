// La conexión al proyecto de Supabase del producto. Este archivo SÍ va al repositorio, aunque sea
// público, y es correcto: la clave anónima es pública por diseño. Lo único que dice es «soy un
// visitante anónimo»; lo que puede alcanzar lo decide la RLS, fila por fila. Es como está la Suite.
//
// Lo que NO entra aquí, nunca: la clave `service_role` (o `sb_secret_…`), la contraseña de la base
// y cualquier token personal. Esas se saltan la RLS o abren la cuenta entera.
//
// Si cambia el proyecto hay que cambiar también la Content-Security-Policy del <head> del
// index.html, o el login y las consultas dejan de funcionar para todos.
window.LR_AGENTE_CONFIG = {
  url: "https://dnoifkzzmclwlrgthojn.supabase.co",

  // Supabase → Project Settings → API → Project API keys → la que dice `anon` `public`.
  // En proyectos nuevos puede llamarse `sb_publishable_…` en vez de `anon`: esa es la que va aquí.
  anonKey: "sb_publishable_cwasi7kkKH-QmQbGm_dQ4g_v4ItRqYZ",

  // Embedded Signup de Meta. Mientras estén vacíos, el botón de conectar el número lo dice en vez
  // de abrir una ventana que no existe: prometer una pantalla de Meta que no va a aparecer es la
  // peor primera impresión que puede dar el producto.
  //
  // Los dos son públicos y van aquí a propósito: el identificador de la app viaja en la URL de
  // cualquier login de Facebook y el de la configuración se ve en el código de la página. Lo que no
  // está aquí ni puede estarlo es `META_APP_SECRET`, que vive en los secretos de Supabase y es lo
  // único que permite canjear el `code` por un token.
  // El WhatsApp de soporte de Lima Retail, para el botón flotante del panel. Solo dígitos y con el
  // código de país, sin «+» ni espacios (519XXXXXXXX). Mientras esté vacío el botón no se dibuja.
  soporte: {
    whatsapp: "51949256116",
    mensaje: "Hola, necesito ayuda con el Agente Lima Retail.",
  },

  // El número administrativo de Lima Retail («Mi negocio» por WhatsApp), con código de país y sin «+».
  // Mientras esté vacío el panel dice que todavía no está disponible.
  negocioWhatsapp: "",

  meta: {
    appId: "3806828459457916",
    configId: "1912109973553271",
    // Configuración de «Facebook Login for Business» con el permiso ads_read (solo lectura de anuncios).
    // «Anuncios solo lectura» (token de usuario, solo ads_read). Es un identificador público.
    adsConfigId: "2603224440190825",
  },

  // El cliente OAuth de Google con el que cada cliente autoriza SU propia cuenta. El identificador
  // es público —viaja en la URL de cualquier consentimiento de Google y se ve en el código de la
  // página—; el `GOOGLE_CLIENT_SECRET` vive en los secretos de Supabase y es lo único que permite
  // canjear el código por un token.
  // Mientras esté vacío, el botón de Agenda lo dice en vez de mandar a una pantalla de Google que
  // devolvería un error de configuración.
  google: {
    clientId: "287144614475-nhk044c3j8dnfa38v9c3bp3mn0u6qsre.apps.googleusercontent.com",
  },
};

// ── Los planes ──────────────────────────────────────────────────────────────
//
// Esto es el precio y el tope de cada plan, y es lo que ve el cliente. Los mismos números tienen
// que estar en `lr_agente_tenants` (`limite_leads`, `limite_tokens`), porque el freno de gasto vive
// en la base: lo de aquí es el escaparate y lo de allí es lo que de verdad corta. Si los dos no
// coinciden, el cliente paga por un tope y la base le aplica otro — y el que se entera es él.
//
// ── Aquí ya no hay enlaces de pago, y eso es el arreglo ────────────────────
//
// Hubo tres `mpago.la` hechos a mano. Un enlace corto no puede llevar el correo ni una referencia
// —redirige, y lo que se le añade se pierde—, así que el cobro había que emparejarlo por el correo
// del pagador. Y el caso normal, no el raro, es pagar con el Mercado Pago personal habiéndose
// registrado con el del negocio: el dinero entraba y la cuenta no se activaba.
//
// Ahora la suscripción la crea `crear-suscripcion` por la API, con el `tenant_id` dentro, y el
// precio sale de `_compartido/planes.js`, en el servidor. `clave` es lo único que el navegador le
// manda, y tiene que coincidir con la de allí.
window.LR_AGENTE_PLANES = [
  {clave: "emprendedor", nombre: "Emprendedor", precio: 139, leads: 150, tokens: 5000000},
  {clave: "negocio", nombre: "Negocio", precio: 249, leads: 500, tokens: 16000000},
  {clave: "escala", nombre: "Escala", precio: 499, leads: 1500, tokens: 48000000},
];

// Lo que ofrece el asistente del paso 3 como punto de partida. Son textos que la persona puede
// cambiar antes de guardar; viven aquí y no en app.js para poder afinarlos sin tocar el código.
window.LR_AGENTE_ASISTENTE = {
  tonos: [
    {nombre: "Cercano y directo", texto: "Cercano y directo, de tú, sin tecnicismos."},
    {nombre: "Formal y respetuoso", texto: "Formal y respetuoso, de usted, con frases claras y completas."},
    {nombre: "Cálido y paciente", texto: "Cálido y paciente: explica con calma, no presiona y pregunta antes de suponer."},
    {nombre: "Breve y al grano", texto: "Breve y al grano: respuestas cortas, una sola idea por mensaje."},
  ],
};

// ── Los ciclos de pago ──────────────────────────────────────────────────────
//
// Cuántos meses se pagan de una vez y cuántos «meses de precio» se cobran: el trimestre cobra 2,55
// (un 15 % menos que 3) y el año cobra 10 (dos meses gratis). Escaparate, como los planes: el
// importe que se le pide a Mercado Pago lo calcula `_compartido/planes.js` en el servidor con los
// mismos factores, y una prueba comprueba que dicen lo mismo.
window.LR_AGENTE_CICLOS = [
  {clave: "mensual", nombre: "Mensual", meses: 1, pagas: 1},
  {clave: "trimestral", nombre: "Trimestral (-15%)", meses: 3, pagas: 2.55},
  {clave: "anual", nombre: "Anual (2 meses gratis)", meses: 12, pagas: 10},
];

// ── Plantillas de venta por rubro ───────────────────────────────────────────
//
// Un punto de partida para no empezar con la pantalla en blanco. Los textos entre corchetes
// —[ASÍ]— son los espacios que el dueño llena con sus datos; el panel NO deja guardar mientras
// quede alguno, para que el agente nunca le diga a un cliente «[NOMBRE DE TU EMPRESA]».
window.LR_AGENTE_PLANTILLAS = [
  {
    clave: "tienda",
    nombre: "Tienda / E-commerce",
    descripcion: "Envíos, precios, Yape, Plin o tarjeta, y cierre rápido",
    servicios: "[NOMBRE DE TU EMPRESA] vende [TUS PRODUCTOS O CATEGORÍAS]. Productos y precios clave: " +
      "[PRODUCTO 1 – S/ PRECIO], [PRODUCTO 2 – S/ PRECIO]. Envíos a [ZONAS DE ENVÍO] en [TIEMPO DE " +
      "ENTREGA]; costo de envío: [COSTO]. Se paga con Yape, Plin, transferencia o tarjeta. Atención: " +
      "[TU HORARIO]. Local: [TU DIRECCIÓN, SI TIENES].",
    tono: "Cercano, rápido y claro, de tú. Respuestas cortas de WhatsApp, siempre con el siguiente paso para comprar.",
    saludo: "¡Hola! Gracias por escribirnos. ¿Qué producto te interesa?",
    cita: "pedido",
    motivo: "Así separamos tu producto y te confirmamos el envío hoy mismo",
    siempre: [
      "Da el precio solo si está en lo que sabes del negocio",
      "Menciona las formas de pago: Yape, Plin, transferencia o tarjeta",
      "Pregunta la zona de entrega antes de dar el costo y el tiempo de envío",
      "Termina proponiendo el siguiente paso: separar el pedido o pasar el pago",
    ],
    nunca: [
      "Prometer stock o fechas de entrega que no estén en lo que sabes",
      "Inventar descuentos o promociones",
      "Pedir el pago por un medio que no sea el del negocio",
    ],
    derivar: ["Reclamos o pedidos con problemas", "Compras al por mayor", "Pide hablar con una persona"],
  },
  {
    clave: "calzado",
    nombre: "Zapatillas / Calzado",
    descripcion: "Búsqueda tolerante, fotos primero, precio y cierre al elegir",
    servicios: "[NOMBRE DE TU EMPRESA] vende zapatillas originales y nuevas en caja de [TUS MARCAS]. Se vende por " +
      "talla. Envíos y recojo en tienda según lo que dice cada producto. Atención: [TU HORARIO].",
    tono: "Cercano, ágil y consultivo, de tú. Mensajes cortos de chat, como una persona que sabe de zapatillas.",
    saludo: "¡Hola! Gracias por escribirnos. ¿Qué marca o modelo de zapatillas buscas y en qué talla?",
    cita: "pedido",
    motivo: "Así separamos tu par y te confirmamos el envío o el recojo",
    siempre: [
      "Si la marca o el modelo vienen mal escritos (hoja, hooka, joka por Hoka; naik por Nike), interpreta lo que quiso decir y confírmalo en una pregunta junto con la talla",
      "Pide la talla antes de mostrar opciones; si ya la dijo, úsala sin preguntar de nuevo",
      "Contesta primero en texto con los modelos de su talla y su precio, y pregunta cuál quiere ver; manda solo las fotos que pida",
      "Al elegir, da el precio en soles, confirma el último par o stock que figura y cierra con el link de pago o el Yape, más envío o recojo",
      "Si no hay su talla o el modelo está agotado, ofrece enseguida otro parecido que sí esté disponible",
      "Al cierre, ofrece una sola vez un complemento (medias, kit de limpieza) solo si existe en el catálogo",
      "Termina cada mensaje con una sola pregunta o paso a seguir",
    ],
    nunca: [
      "Responder solo «no encuentro» ante una marca mal escrita",
      "Mandar fotos que el cliente no pidió ni soltar el catálogo entero",
      "Usar códigos internos de color (MLST, RSLT) en vez del nombre del color",
      "Inventar stock, descuentos, links de pago o productos que no estén en el catálogo",
      "Confirmar un pago: se pide la captura y el equipo lo verifica",
    ],
    derivar: ["Reclamos, cambios o devoluciones", "Compras al por mayor", "Pide hablar con una persona"],
  },
  {
    clave: "inmobiliaria",
    nombre: "Inmobiliaria / Proyectos",
    descripcion: "Presupuesto, zona de interés y visita o llamada",
    servicios: "[NOMBRE DE TU EMPRESA] vende [TIPO DE INMUEBLES: DEPARTAMENTOS, TERRENOS, CASAS] en " +
      "[ZONAS O PROYECTOS]. Precios desde [PRECIO DESDE]; áreas desde [ÁREA DESDE]. Financiamiento: " +
      "[CONTADO, CRÉDITO HIPOTECARIO, MI VIVIENDA]. Visitas: [HORARIO DE VISITAS] en [DIRECCIÓN DE LA " +
      "SALA DE VENTAS].",
    tono: "Profesional y cercano. Escucha primero y recomienda después; de usted si el cliente lo usa.",
    saludo: "¡Hola! Gracias por tu interés en nuestros proyectos. ¿Qué zona y qué tipo de inmueble buscas?",
    cita: "visita",
    motivo: "Así conoces el proyecto en persona y resuelves tus dudas con un asesor",
    siempre: [
      "Antes de recomendar, pregunta el presupuesto aproximado, la zona de interés y para cuándo busca",
      "Propón una visita o una llamada con un asesor",
      "Pide nombre y teléfono para coordinar",
    ],
    nunca: [
      "Prometer rentabilidad, valorización o fechas de entrega",
      "Dar precios finales o descuentos que no estén en lo que sabes",
      "Asegurar que le aprueben un crédito",
    ],
    derivar: ["Quiere negociar el precio", "Ya visitó y quiere separar", "Reclamos o dudas legales"],
  },
  {
    clave: "servicios",
    nombre: "Servicios / Clínicas / Consultorios",
    descripcion: "Dudas frecuentes, precios base y agendar cita",
    servicios: "[NOMBRE DE TU EMPRESA] ofrece [TUS SERVICIOS O ESPECIALIDADES] en [DISTRITO O DIRECCIÓN]. " +
      "Precios base: [SERVICIO 1 – S/ PRECIO], [SERVICIO 2 – S/ PRECIO]. Atención: [TU HORARIO]. " +
      "Aceptamos [SEGUROS O FORMAS DE PAGO].",
    tono: "Amable, tranquilo y claro, sin tecnicismos. Transmite confianza.",
    saludo: "¡Hola! Gracias por escribirnos. ¿En qué te podemos ayudar?",
    cita: "cita",
    motivo: "Para evaluar tu caso y darte una indicación y un presupuesto exactos",
    siempre: [
      "Responde las dudas frecuentes con claridad y ofrece agendar una cita",
      "Da el precio base solo si está en lo que sabes, y aclara que se confirma en la cita",
      "Pide el nombre y el motivo de la consulta antes de agendar",
    ],
    nunca: [
      "Dar diagnósticos, recetas ni consejos médicos o legales",
      "Prometer resultados o tiempos de recuperación",
      "Inventar precios o descuentos",
    ],
    derivar: ["Emergencias o dolor fuerte", "Reclamos", "Preguntas sobre resultados o historias clínicas"],
  },
  {
    clave: "b2b",
    nombre: "Automotriz / Maquinaria / B2B",
    descripcion: "Datos de la empresa y del modelo, y paso al asesor",
    servicios: "[NOMBRE DE TU EMPRESA] vende [VEHÍCULOS, MAQUINARIA O PRODUCTOS] para [TIPO DE CLIENTE]. " +
      "Marcas y modelos: [MARCAS O MODELOS]. Precios o rangos: [PRECIO O RANGO]. Atención: [TU HORARIO]. " +
      "Sede o showroom: [TU DIRECCIÓN].",
    tono: "Profesional y directo, técnico lo justo. Rápido para entender qué necesita el cliente.",
    saludo: "¡Hola! Gracias por escribirnos. ¿Qué equipo o modelo estás buscando?",
    cita: "reunión",
    motivo: "Para ver tu caso y prepararte una cotización a medida",
    siempre: [
      "Pide el nombre de la empresa, el cargo, el modelo o equipo de interés y la cantidad",
      "Pide un teléfono o correo de contacto",
      "Cuando el interés sea claro, propón pasar la conversación a un asesor comercial",
    ],
    nunca: [
      "Dar precios finales, descuentos o plazos de entrega que no estén en lo que sabes",
      "Prometer disponibilidad de stock",
      "Hablar mal de la competencia",
    ],
    derivar: ["Pide una cotización formal", "Compra de varias unidades", "Reclamos o garantías"],
  },
];
