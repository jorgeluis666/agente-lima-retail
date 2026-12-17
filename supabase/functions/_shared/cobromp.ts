// El cobro con Mercado Pago del agente de ventas: con qué cuenta cobra cada negocio y cómo se crea el link
// de un pedido. Las reglas puras (qué lleva el link, cuándo un pago lo cubre) viven en
// `_compartido/cobromp.js`, que también prueba Node.
//
// ── Con qué cuenta se cobra ──────────────────────────────────────
//
//   plataforma         la de Lima Retail (MP_ACCESS_TOKEN). Es la demo: el dinero entra a Lima Retail.
//   plataforma_prueba  la misma aplicación en modo pruebas (MP_ACCESS_TOKEN_TEST): nadie paga de verdad.
//   propia             la del propio negocio, conectada por OAuth (autoservicio). El dinero va directo a
//                      su cuenta. Sus tokens están en `lr_agente_mp_cuentas`, que solo lee la service_role.
//
// Sin fila activa en esa tabla el negocio no cobra por aquí y el agente ni siquiera ve la herramienta.
import { anotar, db } from "./base.ts";
import {
  construirPreferencia,
  linkDePreferencia,
  totalDeLineas,
  urlDeAviso,
} from "../_compartido/cobromp.js";
import { enteroDe, soles } from "../_compartido/comercio.js";
import type { ContextoComercio } from "./comercio.ts";

const MP_API = "https://api.mercadopago.com";
const VUELTA = "https://agente.limaretail.com/pago.html";

export type CuentaMP = { modo: string; token: string; prueba: boolean };

