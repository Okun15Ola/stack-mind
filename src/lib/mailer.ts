import nodemailer from "nodemailer";

// The only way Opada sends email. act.ts is the only caller (tests/guards.ts
// fails if nodemailer is imported anywhere else).
//
// Errors carry the failure class only, never an address or message content.

export type OutgoingEmail = {
  to: string;
  fromName: string;
  // The merchant's own From address, when it has one; else OPADA_MAIL_FROM.
  fromAddress?: string | null;
  replyTo: string;
  subject: string;
  text: string;
  html: string;
  // Buyer messages always carry one; owner alerts don't.
  unsubscribeUrl?: string;
  // Whose buyer this is. A merchant with its own SMTP login (below) sends
  // through it, so its mail leaves from its own domain's mail server. Unset
  // (owner alerts): the default login.
  merchantId?: string;
  // "platform": send through Paywaken's own login (OPADA_SMTP_PLATFORM_* and
  // OPADA_MAIL_FROM_PLATFORM), always from its address: a platform server
  // can't send as a merchant's domain, so fromAddress is ignored. Not set up:
  // refused, never a silent fallback.
  via?: "merchant" | "platform";
};

export interface Mailer {
  send(email: OutgoingEmail): Promise<{ messageId: string | null }>;
}

export class MailerNotConfiguredError extends Error {}

type SmtpLogin = { host: string; port: number; user: string; pass: string; from: string };

// The env prefix for a merchant's own SMTP login: OPADA_SMTP_<MERCHANT>_HOST,
// _PORT, _USER, _PASS (and optionally OPADA_MAIL_FROM_<MERCHANT>). For
// finalyear.ng, whose mail is on Purelymail: OPADA_SMTP_FINALYEAR_HOST=smtp.purelymail.com.
export function merchantSmtpPrefix(merchantId: string): string {
  return `OPADA_SMTP_${merchantId.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`;
}

function merchantLogin(merchantId: string, env: Record<string, string | undefined>): SmtpLogin | null {
  const prefix = merchantSmtpPrefix(merchantId);
  const host = env[`${prefix}_HOST`];
  const user = env[`${prefix}_USER`];
  const pass = env[`${prefix}_PASS`];
  if (!host && !user && !pass) return null;
  if (!host || !user || !pass) {
    // Half a login would silently fall back to the default server, which
    // can't send as this merchant's domain. Refuse instead.
    throw new MailerNotConfiguredError(`${prefix}_HOST, _USER and _PASS must all be set, or none`);
  }
  const from = env[`OPADA_MAIL_FROM_${merchantId.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`] || user;
  return { host, port: Number(env[`${prefix}_PORT`] || 465), user, pass, from };
}

export const PLATFORM_LOGIN = "platform";

function platformLogin(env: Record<string, string | undefined>): SmtpLogin {
  const login = merchantLogin(PLATFORM_LOGIN, env);
  if (!login || !env.OPADA_MAIL_FROM_PLATFORM) {
    throw new MailerNotConfiguredError("platform sending needs OPADA_SMTP_PLATFORM_HOST, _USER, _PASS and OPADA_MAIL_FROM_PLATFORM");
  }
  return login;
}

export function smtpMailer(env: Record<string, string | undefined> = process.env): Mailer {
  const host = env.OPADA_SMTP_HOST;
  const user = env.OPADA_SMTP_USER;
  const pass = env.OPADA_SMTP_PASS;
  const from = env.OPADA_MAIL_FROM;
  if (!host || !user || !pass || !from) {
    throw new MailerNotConfiguredError("OPADA_SMTP_HOST, OPADA_SMTP_USER, OPADA_SMTP_PASS and OPADA_MAIL_FROM must be set to send");
  }
  const fallback: SmtpLogin = { host, port: Number(env.OPADA_SMTP_PORT || 465), user, pass, from };
  const transports = new Map<string, ReturnType<typeof nodemailer.createTransport>>();
  const transportFor = (login: SmtpLogin) => {
    const key = `${login.host}:${login.port}:${login.user}`;
    let t = transports.get(key);
    if (!t) {
      t = nodemailer.createTransport({ host: login.host, port: login.port, secure: login.port === 465, auth: { user: login.user, pass: login.pass } });
      transports.set(key, t);
    }
    return t;
  };

  return {
    async send(email) {
      const platform = email.via === "platform";
      const login = platform ? platformLogin(env) : ((email.merchantId ? merchantLogin(email.merchantId, env) : null) ?? fallback);
      try {
        const info = await transportFor(login).sendMail({
          from: { name: email.fromName, address: platform ? login.from : email.fromAddress || login.from },
          to: email.to,
          replyTo: email.replyTo,
          subject: email.subject,
          text: email.text,
          html: email.html,
          headers: email.unsubscribeUrl
            ? { "List-Unsubscribe": `<${email.unsubscribeUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" }
            : {},
        });
        return { messageId: typeof info.messageId === "string" ? info.messageId : null };
      } catch (err) {
        const code = (err as { code?: unknown })?.code;
        throw new Error(`smtp send failed${typeof code === "string" ? ` (${code})` : ""}`);
      }
    },
  };
}
