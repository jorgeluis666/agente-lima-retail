// Escribir el plan en la base. Una sola implementación, usada por el webhook de Mercado Pago y por
// el botón «Ya pagué» del panel.
//
// Están juntas a propósito: son dos caminos hacia el mismo sitio y, si cada uno escribiera por su
// cuenta, bastaría con arreglar un fallo en uno para dejarlo en el otro. Lo que decide quién tiene
// qué plan tiene que ser un único trozo de código.

import {planDe, activaSegunEstado, vigenteHasta} from "./planes.js";

export type Suscripcion = {
  id: string;
  estado: string;
  planId: string;
  correo: string;
};

/** Lee una respuesta de Mercado Pago y se queda con lo que nos importa. */
export function leerSuscripcion(s: Record<string, unknown>, idPorDefecto = ""): Suscripcion {
  return {
    id: String(s.id ?? idPorDefecto),
    estado: String(s.status ?? ""),
    planId: String(s.preapproval_plan_id ?? ""),
    correo: String(s.payer_email ?? ""),
  };
}

export type Resultado =
  | {hecho: "activado"; plan: string}
  | {hecho: "desactivado"}
  | {hecho: "plan_desconocido"}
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
): Promise<Resultado> {
  const plan = planDe(sus.planId);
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

  if (activa && !plan) return {hecho: "plan_desconocido"};

  if (activa) {
    const {error} = await db
      .from("lr_agente_tenants")
      .update({
        plan: plan!.clave,
        plan_activo: true,
        limite_leads: plan!.limite_leads,
        limite_tokens: plan!.limite_tokens,
        vigente_hasta: vigenteHasta(),
        mp_preapproval_id: sus.id,
      })
      .eq("id", tenantId);
    if (error) throw error;
    return {hecho: "activado", plan: plan!.clave};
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
