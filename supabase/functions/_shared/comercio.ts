// Las tres cosas que el agente de un negocio que VENDE puede hacer con el catálogo: buscar un
// producto, mandar su foto y anotar que alguien lo preguntó o quiere comprarlo.
//
// ── Lo que no se cree del modelo ───────────────────────────────
//
// El negocio sale de `ctx.cliente`, que viene del número al que escribieron: el modelo no lo dice
// ni puede cambiarlo. Los productos se leen siempre con el `tenant_id` de ese cliente, y solo los
// no archivados; los agotados pueden aparecer pero marcados, y no se ofrecen. Los precios que el
// agente dice los lee el servidor de la base en este momento, no los recuerda el modelo.
//
// ── Lo que NO hace ───────────────────────────────────────────────
//
// No confirma ventas ni pagos. Una intención de compra deja un pedido PENDIENTE; confirmarlo es de
// una persona autorizada, desde el panel (Entrega 4). Un «ya pagué» del comprador no confirma nada.
//
// ── Reentregas y reintentos ─────────────────────────────────────
//
// Cada evento lleva la clave `mensaje:producto:tipo`, única por negocio: Meta puede reenviar el
// mensaje y el revisor puede mandar reescribir, y nada se cuenta dos veces. La foto se manda una
// sola vez por producto y mensaje. Y un fallo al mandar la foto NO crea ninguna venta.
import { anotar, db } from "./base.ts";
import { subirMediaAMeta, enviarMedia } from "./whatsapp.ts";
import { guardarMensajePropio } from "./datos.ts";
import type { Cliente } from "./cliente.ts";
import {
  buscarDetallado, deTenis, pideTenis,
  claveEvento,
  filtrarClasificacion,
  listarPorClasificacion,
  quedaronFuera,
  normalizar,
  palabrasDe,
  paraElModelo,
  nombraModelo,
  productosNombrados,
  pieDeFoto,
  preciosDe,
  precioVigente,
  enteroDe,
  soles,
} from "../_compartido/comercio.js";
import { alternativasEnTalla, productosEnTalla, soloDeSuTalla } from "../_compartido/fotostalla.js";
import { tipoDeImagen } from "../_compartido/catalogo.js";
import { precargarCobroMP } from "./cobromp.ts";

const BUCKET = "productos-catalogo";

// Lo mínimo del contexto del asistente que esto necesita. Se declara aquí y no se importa
// `Contexto` para no hacer un círculo con asistente.ts.
export type ContextoComercio = {
  cliente: Cliente;
  conversacion: { wa_id: string };
  config: { catalogo_limite: number };
  turno?: string;
  prueba?: boolean;
  efectos?: Record<string, unknown>;
  // El catálogo leído al empezar el turno.
  catalogo?: Record<string, any>[];
  // La talla que ha dicho el cliente en la conversación, si la dijo.
  tallaCliente?: string | null;
  // Los enteros de los precios del catálogo y de lo que se dijo en este turno: el filtro de
  // estándares los acepta como precios verdaderos.
  catalogoPrecios?: Set<string>;
  preciosTurno?: Set<string>;
  // Cuántas fotos salieron de verdad en este turno.
  fotosEnviadas?: number;
  // Fotos ya subidas (o subiéndose) a Meta en este turno, por producto: ver `prepararFotos`.
  fotosPreparadas?: Map<string, Promise<any>>;
  // Si este negocio cobra por link de Mercado Pago (lo decide `precargarCobroMP`).
  cobroMP?: boolean;
  // El link de pago que se creó en este turno: el webhook lo manda como botón «Pagar ahora».
  linkPago?: string;
  // Lo que el modelo llegó a ver de cada producto: lo usa el revisor.
  productosVistos?: Record<string, unknown>[];
  // El total con descuento que calculó el sistema en este turno (calcular_total o registrar_interes): el revisor
  // acepta un descuento solo si viene de aquí.
  comboTurno?: { subtotal: number; descuento: number; total: number };
};

const anotarDe = (ctx: ContextoComercio) =>
(nivel: "info" | "error", evento: string, detalle: Record<string, unknown> = {}) =>
  anotar(nivel, "claude", evento, detalle, ctx.conversacion.wa_id, ctx.cliente.tenantId);

