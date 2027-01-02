// Webhook de WhatsApp: lo que Meta llama cada vez que alguien escribe al número de un cliente.
//
// Es el motor del producto, portado de LR Suite. Lo que cambia respecto de allí cabe en tres
// frases, y las tres son la misma: aquí hay más de un negocio.
//
//   · De quién es el mensaje se decide por el número al que llegó, y si no está dado de alta NO se
//     atiende. En la Suite había un respaldo —«si no se sabe, es de Lima Retail»— que aquí sería
//     una fuga. Ver `_shared/cliente.ts`.
//   · Antes de gastar un token se pregunta si el plan lo permite. Ver `_shared/freno.ts`.
//   · El CRM de la agencia no está. Lo que vendemos como «lead único» es una conversación, que ya
//     se guarda. Ver el final de `_shared/datos.ts`.
//
// Despliegue: supabase functions deploy whatsapp --no-verify-jwt
// (tiene que ser pública: la llama Meta, no un usuario con sesión; la autenticidad se comprueba
// con la firma del App Secret, no con JWT).
//
// ORDEN DE DESPLIEGUE, y no es un detalle: **primero el SQL, después las funciones.** Esta función
// llama a `lr_agente_abrir_atencion()`, que la crea `producto/BBDD/40-motor.sql`. Si se despliega
// antes, el freno falla al preguntar y —como falla hacia el NO— **el bot se queda mudo para todos**:
// los mensajes se guardan sin responder. La bitácora lo dice con esas palabras, pero más vale no
// llegar ahí.
import { anotar, corrida, db, erroresDesde, secreto } from "../_shared/base.ts";
import {
  aBase64,
  CLASE_TEXTO,
  descargarMediaBytes,
  elModeloLoPuedeVer,
  firmaValida,
  enviarPayload,
  enviarTexto,
  guardarWaba,
  mensajesEntrantes,
  wabaDeWebhook,
  type Entrante,
} from "../_shared/whatsapp.ts";
import { clienteDelMensaje, type Cliente } from "../_shared/cliente.ts";
import { guardarMedia } from "../_shared/media.ts";
import { hayTranscripcion, transcribir } from "../_shared/voz.ts";
import {
  abrirConversacion,
  registrarOrigenAnuncio,
  type Adjunto,
  anotarRevision,
  guardarMensajeCliente,
  guardarEstadoIA,
  guardarMensajePropio,
  historial,
  leerConfig,
  leerConocimiento,
  leerCriterios,
  leerEstandares,
  leerReglasModulos,
  leerTemas,
  leerAudiosDeMomentos,
  leerGoogle,
  leerModo,
  marcarConversacion,
} from "../_shared/datos.ts";
import { responder, type Contexto } from "../_shared/asistente.ts";
import { contextoDe } from "../_shared/recursos.ts";
import { abrirAtencion, liberarReserva, motivoDelFreno } from "../_shared/freno.ts";
import { precargarComercio } from "../_shared/comercio.ts";
import { atajoDeFotos, atajoDeNombre, atajoDeTalla } from "../_shared/atajo.ts";
import { soloDeSuTalla } from "../_compartido/fotostalla.js";
import { enviarCarrusel } from "../_shared/carrusel.ts";
import { enviarAudioDeCobro, enviarAudioDeProductos, enviarAudiosDeTemas } from "../_shared/audio.ts";
import { resolverFormato, sumarFormato, tipoDeEntrada } from "../_compartido/formato.js";
import { enviarDocumentoDelNegocio, enviarUbicacionDeTienda } from "../_shared/ubidoc.ts";
import { conCache } from "../_shared/cache.ts";
import { buildWhatsAppPayload } from "../_compartido/payloadwa.js";
import {
  marcaDe,
  modelosOfrecidos,
  ofreceFotos,
  opcionesDeModelos,
  parecidos,
  recortarHistorial,
  distritoDe, tallaDe,
  recientes,
  vigente,
} from "../_compartido/estadoconv.js";
import { atenderAdministrativo, esNumeroAdmin } from "../_shared/admin-wa.ts";

// Lo que se responde a lo que no se puede leer. Dice qué llegó, para que no parezca que el
// mensaje se perdió, y qué hacer para avanzar igual.
const sinLeer = (que: string) =>
  `Recibí ${que}, pero todavía no puedo abrirlo. Si me lo cuentas en un mensaje avanzamos ahora ` +
  `mismo; si hace falta verlo, lo revisa alguien del equipo.`;

