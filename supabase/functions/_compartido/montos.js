// Cifras habladas → cifras escritas. Una nota de voz dice «treinta y nueve soles» y el asistente
// necesita 39. Código puro (ver tests/voz-negocio.test.mjs).
//
// Reglas, para no convertir de más:
//   · Una cifra de 10 o más se convierte siempre («treinta y nueve», «mil doscientos»).
//   · Del 0 al 9 solo se convierte pegada a «soles» o a una orden («confirmar siete»): «dos polos»
//     se queda como está, que el modelo ya lo entiende y «2 polos» no gana nada.
//   · «treinta y nueve con cincuenta» son 39.50 solo cuando habla de soles; si no, «con» es «con».

const UNIDADES = {
  cero: 0, uno: 1, una: 1, un: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9,
  diez: 10, once: 11, doce: 12, trece: 13, catorce: 14, quince: 15, dieciseis: 16, diecisiete: 17, dieciocho: 18,
  diecinueve: 19, veinte: 20, veintiuno: 21, veintiun: 21, veintiuna: 21, veintidos: 22, veintitres: 23,
  veinticuatro: 24, veinticinco: 25, veintiseis: 26, veintisiete: 27, veintiocho: 28, veintinueve: 29,
};
const DECENAS = { treinta: 30, cuarenta: 40, cincuenta: 50, sesenta: 60, setenta: 70, ochenta: 80, noventa: 90 };
const CENTENAS = {
  cien: 100, ciento: 100, doscientos: 200, doscientas: 200, trescientos: 300, trescientas: 300,
  cuatrocientos: 400, cuatrocientas: 400, quinientos: 500, quinientas: 500, seiscientos: 600, seiscientas: 600,
  setecientos: 700, setecientas: 700, ochocientos: 800, ochocientas: 800, novecientos: 900, novecientas: 900,
};
const ORDENES = new Set(["confirmar", "confirma", "confirmo", "cancelar", "cancela", "cancelo", "propuesta", "numero", "n"]);

const plano = (p) => p.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const esNumero = (p) => p in UNIDADES || p in DECENAS || p in CENTENAS || p === "mil" || p === "y";

// Lee una racha de palabras de número desde `i` y devuelve {valor, hasta} (hasta = índice siguiente).
function leerRacha(pal, i) {
  let total = 0, actual = 0, usado = 0, j = i, ultimoFueNumero = false;
  while (j < pal.length) {
    const p = plano(pal[j]);
    if (p === "y") {
      // «y» solo une una decena con una unidad: «treinta y nueve».
      const sig = plano(pal[j + 1] ?? "");
      const prev = plano(pal[j - 1] ?? "");
      if (ultimoFueNumero && prev in DECENAS && sig in UNIDADES && UNIDADES[sig] >= 1 && UNIDADES[sig] <= 9) { j++; ultimoFueNumero = false; continue; }
      break;
    }
    if (p in CENTENAS) { actual += CENTENAS[p]; }
    else if (p in DECENAS) { actual += DECENAS[p]; }
    else if (p in UNIDADES) { actual += UNIDADES[p]; }
    else if (p === "mil") { total += (actual || 1) * 1000; actual = 0; }
    else break;
    usado++; ultimoFueNumero = true; j++;
  }
  if (!usado) return null;
  return { valor: total + actual, hasta: j };
}

export function numerosHablados(texto) {
  const pal = String(texto ?? "").split(/\s+/).filter(Boolean);
  const sal = [];
  let i = 0;
  while (i < pal.length) {
    const p = plano(pal[i]).replace(/[.,;:!?¿¡]+$/g, "");
    if (!esNumero(p) || p === "y") { sal.push(pal[i]); i++; continue; }
    const palabras = pal.slice(i);
    const r = leerRacha(palabras.map((x) => x.replace(/[.,;:!?¿¡]+$/g, "")), 0);
    if (!r) { sal.push(pal[i]); i++; continue; }
    const fin = i + r.hasta;
    const anterior = plano(pal[i - 1] ?? "").replace(/[.,;:!?¿¡]+$/g, "");
    const siguiente = plano(pal[fin] ?? "").replace(/[.,;:!?¿¡]+$/g, "");
    const soles = siguiente === "soles" || siguiente === "sol";
    const grande = r.valor >= 10;
    const deOrden = ORDENES.has(anterior) || ORDENES.has(plano(pal[i - 2] ?? "")) && ORDENES.has("propuesta") && anterior === "la";
    // Un solo «uno … nueve» suelto se deja; también «un» («un polo»).
    if (!grande && !soles && !deOrden) { for (let k = i; k < fin; k++) sal.push(pal[k]); i = fin; continue; }
    let valor = String(r.valor);
    let hasta = fin;
    // «… con cincuenta»: los céntimos, solo si habla de soles.
    const conDe = plano(pal[hasta] ?? "");
    if (conDe === "con" || (soles && plano(pal[hasta + 1] ?? "") === "con")) {
      const ini = conDe === "con" ? hasta + 1 : hasta + 2;
      const c = leerRacha(pal.slice(ini).map((x) => x.replace(/[.,;:!?¿¡]+$/g, "")), 0);
      const tras = plano(pal[ini + (c ? c.hasta : 0)] ?? "").replace(/[.,;:!?¿¡]+$/g, "");
      if (c && c.valor >= 1 && c.valor <= 99 && (soles || tras === "soles" || tras === "sol" || tras === "centimos" || tras === "")) {
        valor = r.valor + "." + String(c.valor).padStart(2, "0") + (conDe === "con" ? "" : " " + pal[hasta].replace(/[.,;:!?¿¡]+$/g, ""));
        hasta = ini + c.hasta;
        if (tras === "centimos") hasta++;
      }
    }
    // La puntuación de la última palabra se conserva.
    const cola = (pal[hasta - 1].match(/[.,;:!?¿¡]+$/) || [""])[0];
    sal.push(valor + cola);
    i = hasta;
  }
  return sal.join(" ");
}