// Palabras que describen el tipo de producto o el pedido de ver todo, no un producto en concreto.
const PALABRAS_GENERICAS = new Set([
  "zapatilla", "zapatillas", "zapato", "zapatos", "calzado", "tenis", "producto", "productos", "modelo", "modelos",
  "articulo", "articulos", "catalogo", "todo", "todos", "cual", "cuales", "tienes", "tienen", "hay", "disponible",
  "disponibles", "correr", "corre", "running", "runner", "trotar", "trote", "maraton", "deportiva", "deportivas",
]);
const PIDE_CORRER = /\b(corre|correr|running|runner|trotar|trote|maraton)\b/;

async function catalogoDe(tenantId: string) {
  const leer = (columnas: string) => db().from("lr_agente_productos").select(columnas)
    .eq("tenant_id", tenantId).is("archivado_at", null).limit(300);
  const base = "id, nombre, descripcion_comercial, precio_pen, precio_oferta_pen, atributos, condiciones_entrega, fotos, activo";
  let { data, error } = await leer(base + ", stock_cantidad");
  // Mientras el SQL 340 no se haya corrido, el catálogo se lee como siempre: sin control de pares.
  if (error && /stock_cantidad/.test(error.message)) ({ data, error } = await leer(base));
  if (error) throw new Error(`No se pudo leer el catálogo: ${error.message}`);
  return (data ?? []) as unknown as Record<string, any>[];
}

/** Antes de redactar: los precios reales del catálogo, para que el filtro no frene uno verdadero. */
export async function precargarComercio(ctx: ContextoComercio) {
  try {
    ctx.catalogo = await catalogoDe(ctx.cliente.tenantId);
    ctx.catalogoPrecios = preciosDe(ctx.catalogo);
  } catch (e) {
    ctx.catalogoPrecios = new Set();
    await anotarDe(ctx)("error", "no se pudo leer el catálogo", { error: String(e) });
  }
  ctx.preciosTurno = new Set();
  ctx.fotosEnviadas = 0;
  await precargarCobroMP(ctx);
}

async function anotarEvento(ctx: ContextoComercio, productoId: string, tipo: "consulta" | "intencion") {
  if (ctx.prueba || !ctx.turno) return;
  try {
    const { error } = await db().from("lr_agente_eventos_venta").upsert({
      tenant_id: ctx.cliente.tenantId,
      producto_id: productoId,
      wa_id: ctx.conversacion.wa_id,
      tipo,
      origen: "whatsapp",
      dedupe_key: claveEvento(ctx.turno, productoId, tipo),
    }, { onConflict: "tenant_id,dedupe_key", ignoreDuplicates: true });
    if (error) await anotarDe(ctx)("error", "no se pudo anotar el evento", { tipo, error: error.message });
  } catch (e) {
    await anotarDe(ctx)("error", "no se pudo anotar el evento", { tipo, error: String(e) });
  }
}

function recordar(ctx: ContextoComercio, lista: Record<string, any>[]) {
  ctx.preciosTurno ??= new Set();
  ctx.productosVistos ??= [];
  for (const p of lista) {
    ctx.productosVistos.push(p);
    for (const campo of ["precio_vigente", "precio_antes"]) {
      if (p[campo]) ctx.preciosTurno.add(enteroDe(p[campo]));
    }
  }
}