// inicio: el reloj de esta atención. Con él se miden las corridas que ve el Control de
// Automatización y se sabe qué errores de la bitácora son de este mensaje y no de otro.
async function atender(
  entrante: Entrante,
  inicio: number,
  cliente: Cliente,
  // Donde se deja la reserva de Tokens LR para que quien llama la suelte al terminar, salga por
  // donde salga esta función (hay muchos `return`).
  reserva: { id: string | null; pendientes?: Promise<unknown>[] },
) {
  // «Previo» es una suma de pasos en fila. Cada `marca` guarda cuánto tardó el tramo desde la anterior, para que
  // Diagnóstico enseñe cuál de ellos es el lento. Solo mide: no cambia lo que se hace ni su orden.
  const subPrevio: Record<string, number> = {};
  let ultimaMarca = inicio;
  const marca = (nombre: string) => {
    const t = Date.now();
    subPrevio[nombre] = (subPrevio[nombre] ?? 0) + (t - ultimaMarca);
    ultimaMarca = t;
  };
  // La conversación, la configuración y la modalidad no dependen una de otra: se piden a la vez. Cada lectura a la
  // base cuesta un viaje de ida y vuelta, y antes se hacían en fila (tres viajes seguidos).
  //
  // La configuración se lee aquí arriba y no abajo con las demás, y el motivo es el dinero: si el
  // negocio tiene el bot apagado o la conversación la lleva una persona, no hay que transcribir su
  // nota de voz, y transcribir cuesta. En LR Suite esto daba igual porque la factura era nuestra.
  const [conversacion, config, modoLeido] = await Promise.all([
    // Si llegó desde un anuncio, se anota de cuál (sirve para contar ventas por anuncio).
    abrirConversacion(cliente, entrante.waId, entrante.nombre).then(async (c) => {
      if (entrante.anuncio) await registrarOrigenAnuncio(cliente, entrante.waId, entrante.anuncio);
      return c;
    }),
    leerConfig(cliente),
    // La modalidad casi no cambia: se recuerda unos segundos (ver _shared/cache.ts). La configuración NO, porque ahí
    // están el interruptor del bot y la lista de prueba, que tienen que surtir efecto al instante.
    conCache(cliente.tenantId, "modo", () => leerModo(cliente)),
  ]);
  const atiende = config.bot_activo && conversacion.estado !== "humano";
  marca("conversacion");

  // Un mensaje de texto se puede guardar mientras se pide el permiso del plan: no necesita de él. Una nota de voz o
  // una imagen sí pasan antes por la descarga, así que esas se guardan más abajo, como siempre.
  const guardarTextoP = !entrante.media && entrante.texto
    ? guardarMensajeCliente(cliente, entrante.waId, entrante.texto, entrante.waMessageId, undefined)
    : null;
  // Las lecturas del negocio no dependen del permiso: arrancan a la vez y se esperan más abajo, ya resueltas casi
  // siempre. Solo si el bot va a contestar (si no, no se leen). El `.catch` vacío evita un rechazo sin atender si
  // el turno termina antes de usarlas; el error real sale igual al esperarlas.
  const lecturasP = atiende
    ? Promise.all([
      conCache(cliente.tenantId, "estandares", () => leerEstandares(cliente)),
      conCache(cliente.tenantId, "conocimiento", () => leerConocimiento(cliente)),
      conCache(cliente.tenantId, "criterios", () => leerCriterios(cliente)),
      conCache(cliente.tenantId, "reglas_modulos", () => leerReglasModulos(cliente)),
      conCache(cliente.tenantId, "temas", () => leerTemas(cliente)),
      conCache(cliente.tenantId, "audios_momentos", () => leerAudiosDeMomentos(cliente)),
      config.calendar_id ? leerGoogle(cliente) : Promise.resolve(null),
    ])
    : null;
  lecturasP?.catch(() => {});
  // El material de apoyo de «Agentes IA» también se lee ya, a la vez que lo demás, y no cuando el modelo lo pide: antes
  // era una consulta más en fila justo antes de la primera llamada. `contextoDe` nunca rechaza (si falla devuelve vacío).
  const contextoWaP = atiende ? contextoDe("whatsapp") : null;

  // Y la doble llave. Se pregunta solo si el bot iba a contestar: si el negocio lo tiene apagado,
  // no se le gasta un lead del plan por un mensaje que nadie iba a responder.
  const [permisoR, guardadoR] = await Promise.allSettled([
    atiende ? abrirAtencion(cliente, entrante.waId) : Promise.resolve({ ok: false as const } as Awaited<ReturnType<typeof abrirAtencion>>),
    guardarTextoP ?? Promise.resolve(null),
  ]);
  // Si el permiso salió bien, la reserva se anota ANTES de propagar cualquier otro error: así `finally` la suelta.
  if (permisoR.status === "fulfilled") reserva.id = permisoR.value.reserva_id ?? null;
  if (permisoR.status === "rejected") throw permisoR.reason;
  if (guardadoR.status === "rejected") throw guardadoR.reason;
  const permiso = permisoR.value;
  const textoGuardado = guardadoR.value;
  const puedeIA = atiende && permiso.ok;
  marca("plan");

  // Lo que vino sin ser texto. Una imagen o un sticker los mira el modelo; lo demás —una nota de
  // voz, un video, un PDF— se reconoce, se dice qué llegó y lo ve una persona.
  //
  // Esto importa más de lo que parece: un prospecto que manda la captura de su cuenta de
  // anuncios está enseñando justo lo que hay que mirar, y hasta ahora recibía «solo puedo leer
  // mensajes de texto».
  let imagen: { base64: string; mime: string } | undefined;
  // Y además se guarda una copia en el bucket privado, sea lo que sea: así la bandeja puede
  // enseñar la foto, poner a sonar la nota de voz o dar el documento a descargar. Antes los bytes
  // de una imagen se tiraban en cuanto el modelo la había mirado, y en el hilo quedaba «(imagen)».
  let adjunto: Adjunto | undefined;
  // Una nota de voz que sí se pudo pasar a texto deja de ser «algo que no leo» y sigue el camino
  // normal, el mismo que un mensaje escrito.
  let transcrito = false;
  if (entrante.media) {
    const nombre = entrante.media.archivo || "";
    const bajada = await descargarMediaBytes(cliente, entrante.media.id);
    marca("descarga");
    if (bajada) {
      const mime = bajada.mime || entrante.media.mime;
      adjunto = {
        clase: entrante.media.clase,
        ruta: await guardarMedia(cliente.tenantId, entrante.waId, entrante.waMessageId, bajada.bytes, mime, nombre),
        mime,
        archivo: nombre,
        bytes: bajada.bytes.byteLength,
      };
      if (elModeloLoPuedeVer(entrante.media)) {
        imagen = { base64: aBase64(bajada.bytes), mime };
        // Lo que se guarda como texto del mensaje es el pie de foto, o una marca: el hilo se lee
        // como una conversación y el adjunto va en sus propias columnas.
        entrante.texto = entrante.media.pie ||
          (entrante.media.clase === "sticker" ? "(sticker)" : "(imagen)");
      } else if (entrante.media.clase === "audio" && puedeIA && hayTranscripcion()) {
        // Claude no oye, así que la nota de voz pasa antes por un transcriptor y lo que sale ocupa
        // el lugar del texto del mensaje: de ahí en adelante es una conversación normal. El audio
        // se queda igual en el hilo, con su reproductor, para que una persona pueda contrastar.
        //
        // Si no sale nada, o sale algo que no da para contestar —silencio, ruido, dos palabras—,
        // esto se queda en null y la nota de voz se deriva al equipo como siempre. Callarse es
        // mejor que contestar a lo que no se entendió.
        const dicho = await transcribir(bajada.bytes, mime, cliente.tenantId, entrante.waId);
        marca("voz");
        if (dicho) {
          entrante.texto = dicho;
          transcrito = true;
        }
      }
    } else {
      // Demasiado grande o Meta no lo dio. Queda constancia de que llegó algo.
      adjunto = { clase: entrante.media.clase, ruta: null, mime: entrante.media.mime, archivo: nombre };
    }

    if (!imagen && !transcrito) {
      const que = entrante.media.archivo
        ? `${CLASE_TEXTO[entrante.media.clase]} («${entrante.media.archivo}»)`
        : CLASE_TEXTO[entrante.media.clase];
      const aviso = sinLeer(que);
      const nuevo = await guardarMensajeCliente(
        cliente,
        entrante.waId,
        entrante.media.pie || `(${entrante.media.clase})`,
        entrante.waMessageId,
        adjunto,
      );
      if (!nuevo) return;
      await corrida("asistente-webhook", "ok", inicio, { mensaje: entrante.media.clase }, null, cliente.tenantId);
      await db().from("lr_suite_agenda_solicitudes").insert({
        tenant_id: cliente.tenantId,
        wa_id: entrante.waId,
        tipo: "otro",
        detalle: `Envió ${que} y el asistente no lo lee.`,
      });
      await marcarConversacion(cliente, entrante.waId, { atencion: "solicitud" });
      // El aviso solo sale si el bot estaba contestando. Con el plan frenado no se le escribe nada
      // a nadie: ver el bloque del freno más abajo, que explica por qué el silencio es lo correcto.
      if (puedeIA) {
        const id = await enviarTexto(cliente, entrante.waId, aviso);
        await guardarMensajePropio(cliente, entrante.waId, aviso, "asistente", id);
      }
      return;
    }
  }

  if (!entrante.texto) return;

  marca("adjunto");
  // Idempotencia: Meta reintenta el mismo webhook y no se contesta dos veces lo mismo.
  // El texto suelto ya se guardó arriba, a la vez que el permiso; lo que llegó como imagen o nota de voz se guarda ahora.
  const nuevo = guardarTextoP
    ? textoGuardado
    : await guardarMensajeCliente(
      cliente,
      entrante.waId,
      entrante.texto,
      entrante.waMessageId,
      adjunto,
    );
  if (!nuevo) {
    await anotar("info", "webhook", "mensaje repetido, ignorado", {
      wa_message_id: entrante.waMessageId,
    }, entrante.waId, cliente.tenantId);
    return;
  }
  await corrida("asistente-webhook", "ok", inicio, { mensaje: "texto" }, null, cliente.tenantId);
  marca("guardar");

  // El asistente calla si el negocio lo apagó o si alguien del equipo tomó la conversación. En LR
  // Suite había además un segundo interruptor, el del catálogo de «Agentes IA»; aquí no se porta,
  // porque ese apaga a todos los clientes a la vez.
  if (!atiende) {
    await marcarConversacion(cliente, entrante.waId, { atencion: "solicitud" });
    await anotar("info", "webhook", "mensaje guardado sin responder", {
      motivo: conversacion.estado === "humano" ? "conversacion_humana" : "bot_apagado",
    }, entrante.waId, cliente.tenantId);
    return;
  }

  // Y el freno del plan. Pasa exactamente lo mismo que con el bot apagado, y eso es el diseño: el
  // mensaje ya está guardado, la conversación queda marcada y cae en «sin responder» de la bandeja,
  // donde una persona del negocio lo contesta como contestaría cualquier otro. No se pierde nada.
  //
  // Lo que NO se hace es escribirle al que preguntó. Da la tentación de mandar un «este negocio
  // alcanzó su límite», y sería un error de dos maneras: le cuenta a un desconocido las interioridades
  // comerciales de nuestro cliente, y lo hace con un mensaje que Meta cobra. Quien tiene que
  // enterarse del tope es el negocio, en su panel, no su prospecto por WhatsApp.
  if (!permiso.ok) {
    await marcarConversacion(cliente, entrante.waId, { atencion: "solicitud" });
    await anotar("info", "webhook", "mensaje guardado sin responder", {
      motivo: "freno_del_plan",
      detalle: motivoDelFreno(permiso),
    }, entrante.waId, cliente.tenantId);
    return;
  }

  // El historial necesita que el mensaje del cliente ya esté guardado (lo trae), así que arranca ahora y se espera
  // junto al catálogo, más abajo, en vez de ir después de él.
  const historialP = historial(cliente, entrante.waId, 20);
  historialP.catch(() => {});

  const [estandares, conocimiento, criterios, reglasModulos, temas, audiosMomentos, google] = await lecturasP!;
  marca("lecturas");

  // Prueba controlada. Con números en la lista, el asistente solo contesta a esos; a los demás
  // les guarda el mensaje y marca la conversación para que la vea una persona. Es el escalón que
  // faltaba entre «apagado para todos» y «abierto a todos», y el que permite probar con gente
  // avisada sin que el número quede expuesto.
  const suyo = entrante.waId.replace(/\D/g, "");
  if (config.numeros_permitidos.length && !config.numeros_permitidos.includes(suyo)) {
    await marcarConversacion(cliente, entrante.waId, { atencion: "solicitud" });
    await anotar("info", "webhook", "mensaje guardado sin responder", {
      motivo: "fuera_de_la_lista_de_prueba",
    }, entrante.waId);
    return;
  }

  const ctx: Contexto = {
    // Sin esto, las tres RPC de la agenda caerían en el respaldo del cliente cero y las citas de
    // todos los negocios acabarían en la misma cuenta. Ver el comentario del tipo Contexto.
    cliente,
    conversacion: { ...conversacion, nombre: entrante.nombre ?? conversacion.nombre },
    config,
    google,
    estandares,
    conocimiento,
    criterios,
    reglasModulos,
    temas,
    audiosMomentos,
    citaCreada: null,
    huecosOfrecidos: [],
    // El id de este mensaje identifica el turno: una reserva propuesta aquí solo puede
    // confirmarse en otro mensaje, nunca en este.
    turno: entrante.waMessageId,
    imagen,
    modo: modoLeido,
    pendientes: [],
  };
  // Lo que quede por anotar (consumo) lo espera `procesar` antes de soltar la reserva, salga como salga el turno.
  reserva.pendientes = ctx.pendientes;

  // Un «sí» corto después de «¿quieres que te mande la foto?» no se le pregunta al modelo: es lo que
  // lo hacía volver a listar los mismos productos. Las fotos salen directo (ver _shared/atajo.ts).
  const estadoPrevio = (conversacion.estado_ia ?? {}) as Record<string, any>;
  // «Formato inteligente»: lo que Meta dice de este mensaje y lo que ya se usó, para que el modelo elija el formato.
  if (ctx.modo === "ecommerce" && config.formato_ia === true) {
    ctx.formatoDatos = {
      tipoEntrada: tipoDeEntrada({ media: entrante.media, botonId: entrante.botonId, texto: entrante.texto }),
      desdeAnuncio: !!entrante.anuncio,
      usadosAntes: Array.isArray(estadoPrevio.formatos_usados) ? estadoPrevio.formatos_usados.map(String).slice(-5) : [],
    };
  }
  // «Pedir el nombre primero»: la primera respuesta de una conversación nueva es solo esa pregunta.
  if (ctx.modo === "ecommerce" && await atajoDeNombre(ctx as any, estadoPrevio)) return;
  // «Me interesa» en una tarjeta del carrusel: llega como botón con el id del modelo. Para el agente es lo mismo que
  // si el cliente hubiera escrito qué modelo quiere.
  if (entrante.botonId && /^elijo_/.test(entrante.botonId)) {
    const id = entrante.botonId.slice(6);
    const nombre = (Array.isArray(estadoPrevio.modelos) ? estadoPrevio.modelos : []).find((m: any) => m?.id === id)?.nombre;
    entrante.texto = nombre ? `Me interesa el ${nombre}` : "Me interesa este modelo";
  }
  if (typeof estadoPrevio.nombre_cliente === "string" && estadoPrevio.nombre_cliente) ctx.nombreCliente = estadoPrevio.nombre_cliente;
  if (ctx.modo === "ecommerce" && await atajoDeFotos(ctx as any, entrante.texto, estadoPrevio, entrante.botonId)) return;
  if (ctx.modo === "ecommerce" && !entrante.media && await atajoDeTalla(ctx as any, entrante.texto, estadoPrevio)) return;
  marca("atajos");
  // Nota de voz del tema que el cliente acaba de nombrar: sale antes de la respuesta, una vez por conversación.
  if (ctx.modo === "ecommerce") {
    await enviarAudiosDeTemas(ctx as any, entrante.texto, estadoPrevio);
    // «Cobro y pago»: si el cliente habla de pagar y no salió ya la nota de un tema, sale esta.
    await enviarAudioDeCobro(ctx as any, entrante.texto, estadoPrevio);
  }
  marca("audios");

  // Un negocio que vende necesita los precios reales del catálogo antes de redactar: el filtro de
  // estándares los acepta como verdaderos y no frena una respuesta correcta.
  let todos: Awaited<ReturnType<typeof historial>>;
  if (ctx.modo === "ecommerce") {
    // El catálogo y el historial se piden a la vez: no dependen uno del otro.
    [, todos] = await Promise.all([precargarComercio(ctx), historialP]);
    // Lo que se encontró en el turno anterior no se vuelve a buscar para seguir la misma charla: el
    // modelo y el revisor lo reciben como ya visto.
    if (vigente(estadoPrevio) && Array.isArray(estadoPrevio.vistos)) {
      ctx.productosVistos = [...estadoPrevio.vistos];
      ctx.estadoIA = estadoPrevio;
    }
    ctx.tallaCliente = tallaDe(todos.filter((m) => m.rol === "cliente").map((m) => m.texto)) ??
      (vigente(estadoPrevio) ? estadoPrevio.talla ?? null : null);
    // El distrito que ya dijo, aunque haya quedado fuera de los mensajes que el modelo relee.
    const distrito = distritoDe(todos.filter((m) => m.rol === "cliente").map((m) => m.texto)) ??
      (vigente(estadoPrevio) ? estadoPrevio.distrito ?? null : null);
    if (distrito) ctx.estadoIA = { ...(ctx.estadoIA ?? {}), distrito };
  } else {
    todos = await historialP;
  }
  marca("catalogo");
  const msPrevio = Date.now() - inicio;
  // El modelo ve solo los últimos mensajes (4 a 12, por defecto 6): menos texto que leer y menos que
  // pagar. Lo que importa del resto va en el estado de la conversación.
  const previos = ctx.modo === "ecommerce" ? recortarHistorial(todos, config.ventana_historial) : todos;
  // Cuántas veces ha contestado ya el asistente aquí. Se cuenta sobre los últimos 20 mensajes y
  // no sobre la conversación entera: con un tope de tres o cuatro, que es para lo que sirve, los
  // veinte últimos lo cubren de sobra, y en una conversación más larga la cuenta se queda corta
  // por arriba —sigue por encima del tope—, que es el lado seguro.
  ctx.respuestasDadas = todos.filter((m) => m.rol === "asistente").length;

  if (contextoWaP) ctx.contextoWa = await contextoWaP;
  const resultado = await responder(ctx, previos);

  // La respuesta sale como botones, lista o botón «Pagar ahora» cuando conviene: el cliente toca en vez
  // de escribir y no hay duda de cuál quiere. Es el código quien arma el payload (_compartido/payloadwa.js)
  // a partir de los productos que de verdad devolvió el catálogo; el modelo solo escribe el texto.
  const vistosTurno = [...new Map((ctx.productosVistos ?? []).map((p: any) => [p.producto_id, p])).values()];
  const normal = ctx.modo === "ecommerce" && !resultado.transferido && resultado.veredicto !== "frenado";
  const ofrecidos = normal && ofreceFotos(resultado.texto)
    ? soloDeSuTalla(modelosOfrecidos(resultado.texto, vistosTurno, 10), vistosTurno, ctx.tallaCliente)
    : [];
  const linkPago = normal && ctx.linkPago && resultado.texto.includes(ctx.linkPago) ? ctx.linkPago : null;
  // «Formato inteligente»: lo que el modelo pidió, si se puede con lo que hay. Sin pedido o sin ajuste, todo sale como siempre.
  const candidatos = normal && !linkPago && !ctx.fotosEnviadas
    ? soloDeSuTalla(modelosOfrecidos(resultado.texto, vistosTurno, 10), vistosTurno, ctx.tallaCliente)
    : [];
  const decidido = config.formato_ia === true && ctx.formatoPedido
    ? resolverFormato(ctx.formatoPedido.formato, {
      usarBotones: config.usar_botones,
      modelos: candidatos.length,
      audioYaEnviado: (ctx.audiosTurno?.enviados.length ?? 0) > 0,
      linkDePago: !!linkPago,
      ubicacion: !!config.ubicacion,
      documentos: (config.documentos ?? []).map((d) => d.nombre),
      documento: ctx.formatoPedido.documento,
    })
    : null;
  const formato = decidido?.formato ?? null;
  const armado = buildWhatsAppPayload(
    entrante.waId,
    linkPago
      ? {
        // El link va en el botón; en el cuerpo queda el resto del mensaje.
        mensaje: resultado.texto.split(linkPago).join("").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim() || "Aquí puedes pagar:",
        url_cta: { texto: "Pagar ahora", url: linkPago },
      }
      : formato === "botones" || formato === "lista"
      ? { mensaje: resultado.texto, tipo_sugerido: formato, opciones: opcionesDeModelos(candidatos, vistosTurno) }
      : formato === "texto" || formato === "carrusel" || formato === "audio_solo" || formato === "ubicacion" || formato === "documento"
      ? { mensaje: resultado.texto, tipo_sugerido: "texto" }
      : { mensaje: resultado.texto, opciones: opcionesDeModelos(ofrecidos, vistosTurno) },
    config,
  );
  const desdeEnvio = Date.now();
  let waMessageId: string | null = null;
  // Si la respuesta nombra dos o más modelos con foto, se muestran en carrusel (una tarjeta por modelo). Si no se
  // puede, sale la lista o el texto de siempre.
  // Con «Formato inteligente» solo sale carrusel si el modelo lo pidió y se pudo; sin el ajuste, la regla de siempre.
  const nombrados = normal && !linkPago && !ctx.fotosEnviadas && config.usar_botones && (formato === null || formato === "carrusel")
    ? candidatos : [];
  let carruselEnviado = false;
  if (nombrados.length >= 2) {
    const idCarrusel = await enviarCarrusel(ctx as any, resultado.texto, nombrados, vistosTurno as any, true);
    if (idCarrusel !== null) { waMessageId = idCarrusel || null; carruselEnviado = true; }
  }
  if (carruselEnviado) {
    // ya salió
  } else if (formato === "audio_solo") {
    // La nota de voz del tema ya salió y responde todo: no se manda el texto. Queda guardado para el historial.
  } else if (armado.tipo !== "texto") {
    try {
      waMessageId = await enviarPayload(cliente, armado.payload);
    } catch (error) {
      // Lo interactivo es una mejora: si Meta lo rechaza, el mensaje sale igual como texto.
      await anotar("error", "webhook", "no se pudo mandar el mensaje interactivo", { error: String(error), tipo: armado.tipo }, entrante.waId, cliente.tenantId);
      waMessageId = await enviarTexto(cliente, entrante.waId, resultado.texto);
    }
  } else {
    waMessageId = await enviarTexto(cliente, entrante.waId, resultado.texto);
  }
  const msEnvio = Date.now() - desdeEnvio;
  await guardarMensajePropio(cliente, entrante.waId, resultado.texto, "asistente", waMessageId);
  // «Formato inteligente»: el pin de la tienda o un PDF van a continuación del texto (que ya salió). Si falla, se anota.
  let extraEnviado = false;
  if (formato === "ubicacion") extraEnviado = await enviarUbicacionDeTienda(cliente, entrante.waId, config);
  else if (formato === "documento" && decidido?.documento) extraEnviado = await enviarDocumentoDelNegocio(cliente, entrante.waId, config, decidido.documento);
  // «Productos y venta»: la primera vez que la respuesta mostró productos, la nota de voz va después del texto.
  if (normal && vistosTurno.length) await enviarAudioDeProductos(ctx as any, estadoPrevio);

  // El estado para el siguiente turno: qué se ofreció, qué modelos se mostraron, talla y marca.
  if (ctx.modo === "ecommerce") {
    // Se guardan los más recientes: con los primeros 5, lo recién buscado se olvidaba y el revisor lo tomaba por inventado.
    const vistos = recientes(ctx.productosVistos?.length ? ctx.productosVistos : estadoPrevio.vistos ?? []);
    await guardarEstadoIA(cliente, entrante.waId, {
      fase: carruselEnviado ? "eligiendo" : ofrecidos.length ? "esperando_foto" : ctx.fotosEnviadas ? "eligiendo" : null,
      modelos: carruselEnviado ? nombrados : ofrecidos.length ? ofrecidos : estadoPrevio.modelos ?? [],
      vistos,
      talla: tallaDe(todos.filter((m) => m.rol === "cliente").map((m) => m.texto)) ?? estadoPrevio.talla ?? null,
      marca: marcaDe(vistos.slice(-5)) ?? estadoPrevio.marca ?? null,
      distrito: ctx.estadoIA?.distrito ?? estadoPrevio.distrito ?? null,
      // El nombre que dio el cliente y si ya se le preguntó: sobreviven a cada turno.
      nombre_cliente: ctx.nombreCliente ?? estadoPrevio.nombre_cliente ?? null,
      nombre_preguntado: estadoPrevio.nombre_preguntado === true,
      // La talla cuyas fotos ya salieron solas (no se repiten).
      fotos_talla: estadoPrevio.fotos_talla ?? null,
      // Las notas de voz que ya salieron en esta conversación (no se repiten).
      audios_enviados: Array.isArray(estadoPrevio.audios_enviados) ? estadoPrevio.audios_enviados : [],
      // Los formatos usados en la conversación (los últimos 5), para que el modelo no repita el mismo sin motivo.
      formatos_usados: sumarFormato(estadoPrevio.formatos_usados, config.formato_ia === true ? (carruselEnviado ? "carrusel" : formato === "audio_solo" ? "audio_solo" : (formato === "ubicacion" || formato === "documento") && extraEnviado ? formato : armado.tipo) : null),
      at: new Date().toISOString(),
    });
  }
  await anotarRevision(
    cliente,
    entrante.waId,
    resultado.borrador,
    resultado.texto,
    resultado.veredicto,
    resultado.observaciones,
    resultado.intentos,
    config.modelo_validacion!,
  );

  await marcarConversacion(cliente, entrante.waId, {
    ...(resultado.citaCreada ? { etapa: "agendado" } : {}),
    // Frenado: salió la respuesta segura. Con reparos: salió el mensaje del asistente pero el
    // revisor seguía objetando. Los dos casos los mira una persona, por motivos distintos.
    ...(resultado.veredicto === "frenado" || resultado.reparos ? { atencion: "validacion" } : {}),
    ...(entrante.nombre ? { nombre: entrante.nombre } : {}),
    // El semáforo de ventas: lo que el asistente valoró en este turno, si lo valoró.
    ...(ctx.semaforo ? { semaforo: ctx.semaforo, semaforo_at: new Date().toISOString() } : {}),
  });

  // Qué objetó el revisor, cuando objetó algo. Sin esto en la bitácora queda que hubo corrección
  // pero no por qué, que es justo el dato con el que se afina el asistente: si siempre objeta lo
  // mismo, el arreglo está en el prompt y no en seguir corrigiendo uno a uno. Solo va cuando hay
  // algo que decir, para no engordar cada fila con una lista vacía. Se recorta porque es una
  // bitácora, no un archivo: con las tres primeras y su punta se ve el patrón.
  const observaciones = (resultado.observaciones ?? []).slice(0, 3).map((o) => o.slice(0, 200));

  // El consumo (Tokens LR) se anotó mientras el cliente recibía su respuesta; aquí solo se espera lo que falte. Se mide
  // aparte para que Diagnóstico enseñe cuánto pesa y no quede tiempo sin contar.
  const desdeConsumo = Date.now();
  await Promise.allSettled(ctx.pendientes ?? []);
  const msConsumo = Date.now() - desdeConsumo;

  await anotar("info", "webhook", "respondido", {
    veredicto: resultado.veredicto,
    intentos: resultado.intentos,
    cita: resultado.citaCreada?.etiqueta ?? null,
    ...(observaciones.length ? { observaciones } : {}),
    ...(decidido ? { formato: { pedido: ctx.formatoPedido?.formato, aplicado: formato ?? "automatico", ...(decidido?.documento ? { documento: decidido.documento } : {}), ...(formato === "ubicacion" || formato === "documento" ? { extra_enviado: extraEnviado } : {}), motivo: ctx.formatoPedido?.motivo || decidido.motivo, ...(decidido.cambio ? { cambio: decidido.motivo } : {}) } } : {}),
    // Dónde se fue el tiempo, en milisegundos: lo previo (lecturas y descargas), el modelo, las
    // herramientas (catálogo y envío de fotos), el revisor y el envío. Con esto se ve el cuello de botella.
    ms: {
      previo: msPrevio,
      // Cada tramo de «previo» (conversación, config, plan, descarga, voz, adjunto, guardar, lecturas, modo, atajos,
      // audios, catálogo, historial). Si alguno sobra o falta, la suma no es exacta: es solo para ver proporciones.
      previo_detalle: subPrevio,
      modelo: ctx.ms?.modelo ?? 0,
      herramientas: ctx.ms?.herramientas ?? 0,
      revisor: ctx.ms?.revisor ?? 0,
      envio: msEnvio,
      consumo: msConsumo,
      // Cuántas veces se llamó al modelo y al revisor, y cuánto tardó cada herramienta.
      vueltas: ctx.ms?.vueltas ?? 0,
      revisor_llamadas: ctx.ms?.revisor_llamadas ?? 0,
      ...(ctx.ms?.revisor_omitido ? { revisor_omitido: true } : {}),
      ...(ctx.ms?.llamada_ahorrada ? { llamada_ahorrada: true } : {}),
      ...(ctx.ms?.reintento_corto ? { reintento_corto: true } : {}),
      ...(ctx.ms?.herramientas_detalle?.length ? { herramientas_detalle: ctx.ms.herramientas_detalle } : {}),
      total: Date.now() - inicio,
    },
    // Qué módulos del prompt llevó este mensaje y cuántos caracteres tuvo el prompt. Sin «prompt por
    // módulos» no hay lista de módulos y el prompt va completo.
    ...(ctx.modulos || ctx.temasActivos?.length
      ? { modulos: [...(ctx.modulos ?? []), ...(ctx.temasActivos ?? []).map((t) => `tema:${t.nombre}`)] }
      : {}),
    ...(ctx.audiosTurno && (ctx.audiosTurno.enviados.length || ctx.audiosTurno.fallidos.length)
      ? { audio: ctx.audiosTurno }
      : {}),
    ...(ctx.promptChars ? { prompt_chars: ctx.promptChars } : {}),
    // Marcas para el filtro del panel: respuesta lenta (más de 8 s) y repetición del mensaje anterior.
    etiquetas: [
      ...(Date.now() - inicio > 8000 ? ["lenta"] : []),
      ...(parecidos(resultado.texto, [...todos].reverse().find((m) => m.rol === "asistente" && !m.texto.startsWith("(foto)"))?.texto ?? "") ? ["repeticion"] : []),
    ],
    // Salió con el revisor todavía objetando: la conversación ya quedó marcada para que alguien
    // la mire, y aquí queda dicho para poder contarlas.
    ...(resultado.reparos ? { reparos: true } : {}),
  }, entrante.waId, cliente.tenantId);

  // Lo que el Control de Automatización verá de esta atención. El asistente y el calendario
  // anotan sus fallos en la bitácora y siguen contestando, así que se leen de ahí. Un borrador
  // frenado por el filtro no es un error: el filtro hizo su trabajo y queda en el detalle.
  const fallos = await erroresDesde(inicio, ["claude", "validacion", "calendar"], cliente.tenantId);
  const falloCalendar = fallos.find((fallo) => fallo.origen === "calendar") ?? null;
  const falloAsistente = fallos.find((fallo) => fallo.origen !== "calendar") ?? null;
  await corrida(
    "asistente-agenda",
    falloAsistente ? "error" : "ok",
    inicio,
    { veredicto: resultado.veredicto, intentos: resultado.intentos },
    falloAsistente?.evento ?? null,
    cliente.tenantId,
  );
  if (falloCalendar || resultado.citaCreada) {
    await corrida(
      "asistente-calendar",
      falloCalendar ? "error" : "ok",
      inicio,
      { cita: resultado.citaCreada?.etiqueta ?? null },
      falloCalendar?.evento ?? null,
      cliente.tenantId,
    );
  }

  // Limpieza de la bitácora de vez en cuando, para no necesitar otro pg_cron.
  if (Math.random() < 0.05) await db().rpc("lr_suite_agenda_log_limpiar", { p_dias: 30 });
}

