// La doble llave del gasto: lo que se pregunta antes de gastar un token en alguien.
//
// Este archivo no existe en LR Suite, y es el que convierte el motor en un producto. Allí el
// asistente contesta siempre que esté encendido, porque quien paga la cuenta de Anthropic es la
// misma empresa que lo usa. Aquí cada conversación la paga un plan, y un plan tiene topes.
//
// La decisión está toda en la base, en `lr_agente_abrir_atencion()`, y eso es a propósito: el tope
// tiene que ser exacto, y para que lo sea hay que leer el contador y apuntar el lead sin que quepa
// otro mensaje en medio. Eso en TypeScript son dos viajes y una carrera; en una función con un
// `for update` es una sola vuelta y no hay carrera. Aquí solo queda la traducción.
import { anotar, db } from "./base.ts";
import type { Cliente } from "./cliente.ts";

export type Permiso = {
  ok: boolean;
  // Por qué no, cuando no. Importa que sea el motivo y no un booleano: «se acabaron los tokens» y
  // «no ha pagado» se le cuentan distinto al cliente y se arreglan de forma distinta.
  motivo?: "sin_cuenta" | "plan_inactivo" | "plan_vencido" | "sin_tokens" | "sin_leads" | "error";
  // Si este número contó como lead nuevo en este periodo. Solo informativo: quien lo apunta es la
  // base, en la misma vuelta.
  lead_nuevo?: boolean;
  // La reserva de Tokens LR que apartó esta atención. Hay que soltarla al terminar: ver
  // `liberarReserva`. Si no se suelta, caduca sola a los 2 minutos.
  reserva_id?: string;
};

// Qué se le dice a la bitácora. No se le dice nada al que escribe: ver más abajo.
export function motivoDelFreno(permiso: Permiso): string {
  switch (permiso.motivo) {
    case "sin_cuenta":    return "la cuenta no existe";
    case "plan_inactivo": return "el plan no está activo";
    case "plan_vencido":  return "el plan venció";
    case "sin_tokens":    return "se acabaron los tokens del periodo";
    case "sin_leads":     return "se acabó el cupo de leads nuevos del periodo";
    default:              return "no se pudo comprobar el plan";
  }
}

// Autoriza y, si autoriza, reserva el lead.
//
// Que falle hacia el NO es la decisión que más conviene entender. En casi todo este motor, cuando
// algo de la base falla se sigue adelante: la bitácora, el registro de uso y los recursos están
// escritos así, porque un bot que deja de contestar porque no pudo anotar algo es peor que un
// registro con un agujero.
//
// Aquí es al revés, y por eso está escrito aparte en lugar de copiar ese patrón. Si no se puede
// comprobar el plan, seguir adelante es regalar el servicio, y además regalarlo justo cuando la
// base está teniendo problemas, que es cuando menos se mira. Lo que se pierde al frenar es una
// respuesta automática; lo que se pierde al seguir no se recupera. El mensaje del cliente no se
// pierde en ningún caso: se guarda y se marca para que lo atienda una persona.
export async function abrirAtencion(cliente: Cliente, waId: string): Promise<Permiso> {
  try {
    const { data, error } = await db().rpc("lr_agente_abrir_atencion", {
      p_tenant: cliente.tenantId,
      p_wa_id: waId,
    });

    if (error) {
      await anotar("error", "webhook", "no se pudo comprobar el plan: no se atiende", {
        error: error.message,
      }, waId, cliente.tenantId);
      return { ok: false, motivo: "error" };
    }

    return (data ?? { ok: false, motivo: "error" }) as Permiso;
  } catch (fallo) {
    await anotar("error", "webhook", "no se pudo comprobar el plan: no se atiende", {
      error: String(fallo),
    }, waId, cliente.tenantId);
    return { ok: false, motivo: "error" };
  }
}

// Suelta lo que `abrirAtencion` apartó. Se llama al terminar el mensaje, haya ido bien o mal. Que
// falle no es grave —la reserva caduca sola a los 2 minutos—, así que no se propaga.
export async function liberarReserva(reservaId: string | null | undefined) {
  if (!reservaId) return;
  try {
    await db().rpc("lr_agente_liberar_reserva", { p_reserva: reservaId });
  } catch (fallo) {
    console.error("No se pudo liberar la reserva:", fallo);
  }
}