// ── calcular_total ───────────────────────────────────────────────
// Solo lectura. Las cifras las pone la base (precio vigente, descuento por varios modelos): el modelo no suma.
export async function calcularTotal(ctx: ContextoComercio, entrada: Record<string, any>) {
  const items = (Array.isArray(entrada.items) ? entrada.items : []).slice(0, 10)
    .map((i: any) => ({
      producto_id: String(i?.producto_id ?? ""),
      cantidad: Math.min(Math.max(Math.trunc(Number(i?.cantidad) || 1), 1), 99),
    }))
    .filter((i: any) => /^[0-9a-f-]{36}$/i.test(i.producto_id));
  if (!items.length) return { ok: false, motivo: "sin_productos", nota: "Pasa los producto_id que te devolvió buscar_productos." };
  const { data, error } = await db().rpc("lr_agente_calcular_total", { p_tenant: ctx.cliente.tenantId, p_items: items });
  if (error) {
    await anotarDe(ctx)("error", "no se pudo calcular el total", { error: error.message });
    return { ok: false, motivo: "no_se_pudo_calcular", nota: "No inventes el total: dile que una persona se lo confirma." };
  }
  const d = (data ?? {}) as Record<string, any>;
  const lineas = (d.lineas ?? []) as { nombre: string; cantidad: number; precio_unitario_pen: number }[];
  if (!lineas.length) {
    return { ok: false, motivo: "no_disponible", nota: "Ninguno de esos productos está disponible. Ofrece otro parecido." };
  }
  const subtotal = Number(d.subtotal) || 0;
  const descuento = Number(d.descuento_pen) || 0;
  const total = Number(d.total) || 0;
  ctx.preciosTurno ??= new Set();
  for (const n of [subtotal, total, ...(descuento > 0 ? [descuento] : []), ...lineas.map((l) => Number(l.precio_unitario_pen))]) {
    ctx.preciosTurno.add(enteroDe(n.toFixed(2)));
  }
  if (descuento > 0) ctx.comboTurno = { subtotal, descuento, total };
  const faltan = Number(d.faltan) || 0;
  const nota = descuento > 0
    ? "Hay descuento por llevar varios modelos. Di estas cifras tal cual (suma, descuento y total) y ninguna otra. " +
      "Si decide llevar solo uno, se mantiene el precio normal. No digas que la venta está confirmada."
    : d.oferta_activa && faltan > 0
    ? `Con ${faltan} modelo(s) más distinto(s) aplica un descuento de ${soles(d.monto_oferta)} en el total. Hoy el total es ${soles(total)}. ` +
      "Puedes decirlo sin inventar otro monto."
    : "No hay descuento para esta compra. No menciones descuentos ni ofertas por llevar varios.";
  return {
    ok: true,
    aplica_descuento: descuento > 0,
    productos: lineas.map((l) => ({ nombre: l.nombre, cantidad: l.cantidad, precio_unitario: soles(l.precio_unitario_pen) })),
    suma: soles(subtotal),
    ...(descuento > 0 ? { descuento: soles(descuento) } : {}),
    total: soles(total),
    ...((d.omitidos ?? []).length ? { no_disponibles: (d.omitidos as unknown[]).length } : {}),
    nota,
  };
}

/** Los productos en una talla, con la forma que ven el modelo y el revisor: para el envío directo de fotos. */
export async function vistosEnTalla(ctx: ContextoComercio, talla: string) {
  const vistos = productosEnTalla(await catalogoDe(ctx.cliente.tenantId), talla).map(paraElModelo);
  recordar(ctx, vistos);
  return vistos;
}

/**
 * Si el mensaje nombra una marca o un modelo del catálogo, la búsqueda se hace antes de llamar al modelo:
 * contesta de una vez en lugar de pedir la herramienta y esperar otra vuelta.
 */
export async function buscarAdelantado(
  ctx: ContextoComercio,
  texto: string,
): Promise<{ resultado: string; consultaAnotada: boolean } | null> {
  const consulta = productosNombrados(ctx.catalogo ?? [], texto);
  if (!consulta) return null;
  const salida = await buscarProductos(ctx, { consulta });
  if (!salida.encontrados) return null;
  // Si nombró un modelo, la consulta se anota aquí y el modelo de lenguaje no gasta otra vuelta en hacerlo.
  // Una sola por pregunta, aunque el modelo tenga varios colores: el primero que haya en su talla.
  let consultaAnotada = false;
  if (nombraModelo(ctx.catalogo ?? [], texto) && "productos" in salida) {
    const lista = salida.productos as Record<string, any>[];
    const elegido = soloDeSuTalla(
      lista.map((p) => ({ id: p.producto_id })),
      lista,
      ctx.tallaCliente,
    )[0]?.id ?? lista[0]?.producto_id;
    if (elegido) {
      await anotarEvento(ctx, String(elegido), "consulta");
      consultaAnotada = true;
    }
  }
  return { resultado: JSON.stringify({ consulta, ...salida }), consultaAnotada };
}