async function procesar(payload: unknown) {
  // Cada aviso de Meta trae en entry[].id la cuenta de WhatsApp a la que pertenece el número. Es el
  // dato que hace falta para pedirle a Meta la lista de plantillas, y así se aprende solo, sin que
  // nadie tenga que ir a buscarlo.
  //
  // En LR Suite esto se hacía aquí arriba, de una vez para todo el aviso. Aquí tiene que esperar a
  // saber de quién es el mensaje: la WABA se guarda en la fila del número, y hasta no resolver el
  // cliente no hay fila a la que apuntar.
  const waba = wabaDeWebhook(payload);

  for (const entrante of mensajesEntrantes(payload)) {
    const inicio = Date.now();

    // El número administrativo de Lima Retail (el de «Mi negocio») NO es de ningún cliente: no se
    // busca en `lr_agente_numeros` ni se atiende como a un comprador. Va aparte, y antes de resolver
    // el cliente a propósito: un mensaje a ese número nunca puede acabar en la conversación de un negocio.
    if (esNumeroAdmin(entrante.phoneNumberId)) {
      try {
        await atenderAdministrativo(entrante);
      } catch (error) {
        await anotar("error", "webhook", "no se pudo atender el número administrativo", { error: String(error) });
      }
      continue;
    }

    // De quién es este mensaje. Si el número al que llegó no está dado de alta, no se atiende y no
    // se guarda nada: ver _shared/cliente.ts, que explica por qué callarse es aquí la única opción
    // correcta y en LR Suite no lo era.
    let cliente: Cliente | null = null;
    try {
      cliente = await clienteDelMensaje(entrante.phoneNumberId);
    } catch (error) {
      await anotar("error", "webhook", "no se pudo resolver de quién es el mensaje", {
        error: String(error),
        phone_number_id: entrante.phoneNumberId,
      }, entrante.waId);
    }
    if (!cliente) {
      await corrida("asistente-webhook", "error", inicio, {
        phone_number_id: entrante.phoneNumberId,
      }, "el número no está dado de alta", null);
      continue;
    }

    await guardarWaba(cliente, waba).catch(() => {});

    const reserva: { id: string | null; pendientes?: Promise<unknown>[] } = { id: null };
    try {
      await atender(entrante, inicio, cliente, reserva);
    } catch (error) {
      await anotar("error", "webhook", "no se pudo atender el mensaje", {
        error: String(error),
      }, entrante.waId, cliente.tenantId);
      // En rojo la pieza que de verdad falló, según lo que alcanzó a quedar en la bitácora.
      const fallos = await erroresDesde(inicio, ["claude", "validacion", "calendar"], cliente.tenantId);
      const pieza = fallos.some((fallo) => fallo.origen === "calendar")
        ? "asistente-calendar"
        : fallos.length
          ? "asistente-agenda"
          : "asistente-webhook";
      await corrida(pieza, "error", inicio, {}, String(error).slice(0, 300), cliente.tenantId);
      // Al que escribió no se le manda nada. Antes salía «Tuve un problema técnico…», que además de
      // delatar a una máquina prometía algo —que el equipo ya estaba avisado— que nadie
      // garantizaba. Lo que se hace es dejar la conversación a la vista del equipo del negocio: el
      // mensaje ya está guardado, y con la marca «error» el chat cae en «sin responder» de la
      // bandeja, donde una persona lo contesta como contestaría cualquier otro.
      //
      // Vale igual para un fallo cualquiera y para quedarse sin saldo en el modelo: sin tokens no
      // hay agente, pero sí hay chat.
      try {
        await marcarConversacion(cliente, entrante.waId, { atencion: "error" });
      } catch (fallo) {
        await anotar("error", "webhook", "no se pudo dejar la conversación al equipo", {
          error: String(fallo),
        }, entrante.waId, cliente.tenantId);
      }
    } finally {
      // El consumo que haya quedado por anotar se espera ANTES de soltar la reserva: así el contador del plan ya lo
      // tiene y no se pierde ninguna anotación aunque el turno haya salido por un error.
      await Promise.allSettled(reserva.pendientes ?? []);
      // Lo apartado en el freno se suelta salga como salga: respondido, sin responder o error.
      await liberarReserva(reserva.id);
    }
  }
}

