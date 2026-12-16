// «Mi negocio» por WhatsApp: el dueño le escribe al número administrativo de Lima Retail.
//
// Este número NO es de ningún cliente: es de Lima Retail, y por él solo habla quien haya vinculado su
// WhatsApp con un código pedido desde su sesión del panel. Por eso aquí no se llama a
// `clienteDelMensaje` ni se abre una atención de ventas: el que escribe no es un comprador.
//
// Quién es quien escribe sale de `lr_agente_admin_sesion`, que escribe la base al verificar el código;
// nunca de lo que diga el mensaje. Si el usuario deja de ser admin/agencia o lo quitan del negocio, la
// base revoca el vínculo (trigger) y aquí se vuelve a comprobar el rol en cada mensaje.
//
// Secretos (solo en los secretos de Supabase, nunca en el repositorio):
//   NEGOCIO_ADMIN_PHONE_ID   el phone_number_id del número administrativo en Meta
//   NEGOCIO_ADMIN_TOKEN      el token de WhatsApp de ese número
import { anotar, db, secreto } from "./base.ts";
import { descargarMediaBytes, enviarTexto, type Entrante } from "./whatsapp.ts";
import { hayTranscripcion, transcribir } from "./voz.ts";
import type { Cliente } from "./cliente.ts";
import { turnoNegocio, type Quien } from "./negocio.ts";
import { hashDelCodigo, leerCodigo, leerComandoSesion, TEXTOS } from "../_compartido/vinculo.js";
import { numerosHablados } from "../_compartido/montos.js";

// La clave con que se firman los códigos: la del servidor, que el navegador nunca ve.
export const claveDeCodigos = () => secreto("SUPABASE_SERVICE_ROLE_KEY");

// ¿Este aviso llegó al número administrativo? Sin los dos secretos, el camino no existe.
export function numeroAdmin(): Cliente | null {
  const id = Deno.env.get("NEGOCIO_ADMIN_PHONE_ID");
  const token = Deno.env.get("NEGOCIO_ADMIN_TOKEN");
  if (!id || !token) return null;
  return { tenantId: "", phoneNumberId: id, token };
}

export function esNumeroAdmin(phoneNumberId: string): boolean {
  const id = Deno.env.get("NEGOCIO_ADMIN_PHONE_ID");
  return !!id && phoneNumberId === id;
}

export async function atenderAdministrativo(entrante: Entrante): Promise<void> {
  const admin = numeroAdmin();
  if (!admin) {
    await anotar("error", "webhook", "llegó un mensaje al número administrativo pero faltan sus secretos", {});
    return;
  }
  const responder = (texto: string) => enviarTexto(admin, entrante.waId, texto).catch((e) =>
    anotar("error", "webhook", "no se pudo contestar por el número administrativo", { error: String(e) })
  );

  // 1. ¿Es un código de vinculación?
  const codigo = leerCodigo(entrante.texto);
  if (codigo) {
    const hash = await hashDelCodigo(codigo, claveDeCodigos());
    const { data } = await db().rpc("lr_agente_admin_otp_verificar", { p_hash: hash, p_wa_id: entrante.waId, p_bsuid: null });
    if (data?.ok) {
      const { data: t } = await db().from("lr_agente_tenants").select("nombre").eq("id", data.tenant_id).maybeSingle();
      await responder(TEXTOS.vinculado(t?.nombre ? `«${t.nombre}»` : ""));
    } else if (data?.motivo === "bloqueado") await responder(TEXTOS.bloqueado);
    else if (data?.motivo === "sin_permiso") await responder(TEXTOS.sinPermiso);
    else await responder(TEXTOS.codigoMalo);
    return;
  }

  // 2. ¿Quién es? Solo quien tiene un vínculo activo.
  const { data: ses } = await db().from("lr_agente_admin_sesion").select("canal_id").eq("llave", entrante.waId).maybeSingle();
  let canal: { id: string; tenant_id: string; user_id: string } | null = null;
  if (ses) {
    const { data: c } = await db().from("lr_agente_admin_canales").select("id, tenant_id, user_id")
      .eq("id", ses.canal_id).eq("estado", "activo").maybeSingle();
    canal = c ?? null;
  }
  if (!canal) {
    await responder(TEXTOS.sinVinculo);
    return;
  }

  // 3. Salir.
  if (leerComandoSesion(entrante.texto) === "cerrar") {
    await db().rpc("lr_agente_admin_revocar", { p_tenant: canal.tenant_id, p_usuario: canal.user_id, p_motivo: "cerrado por el dueño desde WhatsApp" });
    await responder(TEXTOS.cerrada);
    return;
  }

  // 4. El rol, de nuevo, en cada mensaje.
  const { data: miembro } = await db().from("lr_agente_miembros").select("rol")
    .eq("tenant_id", canal.tenant_id).eq("user_id", canal.user_id).maybeSingle();
  if (!miembro || !["admin", "agencia"].includes(String(miembro.rol))) {
    await db().rpc("lr_agente_admin_revocar", { p_tenant: canal.tenant_id, p_usuario: canal.user_id, p_motivo: "ya no es admin" });
    await responder(TEXTOS.sinPermiso);
    return;
  }

  // La nota de voz: se pasa a texto EN MEMORIA y el audio no se guarda en ninguna parte (ni bucket ni
  // hilo): solo queda el texto, marcado como «dicho por voz». Lo que se entendió se le enseña al dueño
  // antes de la respuesta, para que vea si el transcriptor se equivocó.
  let texto = entrante.texto;
  let voz = false;
  if (entrante.media?.clase === "audio") {
    if (!hayTranscripcion()) {
      await responder(TEXTOS.sinVoz);
      return;
    }
    const bajada = await descargarMediaBytes(admin, entrante.media.id);
    // `corto`: «confirmar cuarenta y dos» son dos palabras y es un mensaje completo.
    const dicho = bajada ? await transcribir(bajada.bytes, bajada.mime || entrante.media.mime, canal.tenant_id, entrante.waId, true) : null;
    if (!dicho) {
      await responder(TEXTOS.noEntendi);
      return;
    }
    texto = numerosHablados(dicho);
    voz = true;
  } else if (entrante.media || !texto) {
    await responder(TEXTOS.soloTexto);
    return;
  }

  const { data: cuenta } = await db().from("lr_agente_tenants").select("modo_negocio").eq("id", canal.tenant_id).maybeSingle();
  const q: Quien = {
    tenantId: canal.tenant_id, userId: canal.user_id, rol: miembro.rol as Quien["rol"], canal: "whatsapp",
    modo: cuenta?.modo_negocio === "ecommerce" ? "ecommerce" : "servicios",
  };
  try {
    // El id del mensaje de WhatsApp es la clave de la operación: si Meta reenvía el aviso, no se
    // contesta ni se cobra dos veces.
    const r = await turnoNegocio(q, texto, entrante.waMessageId, voz);
    if (r.repetido) return;
    await responder((voz ? `Entendí: «${texto.slice(0, 300)}»\n\n` : "") + (r.error ?? r.texto));
  } catch (e) {
    await anotar("error", "webhook", "falló «Mi negocio» por WhatsApp", { error: String(e) }, null, canal.tenant_id);
    await responder(TEXTOS.noPude);
  }
}
