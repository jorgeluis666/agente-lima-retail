import nodemailer from "npm:nodemailer@10.6.6";
import { Webhook } from "npm:standardwebhooks@1.0.0";

type AuthEvent = {
  user: { email?: string; new_email?: string };
  email_data: {
    email_action_type: string;
    redirect_to?: string;
    token_hash?: string;
    token_hash_new?: string;
    token?: string;
    site_url?: string;
  };
};

const brand = "Agente Lima Retail";
const templates: Record<string, [string, string, string]> = {
  signup: [
    "Confirma tu cuenta",
    "Gracias por registrarte. Confirma tu correo para activar tu cuenta.",
    "Confirmar mi cuenta",
  ],
  recovery: [
    "Restablece tu contraseña",
    "Recibimos una solicitud para restablecer la contraseña de tu cuenta.",
    "Restablecer contraseña",
  ],
  magiclink: ["Inicia sesión", "Usa este enlace para acceder a tu cuenta.", "Iniciar sesión"],
  invite: ["Acepta tu invitación", "Te han invitado a Agente Lima Retail.", "Aceptar invitación"],
  email_change: [
    "Confirma el cambio de correo",
    "Recibimos una solicitud para cambiar el correo de tu cuenta.",
    "Confirmar cambio",
  ],
};

const htmlEntities: Record<string, string> = {
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
};

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => htmlEntities[character]);
}

function settings(name: string) {
  const value = Deno.env.get(name);
  if (!value) throw new Error("Missing configuration");
  return value;
}

function fail(status: number, message: string) {
  return Response.json({ error: { http_code: status, message } }, { status });
}

function buildMessage(subject: string, intro: string, actionHtml: string, actionText: string) {
  const footer = "Si no solicitaste este correo, puedes ignorarlo.";
  return {
    subject: `${subject} | ${brand}`,
    text: `${brand}\n\n${intro}\n\n${actionText}\n\n${footer}`,
    html: `<!doctype html><html lang="es"><meta charset="utf-8">
      <body style="margin:0;padding:24px;background:#f1f5f9;color:#172554;font-family:Arial,sans-serif">
      <div style="max-width:520px;margin:auto;padding:28px;background:#fff;border-radius:12px">
        <p style="font-weight:bold">${brand}</p>
        <h1 style="font-size:24px">${subject}</h1>
        <p>${intro}</p>
        <p>${actionHtml}</p>
        <p style="margin-top:28px;color:#475569;font-size:14px">${footer}</p>
      </div></body></html>`,
  };
}

export async function handleRequest(request: Request) {
  if (request.method !== "POST") return fail(405, "Method not allowed");

  let event: AuthEvent;
  try {
    const secret = Deno.env.get("SEND_EMAIL_HOOK_SECRET");
    if (!secret) return fail(503, "Email hook is not configured");
    const webhook = new Webhook(secret.replace(/^v1,whsec_/, ""));
    event = webhook.verify(await request.text(), Object.fromEntries(request.headers)) as AuthEvent;
  } catch {
    return fail(401, "Invalid webhook signature");
  }

  const { user, email_data: data } = event;
  if (!user || !data || typeof data.email_action_type !== "string") {
    return fail(400, "Invalid authentication email event");
  }
  const action = data.email_action_type;
  if (!Object.hasOwn(templates, action) && action !== "reauthentication") {
    return fail(400, "Unsupported authentication email event");
  }

  const recipients = action === "email_change"
    ? [
      { address: user.new_email, hash: data.token_hash },
      ...(data.token_hash_new ? [{ address: user.email, hash: data.token_hash_new }] : []),
    ]
    : [{ address: user.email, hash: data.token_hash }];

  if (recipients.some(({ address, hash }) =>
    !address || (action === "reauthentication" ? !data.token : !hash)
  )) {
    return fail(400, "Missing authentication email data");
  }

  try {
    const account = action === "signup" ? "SMTP_HOLA" : "SMTP_NOREPLY";
    const username = settings(`${account}_USER`);
    const password = settings(`${account}_PASS`);
    const transport = nodemailer.createTransport({
      host: "mail.limaretail.com",
      port: 465,
      secure: true,
      auth: { user: username, pass: password },
      connectionTimeout: 3500,
      greetingTimeout: 3500,
      socketTimeout: 4500,
      disableFileAccess: true,
      disableUrlAccess: true,
    });

    const messages = recipients.map(({ address, hash }) => {
      if (action === "reauthentication") {
        const token = data.token!;
        return {
          to: { name: "", address: address! },
          ...buildMessage(
            "Confirma tu identidad",
            "Usa este código para confirmar la operación en tu cuenta.",
            `<strong>${escapeHtml(token)}</strong>`,
            `Código: ${token}`,
          ),
        };
      }

      const [subject, intro, label] = templates[action];
      const url = new URL("/auth/v1/verify", settings("SUPABASE_URL"));
      url.searchParams.set("token", hash!);
      url.searchParams.set("type", action);
      const redirect = data.redirect_to || data.site_url;
      if (redirect) url.searchParams.set("redirect_to", redirect);
      const link = url.toString();
      return {
        to: { name: "", address: address! },
        ...buildMessage(
          subject,
          intro,
          `<a href="${escapeHtml(link)}" style="display:inline-block;padding:12px 20px;background:#1d4ed8;color:#fff;text-decoration:none;border-radius:8px">${label}</a>`,
          `${label}: ${link}`,
        ),
      };
    });

    const deliveries = await Promise.allSettled(messages.map((message) =>
      transport.sendMail({ from: { name: brand, address: username }, ...message })
    ));
    if (deliveries.some((delivery) => delivery.status === "rejected" || !delivery.value.accepted.length)) {
      console.error("SMTP did not accept all authentication emails", { action });
      return fail(502, "Authentication email delivery failed");
    }
    return Response.json({});
  } catch {
    console.error("Could not prepare authentication email", { action });
    return fail(500, "Authentication email delivery failed");
  }
}

Deno.serve(handleRequest);
