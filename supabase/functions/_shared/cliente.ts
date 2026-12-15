// De quién es un mensaje.
//
// Es el dato del que depende todo lo demás. Si esto se equivoca, la conversación de un negocio se
// guarda encima de la de otro, y eso no es un error que se note: es una fuga.
//
// ── En qué se diferencia del mismo archivo en LR Suite ─────────────────────
// En la Suite este archivo tiene un tercer camino: si el aviso no trae número, o trae el de Lima
// Retail, se atiende como «cliente cero» con los secretos de entorno. Allí es correcto —hay un solo
// negocio y ese respaldo es lo que hizo que el día del multicliente no pasara nada—.
//
// Aquí ese camino no existe, y su ausencia es la decisión de seguridad más importante del port. En
// un producto, «no sé de quién es este mensaje» no se puede resolver atendiéndolo como si fuera de
// alguien: se calla y se anota. Un número que nadie dio de alta no se atiende, y punto. El día que
// alguien conecte un número sin registrarlo, el síntoma será «mi bot no contesta», que se diagnostica
// en un minuto, en vez de «las conversaciones de mi negocio salen en la cuenta de otro», que no se
// diagnostica nunca porque nadie lo mira.
//
// Nada de guardar el cliente en una variable del módulo. Un isolate de Deno atiende varias
// peticiones a la vez, así que un «cliente actual» global se mezclaría entre dos mensajes de dos
// negocios distintos. El cliente viaja como argumento, siempre, aunque cueste quince firmas.
import { anotar, db } from "./base.ts";

export type Cliente = {
  tenantId: string;
  // El número del negocio en Meta. Es la llave del enrutado: con una app de Meta y una WABA por
  // cliente, es lo único que distingue a quién le escribieron.
  phoneNumberId: string;
  // El token con el que se le escribe por WhatsApp. Es del cliente, vive en lr_agente_numeros y
  // solo lo lee la service_role.
  token: string;
};

// De qué cliente es el mensaje que acaba de llegar, según el número al que llegó.
//
// Devuelve null en los tres casos en que no se puede saber con certeza, y los tres se anotan:
//
//   1. El aviso no trae `phone_number_id`. No debería pasar nunca —Meta lo manda siempre— y si
//      pasa, no hay nada que resolver.
//   2. El número no está en `lr_agente_numeros`. Alguien conectó un número sin darlo de alta.
//   3. El número está, pero desactivado. Es la forma de cortarle el bot a un cliente sin borrarle
//      nada, y tiene que seguir funcionando aunque el plan esté pagado.
export async function clienteDelMensaje(phoneNumberId: string): Promise<Cliente | null> {
  if (!phoneNumberId) {
    await anotar("error", "webhook", "el aviso no dice a qué número llegó", {});
    return null;
  }

  const { data, error } = await db()
    .from("lr_agente_numeros")
    .select("tenant_id, token, activo")
    .eq("phone_number_id", phoneNumberId)
    .maybeSingle();

  if (error) {
    // Un fallo de la base no es lo mismo que un número desconocido, y conviene que se lean distinto
    // en la bitácora: esto se arregla mirando Supabase, aquello dando de alta un número.
    await anotar("error", "webhook", "no se pudo averiguar de quién es el número", {
      phone_number_id: phoneNumberId,
      error: error.message,
    });
    return null;
  }

  if (!data) {
    await anotar("error", "webhook", "mensaje a un número que no está dado de alta", {
      phone_number_id: phoneNumberId,
    });
    return null;
  }

  if (data.activo === false) {
    await anotar("info", "webhook", "mensaje a un número desactivado, no se atiende", {
      phone_number_id: phoneNumberId,
    });
    return null;
  }

  const token = String(data.token || "");
  if (!token) {
    // Sin token se puede leer el mensaje pero no contestarlo. Mejor pararlo aquí, con el motivo
    // claro, que gastar una llamada al modelo para que el envío falle al final.
    await anotar("error", "webhook", "el número no tiene token de WhatsApp", {
      phone_number_id: phoneNumberId,
    });
    return null;
  }

  return { tenantId: String(data.tenant_id), phoneNumberId, token };
}

// El mismo cliente, pero buscado por cuenta y no por el número al que llegó un mensaje. Lo necesita
// quien empieza la conversación en vez de contestarla —el seguimiento—, porque ahí no hay aviso de
// Meta del que sacar `phone_number_id`. Misma regla: sin número activo y con token, no se escribe.
export async function clienteDelTenant(tenantId: string): Promise<Cliente | null> {
  const { data, error } = await db()
    .from("lr_agente_numeros")
    .select("phone_number_id, token, activo")
    .eq("tenant_id", tenantId)
    .neq("activo", false)
    .limit(1)
    .maybeSingle();
  if (error || !data || !data.token || !data.phone_number_id) return null;
  return { tenantId, phoneNumberId: String(data.phone_number_id), token: String(data.token) };
}