// ── buscar_productos ─────────────────────────────────────────────
export async function buscarProductos(ctx: ContextoComercio, entrada: Record<string, any>) {
  const consulta = String(entrada.consulta ?? "").slice(0, 200);
  const catalogo = await catalogoDe(ctx.cliente.tenantId);
  const filtros: Record<string, unknown> = { uso: entrada.uso, pisada: entrada.pisada, tonalidad: entrada.tonalidad };
  // «Para correr» es uso deportivo aunque el modelo no haya puesto el filtro.
  if (!String(filtros.uso ?? "").trim() && PIDE_CORRER.test(normalizar(consulta))) filtros.uso = "deportiva";
  const conFiltros = Object.values(filtros).some((v) => String(v ?? "").trim());
  // Palabras que no nombran ningún producto («zapatillas», «modelos», «para correr»): buscarlas no encuentra nada
  // y el cliente se quedaría sin ver lo que hay. Si solo quedan esas, se lista lo disponible.
  const palabras = palabrasDe(consulta).filter((p) => !PALABRAS_GENERICAS.has(p));
  const consultaUtil = palabras.join(" ");
  // Si pide tenis y hay modelos de ese deporte, se busca solo entre ellos: si no, salía el principio del catálogo.
  const paraTenis = pideTenis(consulta) ? deTenis(catalogo) : [];
  const verTodo = !paraTenis.length && (entrada.ver_catalogo === true || (!!consulta.trim() && !consultaUtil));
  const limite = verTodo ? 10 : ctx.config.catalogo_limite;
  const base = paraTenis.length ? paraTenis : catalogo;
  // Con palabras de producto se busca como siempre y después se filtra; sin palabras pero con un filtro
  // («deportivas», «oscuras») o pidiendo ver el catálogo se lista lo que hay para vender y encaja.
  const buscado = consultaUtil
    ? buscarDetallado(base, consultaUtil, paraTenis.length ? 10 : limite)
    : { productos: conFiltros || verTodo || paraTenis.length ? listarPorClasificacion(base, filtros, paraTenis.length ? 10 : limite) : [], aproximada: false };
  const hallados = consultaUtil ? filtrarClasificacion(buscado.productos, filtros) : buscado.productos;
  const aproximada = buscado.aproximada;
  if (!hallados.length) {
    return {
      ok: true,
      encontrados: 0,
      nota: "No hay coincidencias. No inventes: pregunta qué producto busca, o ofrece que lo revise una persona.",
    };
  }
  const vistos = hallados.map(paraElModelo);
  recordar(ctx, vistos);
  const fuera = quedaronFuera(base, consultaUtil, filtros, hallados);
  // Nada de lo encontrado está en su talla: la búsqueda trae ya qué ofrecer en su lugar.
  const otras = alternativasEnTalla(catalogo, hallados, ctx.tallaCliente);
  const enSuTalla = (otras?.productos ?? []).map(paraElModelo);
  if (enSuTalla.length) recordar(ctx, enSuTalla);
  return {
    ok: true,
    encontrados: vistos.length,
    ...(aproximada ? {
      aproximada: true,
      aviso: "El cliente escribió algo distinto (error de tipeo). Si el parecido es claro, sigue con naturalidad con el nombre correcto; si dudas, confirma con una pregunta y pide su talla en el mismo mensaje.",
    } : {}),
    productos: vistos,
    ...(fuera.length && !otras ? {
      tambien_hay: fuera.slice(0, 10).map((p: { nombre: string }) => p.nombre),
      aviso_mas: "«productos» NO son todos: también coinciden los de «tambien_hay». Di en una frase que hay más modelos y ofrece " +
        "mostrarlos, sin nombrarlos ni contarlos todavía. Si el cliente ya pidió ver más, búscalos por su nombre.",
    } : {}),
    ...(otras ? {
      talla_del_cliente: ctx.tallaCliente,
      ninguno_en_su_talla: true,
      ...(enSuTalla.length ? { [otras.mismaMarca ? "misma_marca_en_su_talla" : "otra_marca_en_su_talla"]: enSuTalla } : {}),
      aviso_talla: enSuTalla.length
        ? "Ninguno de «productos» está en su talla: no se los listes. Dilo en una frase y ofrécele lo que sí está en su talla, con su precio."
        : "No hay NADA en su talla en todo el catálogo. Dilo en una frase. No ofrezcas ni recomiendes un producto de otra talla " +
          "(no le va a quedar: no lo llames «la más cercana»), no lo nombres ni mandes su foto. Ofrece anotar su pedido para el encargado.",
    } : {}),
    ...(verTodo && !consultaUtil ? {
      catalogo_completo: true,
      aviso_catalogo: "El cliente quiere ver lo que hay. Nombra cada modelo con su precio, uno por línea y sin inventar nada; el sistema los mostrará en carrusel con su foto.",
    } : {}),
    nota: "Solo ofrece los que tienen disponible=true. Si pide un producto con disponible=false, dile que está agotado. " +
      "No digas cuántos pares hay: solo si trae ultimo_par=true puedes decir que es el último par. " +
      "Di solo lo que aparece en datos_registrados. Si hay varios parecidos, pregunta cuál. " +
      "El envío o la entrega, solo según condiciones_entrega; si no aparece, no lo inventes.",
  };
}

