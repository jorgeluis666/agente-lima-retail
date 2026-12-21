// Caché corta en la memoria de la función, por negocio. Solo para lo que casi no cambia entre un mensaje y el siguiente
// (estándares, conocimiento, criterios, reglas, temas, audios de momentos y la modalidad): cada lectura son unos 0,5 s a
// la base de datos con el cliente esperando.
//
// Lo que cambia con cada mensaje (conversación, historial, estado, catálogo y stock) y los interruptores del panel (la
// configuración: bot apagado, números de prueba) NO pasan por aquí.
//
// Es la memoria de UNA instancia: otra instancia o un arranque en frío vuelven a leer de la base, y nunca sirve algo viejo
// más allá del tiempo de vida. Lo que sale es una copia: lo que el turno haga con el dato no contamina al siguiente.
export const VIDA_CACHE_MS = 45_000;
const MAXIMO = 400;
const almacen = new Map<string, { vence: number; valor: unknown }>();

export async function conCache<T>(tenantId: string, clave: string, leer: () => Promise<T>, vidaMs = VIDA_CACHE_MS): Promise<T> {
  const k = `${tenantId}:${clave}`;
  const ahora = Date.now();
  const guardado = almacen.get(k);
  if (guardado && guardado.vence > ahora) return structuredClone(guardado.valor) as T;
  const valor = await leer(); // si falla, no se guarda nada y el error sale como siempre
  if (almacen.size >= MAXIMO) almacen.clear();
  almacen.set(k, { vence: ahora + vidaMs, valor: structuredClone(valor) });
  return valor;
}

/** Vacía la caché (todo un negocio o todo). Para pruebas. */
export function vaciarCache(tenantId?: string) {
  if (!tenantId) return almacen.clear();
  for (const k of [...almacen.keys()]) if (k.startsWith(tenantId + ":")) almacen.delete(k);
}
