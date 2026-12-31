import type { RemedyType } from "@/lib/mandate";

// The emails behind each remedy. Plain, short, from a person, in the
// merchant's name. No buyer name, no card details, nothing from the Paystack
// payload except the amount: the fewer buyer facts in a message, the less a
// wrong diagnosis can embarrass anyone.

export type MerchantProfile = {
  // Whose Mandate this is. Every query the act stage makes is filtered by it.
  merchant_id: string;
  display_name: string;
  sender_name: string;
  reply_to: string;
  reference_prefix: string;
  retry_url: string;
  quiet_end_hour: number;
  quiet_start_hour: number;
  timezone: string;
  // Optional per-merchant branding (migration 0012). Null keeps the defaults
  // PassMate has always had. A merchant whose buyers must only ever see the
  // merchant (Wings Chess) sets all three before any rule goes live.
  //   mail_from: the From address (a domain the SMTP provider is verified
  //     for); null uses OPADA_MAIL_FROM.
  //   unsubscribe_base_url: the https origin the unsubscribe link is on;
  //     null uses OPADA_PUBLIC_URL. The merchant's site must forward
  //     /api/v1/unsubscribe to Opada.
  //   retry_note: replaces the retry email's second paragraph, which by
  //     default names card, transfer and USSD (Paystack's methods).
  mail_from?: string | null;
  // Migration 0025: whose mail server sends this merchant's buyer emails.
  //   own (default): the merchant's own From and, if set, its own SMTP login.
  //   platform: Paywaken's sending domain, as "<sender_name> via Paywaken",
  //     Reply-To the merchant. No DNS or mail setup for the merchant.
  send_via?: "own" | "platform" | null;
  unsubscribe_base_url?: string | null;
  retry_note?: string | null;
  // WhatsApp (migration 0014): approved template names per remedy, and their
  // language code. Null template: that remedy never goes on WhatsApp.
  whatsapp_template_retry_link?: string | null;
  whatsapp_template_transfer_option?: string | null;
  whatsapp_language?: string | null;
  // Migration 0015: what Kemi may send when a diagnosis can't name a reason.
  fallback_remedy?: string | null;
  fallback_live_approved_at?: string | null;
  // Migration 0016: where Kemi tells the owner about this product's stalls.
  owner_alert_email?: string | null;
  // Migration 0021: the sign-up nudge. Null activation_url: none for this merchant.
  activation_url?: string | null;
  activation_task?: string | null;
  activation_exam_label?: string | null;
  activation_live_approved_at?: string | null;
  // Migration 0022: "out of credits". Null credits_url: none for this merchant.
  credits_url?: string | null;
  credits_offer?: string | null;
  credits_live_approved_at?: string | null;
  // Migration 0029: the out-of-credits email in the merchant's own words. Null: finalyear.ng's.
  credits_subject?: string | null;
  credits_message?: string | null;
  credits_button?: string | null;
  // Migration 0030: wording per offer, keyed by the offer a merchant reports
  // with a candidate: { "<offer>": { url, subject, message, button } }.
  credits_offers?: unknown;
};

export type RemedyEmail = {
  subject: string;
  text: string;
  html: string;
  link: string;
};

export function formatAmount(amountMinor: number | null, currency: string | null): string | null {
  if (typeof amountMinor !== "number" || !Number.isFinite(amountMinor) || amountMinor <= 0 || !currency) return null;
  const major = amountMinor / 100;
  const symbol = currency === "NGN" ? "₦" : `${currency} `;
  return `${symbol}${major.toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function body(
  remedy: RemedyType,
  merchant: string,
  amount: string | null,
  retryNote: string | null,
): { subject: string; lines: string[]; button: string } {
  const what = amount ? `your ${amount} payment to ${merchant}` : `your payment to ${merchant}`;
  switch (remedy) {
    case "email_transfer_option":
      return {
        subject: `Another way to pay ${merchant}`,
        lines: [
          `It looks like the card didn't go through for ${what}. That happens a lot with Nigerian cards and isn't anything you did.`,
          `You don't need to try the same card again. On the payment page you can choose Bank Transfer or USSD instead, and it goes through in a minute.`,
        ],
        button: "Pay by transfer or USSD",
      };
    case "email_retry_link":
      return {
        subject: `Your ${merchant} payment`,
        lines: [
          `You started ${what} but it didn't finish.`,
          retryNote ?? `No rush. The link below takes you straight back whenever you're ready, and you can pay by card, transfer or USSD.`,
        ],
        button: "Finish my payment",
      };
  }
}

export function renderRemedy(
  remedy: RemedyType,
  profile: Pick<MerchantProfile, "display_name" | "sender_name" | "retry_url" | "retry_note">,
  stall: { amount: number | null; currency: string | null },
  unsubscribeUrl: string,
  // One-tap "why didn't you finish?" links; omitted, the email has none.
  why: readonly { label: string; url: string }[] = [],
): RemedyEmail {
  const amount = formatAmount(stall.amount, stall.currency);
  const note = profile.retry_note?.trim() || null;
  const { subject, lines, button } = body(remedy, profile.display_name, amount, note);
  const link = profile.retry_url;
  const sign = profile.sender_name;
  const stop = "Don't want these emails? Unsubscribe";

  const ask = "Not buying right now? One tap tells us why:";
  const whyText = why.length > 0 ? ["", ask, ...why.map((w) => `${w.label}: ${w.url}`)] : [];
  const text = ["Hi,", "", ...lines.flatMap((l) => [l, ""]), `${button}: ${link}`, "", sign, ...whyText, "", `${stop}: ${unsubscribeUrl}`].join("\n");

  const p = (s: string) => `<p style="margin:0 0 14px;font:15px/1.55 Arial,sans-serif;color:#0F2A28">${escapeHtml(s)}</p>`;
  const html = [
    `<div style="max-width:520px;margin:0 auto;padding:24px">`,
    p("Hi,"),
    ...lines.map(p),
    `<p style="margin:22px 0"><a href="${escapeHtml(link)}" style="background:#0F766E;color:#fff;text-decoration:none;padding:12px 20px;border-radius:8px;font:600 15px Arial,sans-serif;display:inline-block">${escapeHtml(button)}</a></p>`,
    p(sign),
    ...(why.length > 0
      ? [
          `<p style="margin:24px 0 8px;font:13px Arial,sans-serif;color:#4B6260">${escapeHtml(ask)}</p>`,
          `<p style="margin:0">${why
            .map((w) => `<a href="${escapeHtml(w.url)}" style="display:inline-block;margin:0 6px 6px 0;padding:7px 12px;border:1px solid #c9d6d4;border-radius:16px;color:#0F2A28;text-decoration:none;font:13px Arial,sans-serif">${escapeHtml(w.label)}</a>`)
            .join("")}</p>`,
        ]
      : []),
    `<p style="margin:28px 0 0;font:12px Arial,sans-serif;color:#6b7c7a"><a href="${escapeHtml(unsubscribeUrl)}" style="color:#6b7c7a">${escapeHtml(stop)}</a></p>`,
    `</div>`,
  ].join("");

  return { subject, text, html, link };
}