/** Renueva el token de un negocio con cuenta propia si le queda menos de un día. */
async function renovarSiHaceFalta(fila: Record<string, any>): Promise<string | null> {
  const expira = fila.expira_at ? Date.parse(fila.expira_at) : 0;
  if (expira > Date.now() + 24 * 3600 * 1000) return String(fila.access_token);
  const id = Deno.env.get("MP_APP_CLIENT_ID");
  const secreto = Deno.env.get("MP_APP_CLIENT_SECRET");
  if (!id || !secreto || !fila.refresh_token) return fila.access_token ? String(fila.access_token) : null;
  const r = await fetch(`${MP_API}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_id: id, client_secret: secreto, grant_type: "refresh_token", refresh_token: fila.refresh_token }),
  });
  const c = await r.json().catch(() => ({}));
  if (!r.ok || !c.access_token) {
    await anotar("error", "claude", "no se pudo renovar el token de un negocio", { estado: r.status }, null, fila.tenant_id);
    return null;
  }
  await db().from("lr_agente_mp_cuentas").update({
    access_token: c.access_token,
    refresh_token: c.refresh_token ?? fila.refresh_token,
    expira_at: new Date(Date.now() + Number(c.expires_in ?? 15552000) * 1000).toISOString(),
  }).eq("tenant_id", fila.tenant_id);
  return String(c.access_token);
}

/** La cuenta con la que cobra este negocio, o null si no cobra por Mercado Pago. */
export async function cuentaMP(tenantId: string): Promise<CuentaMP | null> {
  const { data, error } = await db().from("lr_agente_mp_cuentas")
    .select("tenant_id, modo, activo, access_token, refresh_token, expira_at")
    .eq("tenant_id", tenantId).maybeSingle();
  if (error || !data || !data.activo) return null;
  if (data.modo === "plataforma") {
    const t = Deno.env.get("MP_ACCESS_TOKEN");
    return t ? { modo: data.modo, token: t, prueba: false } : null;
  }
  if (data.modo === "plataforma_prueba") {
    const t = Deno.env.get("MP_ACCESS_TOKEN_TEST");
    return t ? { modo: data.modo, token: t, prueba: true } : null;
  }
  const t = await renovarSiHaceFalta(data);
  return t ? { modo: "propia", token: t, prueba: false } : null;
}

/** Antes de redactar: ¿puede este negocio cobrar por link? Decide si el agente ve la herramienta. */
export async function precargarCobroMP(ctx: ContextoComercio & { cobroMP?: boolean }) {
  try {
    ctx.cobroMP = !!(await cuentaMP(ctx.cliente.tenantId));
  } catch {
    ctx.cobroMP = false;
  }
}

// ── crear_link_de_pago ───────────────────────────────────────────
export async function crearLinkDePago(ctx: ContextoComercio, entrada: Record<string, any>) {
  const items = (Array.isArray(entrada.items) ? entrada.items : []).slice(0, 5)
    .map((i: any) => ({
      producto_id: String(i?.producto_id ?? ""),
      cantidad: Math.min(Math.max(Math.trunc(Number(i?.cantidad) || 1), 1), 99),
    }))
    .filter((i: any) => /^[0-9a-f-]{36}$/i.test(i.producto_id));
  if (!items.length) return { ok: false, motivo: "sin_productos", nota: "Pregunta cuál producto quiere antes de pasar el link." };
  if (ctx.prueba) return { ok: true, nota: "(prueba: no se creó ningún link)" };

  const cuenta = await cuentaMP(ctx.cliente.tenantId);
  if (!cuenta) {
    return { ok: false, motivo: "sin_cuenta", nota: "Este negocio no cobra con link. Dale solo los datos de «Cómo cobra el negocio»." };
  }

  const nota = String(entrada.nota ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
  const { data, error } = await db().rpc("lr_agente_pedido_para_pago", {
    p_tenant: ctx.cliente.tenantId,
    p_wa_id: ctx.conversacion.wa_id,
    p_items: items,
    p_nota: nota,
  });
  if (error) {
    await anotar("error", "claude", "no se pudo armar el pedido de pago", { error: error.message }, ctx.conversacion.wa_id, ctx.cliente.tenantId);
    return { ok: false, motivo: "no_se_pudo_armar", nota: "No prometas el link: dile que una persona le pasa el pago." };
  }
  const lineas = (data?.lineas ?? []) as { producto_id: string; nombre: string; cantidad: number; precio_unitario_pen: number }[];
  if (!lineas.length || !data?.pedido_id) {
    return { ok: false, motivo: "no_disponible", nota: "Ese producto ya no está disponible. Ofrece otro parecido y no pases ningún link." };
  }
  const total = totalDeLineas(lineas);

  let preferencia: Record<string, any>;
  try {
    const cuerpo = construirPreferencia({
      pedidoId: data.pedido_id,
      tenantId: ctx.cliente.tenantId,
      lineas,
      urlAviso: urlDeAviso(Deno.env.get("SUPABASE_URL")!, ctx.cliente.tenantId),
      urlVuelta: VUELTA,
    });
    const r = await fetch(`${MP_API}/checkout/preferences`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${cuenta.token}`,
        "content-type": "application/json",
        "x-idempotency-key": `${data.pedido_id}:${total.toFixed(2)}`,
      },
      body: JSON.stringify(cuerpo),
    });
    preferencia = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`Mercado Pago contestó ${r.status}: ${String(preferencia?.message ?? "").slice(0, 160)}`);
  } catch (e) {
    await anotar("error", "claude", "no se pudo crear el link de pago", { error: String(e) }, ctx.conversacion.wa_id, ctx.cliente.tenantId);
    return { ok: false, motivo: "mercadopago_fallo", nota: "No prometas el link: dile que una persona le pasa el pago en un momento." };
  }

  const link = linkDePreferencia(preferencia, cuenta.prueba);
  if (!link) {
    await anotar("error", "claude", "Mercado Pago no devolvió un link válido", {}, ctx.conversacion.wa_id, ctx.cliente.tenantId);
    return { ok: false, motivo: "sin_link", nota: "No prometas el link: dile que una persona le pasa el pago." };
  }
  await db().rpc("lr_agente_pedido_anotar_link", {
    p_tenant: ctx.cliente.tenantId,
    p_pedido: data.pedido_id,
    p_preferencia: String(preferencia.id ?? ""),
    p_total: total,
  });
  await anotar("info", "claude", "link de pago creado", { pedido: data.pedido_id, total, modo: cuenta.modo }, ctx.conversacion.wa_id, ctx.cliente.tenantId);

  ctx.preciosTurno ??= new Set();
  ctx.preciosTurno.add(enteroDe(total.toFixed(2)));
  for (const l of lineas) ctx.preciosTurno.add(enteroDe(Number(l.precio_unitario_pen).toFixed(2)));

  ctx.linkPago = link;
  return {
    ok: true,
    link,
    total: soles(total),
    productos: lineas.map((l) => ({ nombre: l.nombre, cantidad: l.cantidad })),
    vigencia: "24 horas",
    nota: "Pega el link EXACTAMENTE como está, sin cambiarlo ni acortarlo. Dile el total y que paga ahí con Yape o tarjeta " +
      "y que apenas se acredite el pago el sistema se lo confirma solo. NO digas que ya pagó: lo confirma el sistema, no tú.",
  };
}
