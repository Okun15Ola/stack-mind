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
};

export interface Mailer {
  send(email: OutgoingEmail): Promise<{ messageId: string | null }>;
}

export class MailerNotConfiguredError extends Error {}

export function smtpMailer(env: Record<string, string | undefined> = process.env): Mailer {
  const host = env.OPADA_SMTP_HOST;
  const user = env.OPADA_SMTP_USER;
  const pass = env.OPADA_SMTP_PASS;
  const from = env.OPADA_MAIL_FROM;
  if (!host || !user || !pass || !from) {
    throw new MailerNotConfiguredError("OPADA_SMTP_HOST, OPADA_SMTP_USER, OPADA_SMTP_PASS and OPADA_MAIL_FROM must be set to send");
  }
  const port = Number(env.OPADA_SMTP_PORT || 465);
  const transport = nodemailer.createTransport({ host, port, secure: port === 465, auth: { user, pass } });

  return {
    async send(email) {
      try {
        const info = await transport.sendMail({
          from: { name: email.fromName, address: email.fromAddress || from },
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
