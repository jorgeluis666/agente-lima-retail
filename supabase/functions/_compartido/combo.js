// Descuento por llevar varios modelos. El monto y el mínimo los pone el negocio en el panel; el CÁLCULO lo hace
// la base (lr_agente_calcular_total) y esto lo repite solo para probarlo y para decidir si ofrecer la herramienta.
// Funciones puras, sin dependencias: las usan Deno y Node.

/**
 * ¿Está activa la oferta? Con el monto en 0 no. Y con cobro por link de Mercado Pago tampoco: el link se arma
 * sin el descuento y la confirmación del pago rechazaría un importe distinto (se activa en la parte 3c).
 */
export function comboActivo(config, cobroMP) {
  return Number(config?.descuento_combo_pen) > 0 && cobroMP !== true;
}

/** Lo mismo que `lr_agente_descuento_combo` de la base: nunca más que el subtotal; 0 si no llega al mínimo. */
export function descuentoCombo(modelos, subtotal, monto, minimo = 2) {
  const m = Number(monto), n = Number(modelos), s = Number(subtotal);
  if (!(m > 0) || !(n >= Math.max(2, Number(minimo) || 2))) return 0;
  return Math.round(Math.min(m, Math.max(s, 0)) * 100) / 100;
}

/** La oferta dicha en una frase, para el revisor: «S/ 20.00 de descuento en el total al llevar 2 o más modelos distintos». */
export function textoOferta(config) {
  const monto = Number(config?.descuento_combo_pen) || 0;
  const minimo = Math.max(2, Number(config?.descuento_combo_min) || 2);
  return `S/ ${monto.toFixed(2)} de descuento en el total al llevar ${minimo} o más modelos distintos`;
}
