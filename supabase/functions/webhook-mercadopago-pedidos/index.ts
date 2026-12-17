// webhook-mercadopago-pedidos — confirma un pedido de la tienda cuando Mercado Pago cobra el link de pago.
//
// No es el webhook de las suscripciones (`webhook-mercadopago`): ese activa planes de Lima Retail y no
// se toca. Este recibe solo los avisos de pagos de los links que crea el agente, porque cada link lleva
// su `notification_url` con el negocio en el query (`?t=<tenant_id>`).
//
// ── Lo que no se cree ───────────────────────────────────────────
// Nada del aviso. Solo aporta el identificador del pago y de qué negocio dice ser. El estado, el
// importe, la moneda y a qué pedido pertenece salen de PREGUNTARLE a Mercado Pago con la cuenta de ese
// negocio: un aviso inventado no encuentra ningún pago y no pasa nada. Y aunque el pago exista, solo
// confirma un pedido si es de ESE negocio, está aprobado, en soles y por el importe del pedido.
//
// ── Qué contesta ────────────────────────────────────────────────
//   200  entendido y resuelto o anotado (incluye «no es nuestro» y «no cuadra, lo mira una persona»)
//   500  falló algo nuestro: que Mercado Pago reintente, así el pago se recupera solo
import { anotar, db } from "../_shared/base.ts";
import { firmaValida } from "../webhook-mercadopago/firma.js";
import { cuentaMP } from "../_shared/cobromp.ts";
import { enviarTexto } from "../_shared/whatsapp.ts";
import { guardarMensajePropio } from "../_shared/datos.ts";
import { clienteDelTenant } from "../_shared/cliente.ts";
import { mensajeDePagoRecibido, pagoCubrePedido } from "../_compartido/cobromp.js";

const MP_API = "https://api.mercadopago.com";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const registrar = (...partes: unknown[]) => console.log("[webhook-mp-pedidos]", ...partes);

function secretosDeFirma(): string[] {
  return [Deno.env.get("MP_WEBHOOK_SECRET"), Deno.env.get("MP_WEBHOOK_SECRET_TEST")].filter((s): s is string => !!s);
}

