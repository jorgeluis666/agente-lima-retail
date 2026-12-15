// Lo que comparten el canje de cupones y su gestión desde el Super Admin: cómo se escribe un código
// y cómo se inventa uno. Sin dependencias, para que lo usen Deno (las funciones) y Node (las pruebas).

/** Intentos de canje por usuario y hora antes de frenarlo. Con códigos cortos, evita probar al azar. */
export const MAX_INTENTOS_POR_HORA = 10;

/** Igual que el `check` de la base: mayúsculas, dígitos, guion y guion bajo; de 3 a 40 caracteres. */
export const CODIGO_VALIDO = /^[A-Z0-9][A-Z0-9_-]{2,39}$/;

// Sin 0/O ni 1/I/L: un código que se dicta por teléfono no puede confundirse.
const ALFABETO = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/** `  piloto-clinica ` → `PILOTO-CLINICA`. Es la única forma en que se guarda y se busca un código. */
export function normalizarCodigo(codigo) {
  return String(codigo ?? "").trim().toUpperCase();
}

/** `LR-` y cuatro caracteres al azar (≈ 900 mil combinaciones). `azar` se inyecta para las pruebas. */
export function generarCodigo(azar = (n) => crypto.getRandomValues(new Uint32Array(n))) {
  const r = azar(4);
  let s = "";
  for (let i = 0; i < 4; i++) s += ALFABETO[r[i] % ALFABETO.length];
  return `LR-${s}`;
}