// Meta entrega los mensajes desde Estados Unidos, y Supabase corre la función cerca de quien llama: queda en
// us-east/us-west, a ~190 ms de la base de datos (São Paulo) en cada consulta. Meta no deja poner cabeceras, y
// el parámetro `?forceFunctionRegion=` no lo reenvía en los POST: la función se vuelve a llamar a sí misma
// pidiendo la región de la base con `x-region`, y esa segunda llamada es la que hace el trabajo.
const REGION_BASE = "sa-east-1";

async function reenviarARegion(cuerpo: string, firma: string | null): Promise<Response | null> {
  const region = secreto("REGION_WEBHOOK", false) || REGION_BASE;
  if (region === "off") return null; // interruptor: con este valor todo se atiende donde llegó
  if (Deno.env.get("SB_REGION") === region) return null; // ya estamos en la región de la base
  const base = Deno.env.get("SUPABASE_URL");
  if (!base) return null;
  try {
    const respuesta = await fetch(`${base}/functions/v1/webhook-whatsapp?forceFunctionRegion=${region}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-hub-signature-256": firma ?? "",
        "x-region": region,
        "x-lr-regional": "1", // corta el bucle: la segunda llamada no se reenvía otra vez
      },
      body: cuerpo,
      signal: AbortSignal.timeout(8000),
    });
    // Un 5xx es de la plataforma (la región no arrancó): se atiende aquí. Cualquier otra respuesta es
    // la de la función regional, que ya tomó el mensaje, y se devuelve tal cual para no atenderlo dos veces.
    return respuesta.status >= 500 ? null : respuesta;
  } catch {
    return null; // sin respuesta (red, tiempo): se atiende aquí, mejor lento que perdido
  }
}

Deno.serve(async (peticion) => {
  const url = new URL(peticion.url);

  // Verificación del webhook: Meta pide el challenge una sola vez, al configurarlo.
  if (peticion.method === "GET") {
    const token = url.searchParams.get("hub.verify_token");
    const challenge = url.searchParams.get("hub.challenge") ?? "";
    if (url.searchParams.get("hub.mode") === "subscribe" && token === secreto("WHATSAPP_VERIFY_TOKEN")) {
      return new Response(challenge, { status: 200 });
    }
    return new Response("no", { status: 403 });
  }

  if (peticion.method !== "POST") return new Response("método no permitido", { status: 405 });

  const cuerpo = await peticion.text();
  if (!(await firmaValida(cuerpo, peticion.headers.get("x-hub-signature-256")))) {
    await anotar("error", "webhook", "firma inválida: petición descartada", {
      origen: peticion.headers.get("x-forwarded-for") ?? "",
    });
    return new Response("firma inválida", { status: 403 });
  }

  if (!peticion.headers.get("x-lr-regional")) {
    const regional = await reenviarARegion(cuerpo, peticion.headers.get("x-hub-signature-256"));
    if (regional) return new Response(await regional.text(), { status: regional.status });
  }

  let payload: unknown = {};
  try {
    payload = JSON.parse(cuerpo);
  } catch {
    return new Response("json inválido", { status: 400 });
  }

  // Meta espera el 200 rápido o reintenta: la conversación sigue en segundo plano.
  const trabajo = procesar(payload);
  const runtime = (globalThis as any).EdgeRuntime;
  if (runtime?.waitUntil) runtime.waitUntil(trabajo);
  else await trabajo;

  return new Response("ok", { status: 200 });
});
