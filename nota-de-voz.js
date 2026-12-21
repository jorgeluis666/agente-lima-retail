// Convierte lo que graba el navegador (WebM con Opus, lo que sale de Chrome y Edge) en un archivo
// Ogg con Opus, que es lo que WhatsApp acepta como nota de voz. No recodifica nada: los paquetes de
// Opus se copian tal cual de un contenedor al otro, así que no pierde calidad y es instantáneo.
//
// Se escribió sin librerías porque el panel no tiene paso de compilación. Es una sola función pura
// (bytes en, bytes fuera) para poder probarla en Node, sin navegador.
(function (raiz) {
  // CRC de Ogg: polinomio 0x04c11db7, sin reflejar, arranca en 0.
  const TABLA_CRC = (() => {
    const t = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let r = i << 24;
      for (let j = 0; j < 8; j++) r = (r & 0x80000000) ? ((r << 1) ^ 0x04c11db7) : (r << 1);
      t[i] = r >>> 0;
    }
    return t;
  })();
  function crcOgg(bytes) {
    let crc = 0;
    for (let i = 0; i < bytes.length; i++) crc = ((crc << 8) ^ TABLA_CRC[((crc >>> 24) ^ bytes[i]) & 0xff]) >>> 0;
    return crc >>> 0;
  }

  // Cuántas muestras a 48 kHz dura un paquete de Opus, según su primer byte (RFC 6716, sección 3.1).
  function muestrasDePaquete(p) {
    if (!p.length) return 0;
    const toc = p[0];
    const config = toc >> 3;
    let ms;
    if (config < 12) ms = [10, 20, 40, 60][config % 4];
    else if (config < 16) ms = [10, 20][config % 2];
    else ms = [2.5, 5, 10, 20][config % 4];
    const codigo = toc & 3;
    let tramas = 1;
    if (codigo === 1 || codigo === 2) tramas = 2;
    else if (codigo === 3) tramas = p.length > 1 ? (p[1] & 0x3f) : 0;
    return Math.round(tramas * ms * 48);
  }

  // Los elementos de WebM que se recorren por dentro (los demás se saltan o se leen).
  const CONTENEDORES = new Set([0x18538067, 0x1f43b675, 0xa0, 0x1654ae6b, 0xae]); // Segment, Cluster, BlockGroup, Tracks, TrackEntry
  const ID_SIMPLEBLOCK = 0xa3, ID_BLOCK = 0xa1, ID_CODECPRIVATE = 0x63a2;

  // Lee el identificador de un elemento EBML (conserva los bits de longitud, como en la especificación).
  function leerId(b, i) {
    const primero = b[i];
    if (!primero) throw new Error("WebM ilegible");
    let largo = 1;
    while (!(primero & (0x80 >> (largo - 1)))) largo++;
    if (largo > 4 || i + largo > b.length) throw new Error("WebM ilegible");
    let id = 0;
    for (let k = 0; k < largo; k++) id = id * 256 + b[i + k];
    return { id, largo };
  }
  // Lee el tamaño de un elemento. null = tamaño desconocido (Chrome lo usa en directo).
  function leerTamano(b, i) {
    const primero = b[i];
    if (!primero) throw new Error("WebM ilegible");
    let largo = 1;
    while (!(primero & (0x80 >> (largo - 1)))) largo++;
    if (i + largo > b.length) throw new Error("WebM ilegible");
    let valor = primero & ((0x80 >> (largo - 1)) - 1);
    let todosUnos = valor === ((0x80 >> (largo - 1)) - 1);
    for (let k = 1; k < largo; k++) { valor = valor * 256 + b[i + k]; if (b[i + k] !== 0xff) todosUnos = false; }
    return { tamano: todosUnos ? null : valor, largo };
  }

  function sacarPaquetesDeWebm(b) {
    const paquetes = [];
    let codecPrivate = null;
    let i = 0;
    while (i < b.length) {
      let cab;
      try { cab = leerId(b, i); } catch (e) { break; }
      const t = leerTamano(b, i + cab.largo);
      const inicio = i + cab.largo + t.largo;
      if (CONTENEDORES.has(cab.id)) { i = inicio; continue; }      // se entra: lo que hay dentro se lee a continuación
      if (t.tamano === null) break;                                   // un elemento que no es contenedor no puede ser infinito
      const fin = Math.min(b.length, inicio + t.tamano);
      if (cab.id === ID_CODECPRIVATE) codecPrivate = b.slice(inicio, fin);
      if (cab.id === ID_SIMPLEBLOCK || cab.id === ID_BLOCK) {
        const numero = leerTamano(b, inicio);                          // el número de pista es un vint
        const datos = inicio + numero.largo + 3;                        // 2 bytes de tiempo y 1 de banderas
        const banderas = b[inicio + numero.largo + 2];
        if (banderas & 0x06) throw new Error("WebM con lacing: no se puede convertir");
        if (datos < fin) paquetes.push(b.slice(datos, fin));
      }
      i = fin;
    }
    return { paquetes, codecPrivate };
  }

  function cabezaOpus(codecPrivate) {
    if (codecPrivate && codecPrivate.length >= 19 && String.fromCharCode(...codecPrivate.slice(0, 8)) === "OpusHead") {
      return codecPrivate.slice(0, 19);
    }
    const h = new Uint8Array(19);
    h.set([0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64]);
    h[8] = 1; h[9] = 1;                    // versión, un canal
    h[10] = 312 & 0xff; h[11] = 312 >> 8;  // pre-skip habitual de libopus
    h[12] = 0x80; h[13] = 0xbb;            // 48000 Hz
    return h;                              // ganancia 0 y mapeo 0 ya son ceros
  }
  function etiquetasOpus() {
    const vendedor = "Agente Lima Retail";
    const out = new Uint8Array(8 + 4 + vendedor.length + 4);
    out.set([0x4f, 0x70, 0x75, 0x73, 0x54, 0x61, 0x67, 0x73]);
    new DataView(out.buffer).setUint32(8, vendedor.length, true);
    for (let k = 0; k < vendedor.length; k++) out[12 + k] = vendedor.charCodeAt(k);
    return out;                            // el contador de comentarios queda en 0
  }

  // Una página de Ogg con los paquetes dados. `granule` es la posición al final del último que se cierra aquí.
  function pagina(paquetes, banderas, granule, serie, secuencia) {
    const segmentos = [];
    for (const p of paquetes) {
      let resto = p.length;
      while (resto >= 255) { segmentos.push(255); resto -= 255; }
      segmentos.push(resto);
    }
    let total = 0;
    for (const p of paquetes) total += p.length;
    const out = new Uint8Array(27 + segmentos.length + total);
    const v = new DataView(out.buffer);
    out.set([0x4f, 0x67, 0x67, 0x53]);                      // "OggS"
    out[4] = 0; out[5] = banderas;
    v.setUint32(6, granule % 4294967296, true);              // granule de 64 bits, en dos mitades
    v.setUint32(10, Math.floor(granule / 4294967296), true);
    v.setUint32(14, serie, true);
    v.setUint32(18, secuencia, true);
    out[26] = segmentos.length;
    out.set(segmentos, 27);
    let pos = 27 + segmentos.length;
    for (const p of paquetes) { out.set(p, pos); pos += p.length; }
    v.setUint32(22, crcOgg(out), true);                      // el CRC se calcula con su propio campo en cero
    return out;
  }

  function webmAOgg(entrada) {
    const b = entrada instanceof Uint8Array ? entrada : new Uint8Array(entrada);
    const { paquetes, codecPrivate } = sacarPaquetesDeWebm(b);
    if (!paquetes.length) throw new Error("La grabación no tiene audio");
    const serie = 0x4c52 ^ (paquetes.length * 2654435761 >>> 0);
    const paginas = [];
    let secuencia = 0;
    paginas.push(pagina([cabezaOpus(codecPrivate)], 0x02, 0, serie, secuencia++));   // BOS: la cabecera va sola
    paginas.push(pagina([etiquetasOpus()], 0, 0, serie, secuencia++));
    let lote = [], segmentos = 0, granule = 0;
    const cerrar = (ultima) => {
      paginas.push(pagina(lote, ultima ? 0x04 : 0, granule, serie, secuencia++));
      lote = []; segmentos = 0;
    };
    for (let k = 0; k < paquetes.length; k++) {
      const p = paquetes[k];
      const usa = Math.floor(p.length / 255) + 1;
      if (lote.length && (segmentos + usa > 255)) cerrar(false);
      lote.push(p); segmentos += usa; granule += muestrasDePaquete(p);
      if (lote.length >= 25 && k < paquetes.length - 1) cerrar(false);
    }
    cerrar(true);
    let largo = 0;
    for (const p of paginas) largo += p.length;
    const out = new Uint8Array(largo);
    let pos = 0;
    for (const p of paginas) { out.set(p, pos); pos += p.length; }
    return { bytes: out, muestras: granule, paquetes: paquetes.length };
  }

  const api = { webmAOgg, crcOgg, muestrasDePaquete };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else raiz.NotaDeVoz = api;
})(typeof self !== "undefined" ? self : this);