// ── enviar_foto ──────────────────────────────────────────────────
//
// Son dos pasos: dejar la foto subida a Meta (lo lento) y mandarla. Cuando salen varias, el primero se hace a la vez
// para todas (`prepararFotos`) y el segundo de una en una, para que lleguen en el orden pedido.

/** O la foto ya subida, o la respuesta que explica por qué ese producto no lleva foto. */
async function subirFoto(ctx: ContextoComercio, id: string) {
  const { data: p } = await db().from("lr_agente_productos")
    .select("id, nombre, precio_pen, precio_oferta_pen, fotos, activo")
    .eq("id", id).eq("tenant_id", ctx.cliente.tenantId).is("archivado_at", null).maybeSingle();
  if (!p) return { ok: false, motivo: "producto_no_existe" };
  if (!p.activo) return { ok: false, motivo: "agotado", nota: "Está agotado: no se manda su foto ni se ofrece." };
  const ruta = (p.fotos as string[] | null)?.[0];
  if (!ruta || !ruta.startsWith(ctx.cliente.tenantId + "/")) return { ok: false, motivo: "sin_foto" };

  if (ctx.prueba) return { ok: true, nota: "(prueba: no se envió la foto)" };

  const { data: archivo, error } = await db().storage.from(BUCKET).download(ruta);
  if (error || !archivo) throw error ?? new Error("foto no disponible");
  const bytes = new Uint8Array(await archivo.arrayBuffer());
  const mime = tipoDeImagen(bytes);
  if (!mime) throw new Error("la foto no es una imagen válida");
  const mediaId = await subirMediaAMeta(ctx.cliente, bytes, mime, "producto." + (mime === "image/png" ? "png" : mime === "image/webp" ? "webp" : "jpg"));
  return { p, mediaId };
}

const ID_DE_PRODUCTO = /^[0-9a-f-]{36}$/i;
const MAX_FOTOS_A_LA_VEZ = 10;

/** Sube a la vez las fotos que se van a mandar. Espera a que terminen todas; un fallo lo cuenta después cada envío. */
export async function prepararFotos(ctx: ContextoComercio, ids: unknown[]): Promise<void> {
  const listas = (ctx.fotosPreparadas ??= new Map());
  const pendientes = [...new Set(ids.map((i) => String(i ?? "")))]
    .filter((id) => ID_DE_PRODUCTO.test(id) && !listas.has(id) && !ctx.efectos?.[`foto:${id}`])
    .slice(0, MAX_FOTOS_A_LA_VEZ);
  for (const id of pendientes) listas.set(id, subirFoto(ctx, id));
  await Promise.allSettled(pendientes.map((id) => listas.get(id)));
}

export async function enviarFotoProducto(ctx: ContextoComercio, entrada: Record<string, any>) {
  const id = String(entrada.producto_id ?? "");
  if (!ID_DE_PRODUCTO.test(id)) return { ok: false, motivo: "producto_no_valido" };

  // Una sola vez por producto y mensaje: si el revisor manda reescribir, la foto no sale otra vez.
  const clave = `foto:${id}`;
  const efectos = (ctx.efectos ??= {});
  if (efectos[clave]) return efectos[clave];

  let salida: Record<string, unknown>;
  try {
    const lista = await (ctx.fotosPreparadas?.get(id) ?? subirFoto(ctx, id));
    if (!("mediaId" in lista)) return lista;
    const { p, mediaId } = lista;
    const pie = pieDeFoto(p);
    const wamid = await enviarMedia(ctx.cliente, ctx.conversacion.wa_id, "imagen", mediaId, pie);
    await guardarMensajePropio(ctx.cliente, ctx.conversacion.wa_id, `(foto) ${pie}`, "asistente", wamid);
    ctx.fotosEnviadas = (ctx.fotosEnviadas ?? 0) + 1;
    ctx.preciosTurno ??= new Set();
    ctx.preciosTurno.add(enteroDe(precioVigente(p).toFixed(2)));
    await anotarEvento(ctx, id, "consulta");
    salida = { ok: true, nota: "La foto ya salió con el nombre del producto. No la describas de más: pregunta cuál le gusta o si quiere ver otra." };
  } catch (e) {
    // Si la foto no sale, se sigue con el texto y NO se anota ninguna venta ni intención.
    await anotarDe(ctx)("error", "no se pudo mandar la foto", { producto_id: id, error: String(e) });
    salida = {
      ok: false,
      motivo: "no_se_pudo_enviar",
      nota: "La foto no salió. NO digas que la enviaste: di que no pudiste mandarla ahora y ofrece intentarlo de nuevo si la pide otra vez.",
    };
  }
  efectos[clave] = salida;
  return salida;
}