Deno.serve(async (peticion) => {
  if (peticion.method !== "POST") return new Response("solo POST", { status: 405 });

  const url = new URL(peticion.url);
  let cuerpo: Record<string, any> = {};
  try {
    cuerpo = await peticion.json();
  } catch {
    cuerpo = {};
  }
  const dataId = url.searchParams.get("data.id") ?? (cuerpo?.data?.id != null ? String(cuerpo.data.id) : "");
  const tipo = String(cuerpo?.type ?? url.searchParams.get("topic") ?? url.searchParams.get("type") ?? "");
  const tenantId = url.searchParams.get("t") ?? "";

  // La firma se comprueba y se anota, pero NO corta: lo que protege este camino es preguntarle el pago a
  // Mercado Pago con la cuenta del negocio, y cómo firma Mercado Pago los avisos de un link con su propia
  // `notification_url` no está documentado. Rechazar de más perdería cobros reales; aceptar de más solo
  // cuesta una consulta a la API, que no encuentra nada si el aviso es falso.
  const secretos = secretosDeFirma();
  if (secretos.length) {
    let cuadra = false;
    for (const secreto of secretos) {
      const f = await firmaValida({
        cabeceraFirma: peticion.headers.get("x-signature"),
        requestId: peticion.headers.get("x-request-id") ?? "",
        dataId,
        secreto,
      });
      if (f.ok) { cuadra = true; break; }
    }
    if (!cuadra) registrar("AVISO: la firma no cuadra, se sigue y se confirma contra Mercado Pago | id:", dataId);
  }

  if (tipo !== "payment" || !dataId || !UUID.test(tenantId)) {
    registrar("aviso que no es un pago de pedido, se ignora | tipo:", tipo);
    return new Response("ok", { status: 200 });
  }

  try {
    const cuenta = await cuentaMP(tenantId);
    if (!cuenta) {
      registrar("el negocio no cobra por Mercado Pago, se ignora");
      return new Response("ok", { status: 200 });
    }

    const r = await fetch(`${MP_API}/v1/payments/${encodeURIComponent(dataId)}`, {
      headers: { authorization: `Bearer ${cuenta.token}` },
    });
    if (r.status === 404 || r.status === 400) {
      // Mercado Pago no conoce ese pago con la cuenta de este negocio: aviso ajeno o inventado.
      registrar("pago que Mercado Pago no reconoce, se ignora");
      return new Response("ok", { status: 200 });
    }
    if (!r.ok) throw new Error(`consultar el pago devolvió ${r.status}`);
    const pago = await r.json();

    const referencia = String(pago.external_reference ?? "");
    if (!UUID.test(referencia)) {
      registrar("pago sin referencia de pedido, se ignora");
      return new Response("ok", { status: 200 });
    }

    // El pedido y su total, siempre de ESTE negocio: una referencia ajena no encuentra nada.
    const { data: pedido, error: ep } = await db().from("lr_agente_pedidos")
      .select("id, estado, descuento_pen, wa_id").eq("id", referencia).eq("tenant_id", tenantId).maybeSingle();
    if (ep) throw ep;
    if (!pedido) {
      await anotar("error", "webhook", "pago de Mercado Pago de un pedido que no es de este negocio", { pago: dataId }, null, tenantId);
      return new Response("ok", { status: 200 });
    }
    const { data: lineas, error: el } = await db().from("lr_agente_pedido_lineas")
      .select("cantidad, precio_unitario_pen").eq("pedido_id", referencia).eq("tenant_id", tenantId);
    if (el) throw el;
    const subtotal = (lineas ?? []).reduce((s, l) => s + Math.round(Number(l.precio_unitario_pen) * 100) * Number(l.cantidad), 0) / 100;
    const total = Math.round((subtotal - Number(pedido.descuento_pen ?? 0)) * 100) / 100;

    const veredicto = pagoCubrePedido(pago, { id: referencia, total });
    if (!veredicto.ok) {
      if (veredicto.definitivo) {
        await anotar("error", "webhook", "un pago de Mercado Pago no cubre el pedido: lo revisa una persona",
          { pago: dataId, pedido: referencia, motivo: veredicto.motivo, pagado: pago.transaction_amount, esperado: total },
          pedido.wa_id, tenantId);
      } else {
        registrar("pago aún sin aprobar:", pago.status);
      }
      return new Response("ok", { status: 200 });
    }

    const { data: confirmado, error: ec } = await db().rpc("lr_agente_confirmar_pedido_mp", {
      p_tenant: tenantId,
      p_pedido: referencia,
      p_pago: String(pago.id ?? dataId),
      p_monto: Number(pago.transaction_amount),
    });
    if (ec) {
      // «No está pendiente» o «importe distinto»: ningún reintento lo arregla, una persona lo mira.
      if (/no está pendiente|importe pagado|no tiene productos/i.test(ec.message)) {
        await anotar("error", "webhook", "pago aprobado que no se pudo aplicar al pedido", { pago: dataId, pedido: referencia, error: ec.message }, pedido.wa_id, tenantId);
        return new Response("ok", { status: 200 });
      }
      throw ec;
    }
    await anotar("info", "webhook", confirmado?.repetido ? "aviso repetido de un pago ya confirmado" : "pedido confirmado por Mercado Pago",
      { pago: dataId, pedido: referencia, total }, pedido.wa_id, tenantId);

    // Al cliente se le avisa una sola vez, y lo dice el sistema, no el modelo.
    if (!confirmado?.repetido && pedido.wa_id) {
      try {
        const cliente = await clienteDelTenant(tenantId);
        if (cliente) {
          const texto = mensajeDePagoRecibido(total);
          const id = await enviarTexto(cliente, String(pedido.wa_id), texto);
          await guardarMensajePropio(cliente, String(pedido.wa_id), texto, "asistente", id);
        }
      } catch (e) {
        // El pedido ya está confirmado: un fallo al avisar no puede deshacerlo ni forzar un reintento.
        await anotar("error", "webhook", "pedido confirmado pero no se pudo avisar al cliente", { error: String(e) }, pedido.wa_id, tenantId);
      }
    }
    return new Response("ok", { status: 200 });
  } catch (e) {
    registrar("ERROR al procesar", dataId, "|", e instanceof Error ? e.message : e);
    return new Response("error", { status: 500 });
  }
});
