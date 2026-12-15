# Runbook: la garantía de 7 días

La pantalla de planes promete: «si no te convence, te devolvemos el 100 % de tu primer pago».
Por ahora se cumple a mano. Esto es lo que hay que hacer cuando un cliente la pide.

---

## Las condiciones, tal como las promete la pantalla

- **Qué se devuelve:** el 100 % del PRIMER pago, sea mensual, trimestral o anual.
- **Hasta cuándo:** 7 días desde ese pago (`fecha_pago` de la cuenta, o la fecha del cobro en
  Mercado Pago, la que sea posterior si hay duda).
- **Por qué motivo:** cualquiera. No se pide justificación; si el cliente cuenta por qué, se anota.
- **Cómo se pide:** por el botón «Ayuda por WhatsApp» del panel. Lo que llega ya trae su correo y
  su negocio.

No cubre renovaciones: la segunda cuota de un plan mensual no se devuelve por esta vía.

## Pasos

1. **Comprobar la fecha.** Super Admin → el cliente → «Gestionar» → pestaña «Suscripción y fechas»:
   mira «Pago». Si pasaron más de 7 días, no corresponde la garantía (se le explica con amabilidad).
2. **Cancelar la suscripción** en el panel de Mercado Pago, para que no vuelvan a cobrarle.
   Sin esto, el reembolso no sirve: la siguiente cuota llegaría igual.
3. **Reembolsar el pago** en Mercado Pago, por el importe completo. Anota el número de operación.
4. **Dar de baja la cuenta en el panel:** Super Admin → «Gestionar» → pestaña «Suscripción y fechas»
   → «Suspender», con una nota que diga «garantía de 7 días» y el número de operación del reembolso.
   Eso corta al agente. Conserva los datos del cliente; si además pide borrarlos, ver la pestaña
   «WhatsApp y peligro».
5. **Avisar al cliente** por WhatsApp: qué se devolvió, por qué medio y en cuánto tiempo lo verá
   (lo decide su banco o tarjeta, no nosotros).

## Cosas a tener en cuenta

- **Si ya pagó con el modo prueba** (`mp_prueba`), no hay dinero que devolver: solo se suspende.
- **El consumo no es motivo para negarla.** Un cliente que gastó casi todo su cupo en 7 días tiene
  derecho igual. El costo de IA de un plan completo es de unos US$ 5 a US$ 48, y es el precio de
  tener una garantía que genera confianza.
- **Es un proceso manual a propósito.** Mover dinero desde el panel es una acción distinta, con su
  propio riesgo y su propia aprobación: no está hecha. Cuando lleguen más de unas pocas peticiones
  al mes, se justifica automatizarla.
