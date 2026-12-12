import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { RemedyType } from "@/lib/mandate";
import { formatAmount } from "@/lib/remedies";

// WhatsApp, through Meta's WhatsApp Cloud API. The only file that talks to
// graph.facebook.com (tests/guards.ts fails otherwise).
//
// Rules this file keeps:
// - Business-initiated WhatsApp messages must be pre-approved TEMPLATES, and
//   the buyer must have opted in. Opt-in arrives in the payment's metadata
//   (opada_whatsapp + opada_whatsapp_consent), set by the merchant's checkout
//   only when the buyer ticked the box. No consent, no WhatsApp.
// - Phone numbers never reach logs, errors or action payloads. Suppressions
//   and the contact cap use a sha256 of the E.164 number.
// - Errors carry Meta's error code only.

export const GRAPH_VERSION = "v21.0";
const GRAPH_HOST = "graph.facebook.com";

// Consent versions the merchant's checkout may send. A new wording gets a
// new version, added here deliberately.
export const ACCEPTED_CONSENT = /^wa-payment-help-v\d+$/;

// E.164, Nigerian mobiles for now (the only market whose checkout collects
// numbers today). Anything else is treated as no number.
const E164_NG = /^\+234[789][01]\d{8}$/;

export function consentedWhatsApp(number: unknown, consent: unknown): string | null {
  if (typeof number !== "string" || typeof consent !== "string") return null;
  if (!ACCEPTED_CONSENT.test(consent)) return null;
  return E164_NG.test(number) ? number : null;
}

export function phoneHash(e164: string): string {
  return createHash("sha256").update(e164.trim()).digest("hex");
}

// The channel switch. Only the exact value "true" is on.
export function whatsAppEnabled(env: Record<string, string | undefined>): boolean {
  return env.OPADA_WHATSAPP_ENABLED === "true";
}

// --- Templates -----------------------------------------------------------------
// One approved template per remedy, named on the merchant profile. Each has
// ONE body variable, {{1}} = the amount (e.g. "₦7,000"), and a static URL
// button to the merchant's retry page. The template text lives in WhatsApp
// Manager; docs/whatsapp-templates.md has the wording to submit.

export type WhatsAppProfile = {
  whatsapp_template_retry_link?: string | null;
  whatsapp_template_transfer_option?: string | null;
  whatsapp_language?: string | null;
};

export type WhatsAppMessage = { template: string; language: string; params: string[] };

export function whatsAppRemedy(
  remedy: RemedyType,
  profile: WhatsAppProfile,
  stall: { amount: number | null; currency: string | null },
): WhatsAppMessage | null {
  const template = remedy === "email_retry_link" ? profile.whatsapp_template_retry_link : profile.whatsapp_template_transfer_option;
  if (!template) return null;
  const amount = formatAmount(stall.amount, stall.currency);
  if (!amount) return null; // the template needs it; never send a blank variable
  return { template, language: profile.whatsapp_language || "en", params: [amount] };
}

// --- Sending -------------------------------------------------------------------

export interface WhatsAppSender {
  send(to: string, message: WhatsAppMessage): Promise<{ messageId: string | null }>;
}

export class WhatsAppNotConfiguredError extends Error {}

export function cloudApiSender(
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = fetch,
): WhatsAppSender {
  const phoneNumberId = env.OPADA_WA_PHONE_NUMBER_ID;
  const token = env.OPADA_WA_TOKEN;
  if (!phoneNumberId || !/^\d{5,25}$/.test(phoneNumberId) || !token) {
    throw new WhatsAppNotConfiguredError("OPADA_WA_PHONE_NUMBER_ID and OPADA_WA_TOKEN must be set to send on WhatsApp");
  }
  const url = `https://${GRAPH_HOST}/${GRAPH_VERSION}/${phoneNumberId}/messages`;

  return {
    async send(to, message) {
      const res = await fetchImpl(url, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to,
          type: "template",
          template: {
            name: message.template,
            language: { code: message.language },
            components: [{ type: "body", parameters: message.params.map((text) => ({ type: "text", text })) }],
          },
        }),
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      }).catch(() => {
        throw new Error("whatsapp send failed (network)");
      });
      const body = (await res.json().catch(() => ({}))) as { messages?: { id?: unknown }[]; error?: { code?: unknown } };
      if (!res.ok) {
        const code = typeof body.error?.code === "number" ? body.error.code : res.status;
        throw new Error(`whatsapp send failed (${code})`);
      }
      const id = body.messages?.[0]?.id;
      return { messageId: typeof id === "string" ? id : null };
    },
  };
}

// --- Inbound webhook: opt-outs -----------------------------------------------------

// Meta signs the raw body with the app secret: X-Hub-Signature-256: sha256=<hex>.
export function verifyMetaSignature(rawBody: Buffer, header: string | null, appSecret: string | undefined): boolean {
  if (!appSecret || !header?.startsWith("sha256=")) return false;
  const expected = Buffer.from(createHmac("sha256", appSecret).update(rawBody).digest("hex"));
  const given = Buffer.from(header.slice("sha256=".length));
  return expected.length === given.length && timingSafeEqual(expected, given);
}

const STOP_WORDS = /^\s*(stop|unsubscribe|opt[\s-]?out|cancel|end|quit)\s*[.!]*\s*$/i;

// The senders (E.164 with "+") who asked to stop, from a webhook payload.
// Text "STOP" (and the usual variants) or a quick-reply button whose payload
// or text is STOP. Everything else is ignored. Never throws.
export function stopRequests(payload: unknown): string[] {
  const out = new Set<string>();
  const entries = (payload as { entry?: unknown[] })?.entry;
  if (!Array.isArray(entries)) return [];
  for (const entry of entries) {
    const changes = (entry as { changes?: unknown[] })?.changes;
    if (!Array.isArray(changes)) continue;
    for (const change of changes) {
      const messages = (change as { value?: { messages?: unknown[] } })?.value?.messages;
      if (!Array.isArray(messages)) continue;
      for (const m of messages as Record<string, unknown>[]) {
        const from = typeof m.from === "string" && /^\d{8,15}$/.test(m.from) ? `+${m.from}` : null;
        if (!from) continue;
        const text = (m.text as { body?: unknown })?.body;
        const button = m.button as { payload?: unknown; text?: unknown } | undefined;
        const reply = (m.interactive as { button_reply?: { id?: unknown; title?: unknown } })?.button_reply;
        const said = [text, button?.payload, button?.text, reply?.id, reply?.title].filter((v): v is string => typeof v === "string");
        if (said.some((s) => STOP_WORDS.test(s))) out.add(from);
      }
    }
  }
  return [...out];
}