// ── registrar_interes ────────────────────────────────────────────
export async function registrarInteres(ctx: ContextoComercio, entrada: Record<string, any>) {
  const tipo = entrada.tipo === "intencion" ? "intencion" : entrada.tipo === "consulta" ? "consulta" : null;
  if (!tipo) return { ok: false, motivo: "tipo_no_valido" };
  const items = (Array.isArray(entrada.items) ? entrada.items : []).slice(0, 5)
    .map((i: any) => ({ producto_id: String(i?.producto_id ?? ""), cantidad: Math.min(Math.max(Math.trunc(Number(i?.cantidad) || 1), 1), 99) }))
    .filter((i: any) => /^[0-9a-f-]{36}$/i.test(i.producto_id));
  if (!items.length) return { ok: false, motivo: "sin_productos" };

  if (ctx.prueba) return { ok: true, nota: "(prueba: no se anotó nada)" };

  if (tipo === "consulta") {
    for (const i of items) await anotarEvento(ctx, i.producto_id, "consulta");
    return { ok: true, nota: "Anotado." };
  }

  // Intención: la base relee precio y disponibilidad, y deja un pedido PENDIENTE. Nada se confirma.
  const efectos = (ctx.efectos ??= {});
  const clave = "intencion:" + items.map((i: any) => `${i.producto_id}x${i.cantidad}`).sort().join(",");
  if (efectos[clave]) return efectos[clave];

  const { data, error } = await db().rpc("lr_agente_registrar_intencion", {
    p_tenant: ctx.cliente.tenantId,
    p_wa_id: ctx.conversacion.wa_id,
    p_items: items,
  });
  if (error) {
    await anotarDe(ctx)("error", "no se pudo anotar la intención", { error: error.message });
    return { ok: false, motivo: "no_se_pudo_anotar", nota: "No prometas el pedido: dile que una persona lo confirma." };
  }
  const lineas = (data?.lineas ?? []) as { producto_id: string; nombre: string; cantidad: number; precio_unitario_pen: number }[];
  for (const l of lineas) await anotarEvento(ctx, l.producto_id, "intencion");
  const subtotal = lineas.reduce((s, l) => s + l.cantidad * Number(l.precio_unitario_pen), 0);
  // Lo calculó la base sobre todas las líneas del pedido (no solo las de este mensaje).
  const descuento = Math.max(0, Number((data as any)?.descuento_pen) || 0);
  const totalPedido = Number((data as any)?.total);
  ctx.preciosTurno ??= new Set();
  for (const l of lineas) ctx.preciosTurno.add(enteroDe(Number(l.precio_unitario_pen).toFixed(2)));
  if (lineas.length) ctx.preciosTurno.add(enteroDe(subtotal.toFixed(2)));
  if (descuento > 0 && Number.isFinite(totalPedido)) {
    ctx.preciosTurno.add(enteroDe(descuento.toFixed(2)));
    ctx.preciosTurno.add(enteroDe(totalPedido.toFixed(2)));
    ctx.comboTurno = { subtotal: Number((data as any)?.subtotal) || subtotal, descuento, total: totalPedido };
  }

  const salida = {
    ok: lineas.length > 0,
    pedido_pendiente: lineas.map((l) => ({ nombre: l.nombre, cantidad: l.cantidad, precio_unitario: soles(l.precio_unitario_pen) })),
    subtotal_estimado: soles(subtotal),
    ...(descuento > 0 && Number.isFinite(totalPedido)
      ? { descuento_por_varios_modelos: soles(descuento), total_estimado_con_descuento: soles(totalPedido) }
      : {}),
    no_disponibles: (data?.omitidos ?? []).length,
    nota: "El pedido queda PENDIENTE: lo confirma una persona del negocio. NO digas que la venta está confirmada ni " +
      "que el pago se recibió. Dile que el equipo le confirma y le indica cómo pagar.",
  };
  efectos[clave] = salida;
  return salida;
}
