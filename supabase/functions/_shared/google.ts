// Google Calendar: free/busy para no ofrecer horas ocupadas, y el evento de la reunión.
//
// ── Autenticación: la cuenta es del cliente, no nuestra ─────────────────────
//
// Cada cliente autoriza su propia cuenta de Google desde el panel y lo que se guarda es SU refresh
// token, en `lr_agente_google`. Antes había un único `GOOGLE_REFRESH_TOKEN` en los secretos del
// proyecto: correcto con un negocio, y en un producto multicliente el mismo fallo que el
// `GOOGLE_CALENDAR_ID` que se quitó al portar el motor —un secreto de todos usado como si fuera de
// uno—. Además obligaba al cliente a compartir su calendario con nosotros a mano.
//
// Se mantiene OAuth y no una cuenta de servicio: es lo que permite invitar al prospecto por correo
// y crear el enlace de Meet. Una cuenta de servicio no puede invitar sin delegación de dominio.
import { secreto } from "./base.ts";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const CAL = "https://www.googleapis.com/calendar/v3";

// La credencial de un cliente. Viaja como argumento, nunca se lee de un secreto del proyecto.
export type Acceso = { refreshToken: string };

// El caché va POR refresh token, no en una variable suelta del módulo. Con una sola cuenta daba
// igual; con varias, un isolate caliente le serviría a un cliente el access token de otro, y ese
// token abre el calendario ajeno. Es el fallo que más caro sale y el que menos se ve.
const tokens = new Map<string, { valor: string; vence: number }>();

async function accessToken(acceso: Acceso): Promise<string> {
  if (!acceso?.refreshToken) throw new Error("Este cliente no tiene conectada una cuenta de Google");
  const guardado = tokens.get(acceso.refreshToken);
  if (guardado && Date.now() < guardado.vence - 60_000) return guardado.valor;

  const respuesta = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: secreto("GOOGLE_CLIENT_ID"),
      client_secret: secreto("GOOGLE_CLIENT_SECRET"),
      refresh_token: acceso.refreshToken,
      grant_type: "refresh_token",
    }),
  });

  const cuerpo = await respuesta.json().catch(() => ({}));
  if (!respuesta.ok || !cuerpo.access_token) {
    throw new Error(
      `Google no renovó el acceso: ${cuerpo.error_description || cuerpo.error || respuesta.status}`,
    );
  }
  const valor = String(cuerpo.access_token);
  tokens.set(acceso.refreshToken, {
    valor,
    vence: Date.now() + Number(cuerpo.expires_in ?? 3600) * 1000,
  });
  return valor;
}

