// Escribir el plan en la base. Una sola implementación, usada por el webhook de Mercado Pago y por
// el botón «Ya pagué» del panel.
//
// Están juntas a propósito: son dos caminos hacia el mismo sitio y, si cada uno escribiera por su
// cuenta, bastaría con arreglar un fallo en uno para dejarlo en el otro. Lo que decide quién tiene
// qué plan tiene que ser un único trozo de código.
//
// ── Qué cambió al crear las suscripciones por la API ──────────────────────────
//
// Antes esta función deducía el plan del `preapproval_plan_id` que venía en la suscripción. Las
// suscripciones creadas por la API no lo traen —no cuelgan de un plan de Mercado Pago—, así que
// ahora el plan se recibe ya resuelto: lo busca quien llama, en la fila que escribimos nosotros
// antes de mandar al cliente a pagar. Esta función no adivina: aplica.

import {activaSegunEstado, vigenteHasta} from "./planes.js";

export type Plan = {
  clave: string;
  precio: number;
  moneda: string;
  limite_leads: number;
  limite_tokens: number;
};

export type Suscripcion = {
  id: string;
  estado: string;
  planId: string;
  correo: string;
  /** `external_reference`: lo pusimos nosotros al crearla y vale el `tenant_id`. */
  referencia: string;
  /** El importe que Mercado Pago dice que cobra. Sirve para comprobar, nunca para deducir el plan. */
  importe: number;
};

/** Lee una respuesta de Mercado Pago y se queda con lo que nos importa. */
export function leerSuscripcion(s: Record<string, unknown>, idPorDefecto = ""): Suscripcion {
  const recurrente = (s.auto_recurring ?? {}) as Record<string, unknown>;
  return {
    id: String(s.id ?? idPorDefecto),
    estado: String(s.status ?? ""),
    planId: String(s.preapproval_plan_id ?? ""),
    correo: String(s.payer_email ?? ""),
    // La documentación lo da como texto, pero todos los ejemplos lo devuelven como número. Se
    // normaliza aquí para que nadie más tenga que acordarse.
    referencia: s.external_reference == null ? "" : String(s.external_reference),
    importe: Number(recurrente.transaction_amount ?? 0),
  };
}

export type Resultado =
  | {hecho: "activado"; plan: string}
  | {hecho: "desactivado"}
  | {hecho: "ya_es_de_otra_cuenta"};

/**
 * Deja la cuenta como diga la suscripción.
 *
 * No toca `activo`, que es otra cosa: dice si Lima Retail habilitó la cuenta. Y al desactivar no
 * borra el plan ni los topes, porque dicen qué tenía contratado y hacen falta para entender su
 * consumo pasado y para volver a activarlo si paga de nuevo.
 */
export async function aplicarSuscripcion(
  // deno-lint-ignore no-explicit-any
  db: any,
  tenantId: string,
  sus: Suscripcion,
  plan: Plan,
  // Cuántos meses compró (1, 3 o 12). Decide hasta cuándo vale y cuántos meses figuran contratados.
  meses = 1,
): Promise<Resultado> {
  const activa = activaSegunEstado(sus.estado);

  // Una suscripción pertenece a una cuenta y a una sola. El índice único de la base lo impone de
  // todas formas; esto lo comprueba antes para poder contestar algo que se entienda en vez de
  // dejar escapar un error de clave duplicada.
  const dueño = await db
    .from("lr_agente_tenants")
    .select("id")
    .eq("mp_preapproval_id", sus.id)
    .maybeSingle();
  if (dueño.error) throw dueño.error;
  if (dueño.data && dueño.data.id !== tenantId) return {hecho: "ya_es_de_otra_cuenta"};

  if (activa) {
    const {error} = await db
      .from("lr_agente_tenants")
      .update({
        plan: plan.clave,
        plan_activo: true,
        limite_leads: plan.limite_leads,
        limite_tokens: plan.limite_tokens,
        vigente_hasta: vigenteHasta(Date.now(), meses),
        meses_contratados: meses,
        mp_preapproval_id: sus.id,
      })
      .eq("id", tenantId);
    if (error) throw error;
    return {hecho: "activado", plan: plan.clave};
  }

  const {error} = await db
    .from("lr_agente_tenants")
    .update({plan_activo: false, mp_preapproval_id: sus.id})
    .eq("id", tenantId);
  if (error) throw error;
  return {hecho: "desactivado"};
}

/**
 * Anota un pago que no se pudo aplicar. Lo que no puede pasar es que se pierda en silencio: sin
 * esto, la única señal sería un cliente escribiendo enfadado dos días después, si es que escribe.
 */
// deno-lint-ignore no-explicit-any
export async function anotarHuerfano(db: any, sus: Suscripcion, nota: string) {
  // `upsert` sobre la suscripción: Mercado Pago reintenta, y no queremos veinte filas del mismo
  // pago escondiendo las demás.
  const {error} = await db.from("lr_agente_pagos_huerfanos").upsert(
    {
      mp_preapproval_id: sus.id,
      payer_email: sus.correo,
      preapproval_plan_id: sus.planId,
      estado: sus.estado,
      nota,
    },
    {onConflict: "mp_preapproval_id"},
  );
  if (error) throw error;
}

/**
 * El plan de una suscripción, buscado en la fila que escribimos al crearla.
 *
 * Es el camino normal y es el único que sabe qué pidió el cliente. Devuelve también el tenant, que
 * sale de la misma fila: así «de quién es» y «qué compró» salen del mismo sitio y no pueden
 * contradecirse.
 */
export async function loQuePidio(
  // deno-lint-ignore no-explicit-any
  db: any,
  preapprovalId: string,
): Promise<{tenantId: string; plan: string; precio: number; entorno: string; meses: number} | null> {
  const {data, error} = await db
    .from("lr_agente_suscripciones")
    .select("tenant_id, plan, precio, entorno, meses")
    .eq("mp_preapproval_id", preapprovalId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return {
    tenantId: String(data.tenant_id),
    plan: String(data.plan),
    precio: Number(data.precio),
    entorno: String(data.entorno ?? "produccion"),
    // Las filas anteriores a los ciclos valen 1: la columna se creó con ese valor por defecto.
    meses: Number(data.meses) || 1,
  };
}

/** Deja escrito en qué estado quedó una suscripción nuestra. Si no es nuestra, no hace nada. */
export async function anotarEstado(
  // deno-lint-ignore no-explicit-any
  db: any,
  preapprovalId: string,
  estado: string,
) {
  const {error} = await db
    .from("lr_agente_suscripciones")
    .update({estado})
    .eq("mp_preapproval_id", preapprovalId);
  if (error) throw error;
}
