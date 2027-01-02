// Preguntas por responder («Mejora tu Agente»): qué suele preguntar un cliente de tienda y qué consultas reales
// derivó el agente a una persona. Solo datos genéricos; las respuestas las escribe cada negocio en su panel.
(function (raiz) {
  // [pregunta, cómo se reconoce que las instrucciones ya la contestan]
  const TIPICAS = [
    ["¿Puedo cambiar el producto o la talla si no me queda?", /cambio de (talla|producto)|cambios? y devoluc|devoluci[oó]n/i],
    ["¿Puedo devolverlo y me regresan el dinero?", /reembols|devolv\w* (el )?dinero|devoluci[oó]n del dinero/i],
    ["¿Dan boleta o factura?", /boleta|factura/i],
    ["¿Tiene garantía?", /garant[ií]a/i],
    ["¿Los productos son originales?", /originales?\b/i],
    ["¿Qué medios de pago aceptan?", /yape|plin|tarjeta|transferencia|medios? de pago/i],
    ["¿Puedo pagar contra entrega?", /contra ?entrega|pag\w+ al recibir/i],
    ["¿Hay cuotas o se puede separar con un adelanto?", /cuotas|adelanto|abono|separar/i],
    ["¿Cuánto cuesta el envío dentro de la ciudad?", /delivery|env[ií]o[^.]{0,40}(S\/|costo|cuesta)/i],
    ["¿Hacen envíos a provincia?", /provincia/i],
    ["¿En cuánto tiempo llega mi pedido?", /tiempo de entrega|plazo de entrega|llega en|\d+ ?(a \d+ )?(horas|d[ií]as)( h[aá]biles)?/i],
    ["¿Dónde está la tienda y se puede recoger?", /recoj|recoger|direcci[oó]n de la tienda|tienda f[ií]sica/i],
    ["¿En qué horario atienden?", /horario|cualquier hora|de lunes/i],
    ["¿Cómo sé qué talla me queda?", /gu[ií]a de tallas|tabla de tallas|cent[ií]metros|medir (el )?pie/i],
    ["¿Hay descuento o promoción?", /descuento|promoci[oó]n|rebaja/i],
    ["¿Venden por mayor?", /por mayor|mayorista/i],
  ];
  const plano = (t) => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

  // textos: todo lo escrito en las instrucciones. preguntas: las ya guardadas. consultas: [{detalle}] derivadas.
  function pendientes({textos = "", preguntas = [], consultas = [], descartadas = []} = {}) {
    const vistas = new Set([...preguntas, ...descartadas].map(plano));
    const salida = [];
    const sumar = (pregunta, origen) => {
      const clave = plano(pregunta);
      if (!clave || vistas.has(clave)) return;
      vistas.add(clave);
      salida.push({pregunta, origen});
    };
    for (const c of consultas) sumar(String(c.detalle || "").replace(/\s+/g, " ").trim().slice(0, 200), "cliente");
    // Un tema que un cliente ya preguntó no se repite como frecuente.
    const yaPreguntado = consultas.map((c) => String(c.detalle || "")).join("\n");
    for (const [pregunta, cubierta] of TIPICAS) if (!cubierta.test(textos) && !cubierta.test(yaPreguntado)) sumar(pregunta, "tipica");
    return salida;
  }
  raiz.LR_AGENTE_PREGUNTAS = {pendientes, TIPICAS};
})(typeof window === "undefined" ? globalThis : window);
