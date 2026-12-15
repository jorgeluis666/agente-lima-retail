// Lo que el panel de Super Admin calcula sobre las cuentas: el estado que de verdad tienen y los
// números de la cabecera.
//
// Está en .js, como planes.js, para que `node --test` lo pueda importar tal cual: lo que se prueba
// es este archivo y no una copia.
//
// ── Por qué el estado se calcula y no se lee ────────────────────────────────
//
// `estado_servicio` es una etiqueta que escribe el administrador a la vez que `activo`,
// `plan_activo` y `vigente_hasta`. Pero el webhook de Mercado Pago también cambia `plan_activo`
// cuando una suscripción cae, y no toca la etiqueta. Si el tablero se fiara de ella, una cuenta
// que dejó de pagar seguiría saliendo «activa» y sumando al ingreso mensual. Lo que manda es lo que
// de verdad deja trabajar al agente, y la etiqueta solo se usa para lo que ninguna otra columna
// dice: que el cobro va tarde (`past_due`).
import {PLANES} from "./planes.js";

export const CLIENTE_CERO = "lima-retail";
const DIA = 24 * 60 * 60 * 1000;

/** active | trial | past_due | suspended | inactive, según lo que la cuenta puede hacer ahora. */
export function estadoEfectivo(t, ahora = Date.now()) {
  if (!t.activo) return "suspended";
  const vence = t.vigente_hasta ? Date.parse(t.vigente_hasta) : null;
  if (!t.plan_activo || (vence !== null && vence <= ahora)) return "inactive";
  if (t.estado_servicio === "past_due") return "past_due";
  return t.plan === "prueba" ? "trial" : "active";
}

/** Cuánto paga esta cuenta al mes: lo pactado, o el precio de su plan. Una prueba, nada. */
export function ingresoMensual(t) {
  const pactado = t.tarifa_personalizada_pen;
  if (pactado !== null && pactado !== undefined) return Number(pactado);
  return PLANES[t.plan]?.precio ?? 0;
}

/** Fracción de tokens que le quedan: 1 = intacto, 0 = agotado. Sin tope no hay fracción. */
export function saldoTokens(t) {
  const limite = Number(t.limite_tokens || 0);
  if (limite <= 0) return null;
  return Math.max(0, (limite - Number(t.tokens_usados || 0)) / limite);
}

/**
 * La cabecera del tablero y las cuentas con su estado ya puesto.
 *
 * El cliente cero se enseña en la lista pero no cuenta en los ingresos ni en los clientes: es la
 * propia agencia, y sumarla inflaría el ingreso y el número de clientes con algo que nadie paga.
 * Su consumo SÍ cuenta en los tokens y el costo, porque eso lo paga la agencia de verdad.
 *
 * @param {Record<string, any>[]} cuentas
 * @param {number | null} [tipoCambio] soles por dólar, o null si no está configurado: entonces no se
 *   inventa.
 * @param {number} [ahora]
 */
export function calcularKpis(cuentas, tipoCambio = null, ahora = Date.now()) {
  const kpis = {
    ingreso_mensual_pen: 0,
    activos: 0,
    en_prueba: 0,
    por_vencer: 0,
    tokens_usados: 0,
    costo_usd: 0,
    costo_pen: null,
    con_error: 0,
    saldo_bajo: 0,
  };

  const filas = cuentas.map((t) => {
    const estado = estadoEfectivo(t, ahora);
    const saldo = saldoTokens(t);
    const vence = t.vigente_hasta ? Date.parse(t.vigente_hasta) : null;
    const porVencer = (estado === "active" || estado === "trial" || estado === "past_due") &&
      vence !== null && vence > ahora && vence - ahora <= 3 * DIA;
    const conError = !!t.error_at;
    const saldoBajo = (estado === "active" || estado === "trial") && saldo !== null && saldo < 0.1;

    kpis.tokens_usados += Number(t.tokens_usados || 0);
    kpis.costo_usd += Number(t.costo_usd || 0);

    if (t.clave !== CLIENTE_CERO) {
      if (estado === "active") {
        kpis.activos += 1;
        kpis.ingreso_mensual_pen += ingresoMensual(t);
      }
      if (estado === "trial") kpis.en_prueba += 1;
      if (porVencer) kpis.por_vencer += 1;
    }
    if (conError) kpis.con_error += 1;
    if (saldoBajo) kpis.saldo_bajo += 1;

    return {...t, estado, saldo, por_vencer: porVencer, saldo_bajo: saldoBajo};
  });

  if (tipoCambio && tipoCambio > 0) kpis.costo_pen = kpis.costo_usd * tipoCambio;
  return {kpis, cuentas: filas};
}