async function llamar(acceso: Acceso, ruta: string, init: RequestInit = {}): Promise<any> {
  const respuesta = await fetch(`${CAL}${ruta}`, {
    ...init,
    headers: {
      authorization: `Bearer ${await accessToken(acceso)}`,
      "content-type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  const cuerpo = respuesta.status === 204 ? {} : await respuesta.json().catch(() => ({}));
  if (!respuesta.ok) {
    throw new Error(`Google Calendar: ${cuerpo?.error?.message || `HTTP ${respuesta.status}`}`);
  }
  return cuerpo;
}

// Con qué cuenta de Google entra la Agenda y qué permiso tiene sobre un calendario.
//
// Hace falta porque el refresh token es un secreto de Supabase: desde fuera no hay forma de saber
// de quién es, y sin saberlo no se puede compartir un calendario con la cuenta correcta. Solo lee.
export async function diagnostico(acceso: Acceso, calendarId: string): Promise<Record<string, unknown>> {
  const salida: Record<string, unknown> = {};
  try {
    const propio = await llamar(acceso, "/calendars/primary");
    salida.cuenta = propio.id ?? null;
  } catch (fallo) {
    salida.cuenta_error = String(fallo);
  }
  if (!calendarId) return salida;

  salida.calendario = calendarId;
  try {
    // La lista de calendarios es la que dice el permiso: «owner», «writer», «reader».
    const entrada = await llamar(acceso, `/users/me/calendarList/${encodeURIComponent(calendarId)}`);
    salida.permiso = entrada.accessRole ?? null;
  } catch (fallo) {
    salida.permiso_error = String(fallo);
    // Un calendario puede estar accesible sin estar suscrito: se pregunta también por él directo.
    try {
      const suelto = await llamar(acceso, `/calendars/${encodeURIComponent(calendarId)}`);
      salida.alcanzable = suelto.id ? true : null;
    } catch (otro) {
      salida.alcanzable_error = String(otro);
    }
  }
  return salida;
}

export type Ocupado = { inicio: number; fin: number };

// Se consulta un solo calendario: el que tiene configurado quien pregunta. Antes se consultaban
// también el `primary` de la cuenta y los de GOOGLE_CALENDARIOS_EXTRA, para que una reunión
// personal bloqueara el hueco, y eso tapaba horas sin que nadie pudiera verlo: el 8-12-2026 el
// asistente dijo que el jueves al mediodía no estaba libre: cierto, pero por una reunión de otro
// calendario. Quien mira la agenda de la agenda ve esa agenda y ninguna más. Si alguna vez vuelve
// a hacer falta cruzar calendarios, que sea con algo que se vea en el panel, no con una variable
// de entorno invisible.
export async function ocupado(
  acceso: Acceso,
  desde: Date,
  hasta: Date,
  calendarId: string,
): Promise<Ocupado[]> {
  if (!calendarId) return [];

  const cuerpo = await llamar(acceso, "/freeBusy", {
    method: "POST",
    body: JSON.stringify({
      timeMin: desde.toISOString(),
      timeMax: hasta.toISOString(),
      items: [{ id: calendarId }],
    }),
  });

  const franjas: Ocupado[] = [];
  for (const calendario of Object.values(cuerpo.calendars ?? {}) as any[]) {
    for (const franja of calendario?.busy ?? []) {
      const inicio = Date.parse(franja.start);
      const fin = Date.parse(franja.end);
      if (Number.isFinite(inicio) && Number.isFinite(fin)) franjas.push({ inicio, fin });
    }
  }
  return franjas;
}

export function pisa(inicioISO: string, finISO: string, franjas: Ocupado[]): boolean {
  const inicio = Date.parse(inicioISO);
  const fin = Date.parse(finISO);
  return franjas.some((franja) => inicio < franja.fin && fin > franja.inicio);
}

export type EventoNuevo = {
  calendarId: string;
  inicio: string;
  fin: string;
  titulo: string;
  descripcion: string;
  zonaHoraria: string;
  correo?: string | null;
  // Varios invitados: el asistente de WhatsApp invita a una persona (`correo`), pero una reunión
  // de trabajo del panel puede llevar a todo el equipo.
  correos?: string[];
  conMeet?: boolean;
};

export async function crearEvento(acceso: Acceso, evento: EventoNuevo): Promise<{ id: string; meet: string | null }> {
  const invitados = [
    ...new Set([...(evento.correos ?? []), ...(evento.correo ? [evento.correo] : [])]),
  ];
  const cuerpo = await llamar(acceso, `/calendars/${encodeURIComponent(evento.calendarId)}/events?conferenceDataVersion=1&sendUpdates=all`,
    {
      method: "POST",
      body: JSON.stringify({
        summary: evento.titulo,
        description: evento.descripcion,
        start: { dateTime: evento.inicio, timeZone: evento.zonaHoraria },
        end: { dateTime: evento.fin, timeZone: evento.zonaHoraria },
        ...(invitados.length ? { attendees: invitados.map((email) => ({ email })) } : {}),
        ...(evento.conMeet === false ? {} : {
          conferenceData: {
            createRequest: {
              requestId: crypto.randomUUID(),
              conferenceSolutionKey: { type: "hangoutsMeet" },
            },
          },
        }),
      }),
    },
  );

  return {
    id: String(cuerpo.id || ""),
    meet: cuerpo.hangoutLink || cuerpo.conferenceData?.entryPoints?.[0]?.uri || null,
  };
}

export async function moverEvento(
  acceso: Acceso,
  calendarId: string,
  eventId: string,
  inicio: string,
  fin: string,
  zonaHoraria: string,
) {
  await llamar(acceso, `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}?sendUpdates=all`,
    {
      method: "PATCH",
      body: JSON.stringify({
        start: { dateTime: inicio, timeZone: zonaHoraria },
        end: { dateTime: fin, timeZone: zonaHoraria },
      }),
    },
  );
}

export async function borrarEvento(acceso: Acceso, calendarId: string, eventId: string) {
  const respuesta = await fetch(
    `${CAL}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}?sendUpdates=all`,
    { method: "DELETE", headers: { authorization: `Bearer ${await accessToken(acceso)}` } },
  );
  // 410 = ya estaba borrado: para nosotros es el mismo resultado.
  if (!respuesta.ok && respuesta.status !== 404 && respuesta.status !== 410) {
    throw new Error(`Google Calendar no borró el evento: HTTP ${respuesta.status}`);
  }
}

// Lectura completa del rango antes de guardar: incluye todas las páginas y expande recurrencias.
export async function listarEventos(acceso: Acceso, calendarId: string, desde: string, hasta: string): Promise<any[]> {
  const eventos: any[] = [];
  let pageToken = '';
  do {
    const params = new URLSearchParams({timeMin:desde,timeMax:hasta,singleEvents:'true',orderBy:'startTime',maxResults:'2500'});
    if (pageToken) params.set('pageToken',pageToken);
    const result = await llamar(acceso, `/calendars/${encodeURIComponent(calendarId)}/events?${params}`);
    eventos.push(...(result.items || []));
    pageToken = result.nextPageToken || '';
  } while (pageToken);
  return eventos;
}

// Los calendarios de la cuenta conectada, para que el panel los ofrezca en una lista. Escribir a
// mano un `…@group.calendar.google.com` es pedirle a alguien que copie bien veinte caracteres que
// no significan nada, y una errata ahí se manifiesta como «el agente no me crea las citas».
export async function listarCalendarios(
  acceso: Acceso,
): Promise<{ id: string; nombre: string; puedeEscribir: boolean }[]> {
  const cuerpo = await llamar(acceso, "/users/me/calendarList?minAccessRole=writer&maxResults=250");
  return (cuerpo.items ?? []).map((c: any) => ({
    id: String(c.id ?? ""),
    nombre: String(c.summaryOverride || c.summary || c.id || ""),
    // `owner` y `writer` dejan crear eventos; `reader` y `freeBusyReader` no. Se marca para que el
    // panel no ofrezca uno donde el agente fallaría en silencio al agendar.
    puedeEscribir: c.accessRole === "owner" || c.accessRole === "writer",
  })).filter((c: { id: string }) => c.id);
}
