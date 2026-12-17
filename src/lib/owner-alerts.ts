import { formatAmount } from "@/lib/remedies";

// Owner alerts (migration 0016): one email to the merchant's owner the first
// time Kemi handles an unfinished payment, saying what she found and what she
// did, and one more if that payment is later paid. Per merchant profile, to
// merchant_profile.owner_alert_email; no address set, no alerts.
//
// The alert goes to the merchant about their own customer, so it carries the
// buyer's email (they can follow up by hand). It is never logged.

export type AlertNote = {
  reason?: string;                       // diagnosis outcome, if one was reached
  remedy?: string;                       // remedy type Kemi chose
  channel?: "email" | "whatsapp";
  fallback?: boolean;
};

// Outcomes that mean "Kemi looked at it and decided"; the others are
// transient (paid, verify or diagnosis failed) or not this merchant's.
const ALERTABLE = new Set([
  "sent", "dry_run_recorded", "send_failed", "contact_cap", "opted_out", "no_email",
  "insufficient_evidence", "no_rule", "band_never", "below_confidence_floor",
  "ask_once_needs_first_hand", "ask_once_needs_owner", "unknown_outcome", "aged_out",
]);

export function shouldAlert(outcome: string): boolean {
  return ALERTABLE.has(outcome);
}

export const REASON: Record<string, string> = {
  FORGOT: "probably forgot or got distracted",
  CARD_FAILING: "their card was declined",
  NO_FUNDS_NOW: "not enough money in the account right now",
  PROVIDER_DOWN: "a bank or Paystack problem, not the buyer",
  NO_TRUST: "not sure about paying yet",
  UNANSWERED_QUESTION: "had a question first",
  INSUFFICIENT_EVIDENCE: "couldn't tell why (they left the payment page without a failure reason)",
};

const REMEDY: Record<string, string> = {
  email_retry_link: "the \"your payment didn't finish, here's the link\" reminder",
  email_transfer_option: "the \"try bank transfer or USSD instead\" message",
};

function what(outcome: string, note: AlertNote): string {
  const via = note.channel === "whatsapp" ? "on WhatsApp" : "by email";
  const remedy = REMEDY[note.remedy ?? ""] ?? "a message";
  switch (outcome) {
    case "sent": return `Sent ${remedy} ${via}.`;
    case "dry_run_recorded": return `Would have sent ${remedy} ${via}, but this rule is still in dry-run, so nothing went out.`;
    case "send_failed": return `Tried to send ${remedy} ${via}, but sending failed. Worth a manual follow-up.`;
    case "contact_cap": return "Didn't message them: Kemi already contacted this buyer in the last 3 days.";
    case "opted_out": return "Didn't message them: this buyer opted out of Kemi's messages.";
    case "no_email": return "Couldn't message them: the payment has no email or WhatsApp to reach.";
    case "insufficient_evidence": return "Didn't message them: she couldn't tell why, and no fallback reminder is set for this product.";
    case "no_rule": return "Didn't message them: there's no rule for this reason yet.";
    case "below_confidence_floor": return "Didn't message them: she wasn't confident enough in the reason.";
    case "band_never": return "Didn't message them: your rules say never to act on this reason.";
    case "ask_once_needs_first_hand":
    case "ask_once_needs_owner": return "Didn't message them: this needs your approval first.";
    case "aged_out": return "Didn't message them: the payment passed 48 hours before Kemi could reach them (she only sends 8am to 8pm). Worth a personal follow-up if it matters.";
    default: return "Didn't message them.";
  }
}

export type AlertEmail = { subject: string; text: string; html: string };

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export function html(title: string, rows: [string, string][], foot: string): string {
  return [
    `<div style="max-width:520px;margin:0 auto;padding:22px;font:15px/1.5 Arial,sans-serif;color:#0F2A28">`,
    `<p style="margin:0 0 14px;font-size:17px;font-weight:bold">${esc(title)}</p>`,
    `<table style="border-collapse:collapse;width:100%">`,
    ...rows.map(([k, v]) => `<tr><td style="padding:6px 10px 6px 0;color:#4B6260;vertical-align:top;white-space:nowrap">${esc(k)}</td><td style="padding:6px 0">${esc(v)}</td></tr>`),
    `</table>`,
    `<p style="margin:18px 0 0;font-size:12px;color:#6b7c7a">${esc(foot)}</p>`,
    `</div>`,
  ].join("");
}

function lagosTime(iso: string, timezone: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: timezone, day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(iso));
}

export function stallAlert(
  p: { display_name: string; timezone: string },
  s: { provider_reference: string; amount: number | null; currency: string | null; customer_identifier: string | null; stalled_at: string },
  outcome: string,
  note: AlertNote,
): AlertEmail {
  const amount = formatAmount(s.amount, s.currency) ?? "unknown amount";
  const subject = `${p.display_name}: unfinished ${amount} payment`;
  const why = note.reason ? (REASON[note.reason] ?? note.reason) : "not diagnosed";
  const rows: [string, string][] = [
    ["Amount", amount],
    ["Buyer", s.customer_identifier ?? "unknown"],
    ["Started", lagosTime(s.stalled_at, p.timezone)],
    ["Why it stopped", why],
    ["What Kemi did", what(outcome, note)],
    ["Reference", s.provider_reference],
  ];
  const foot = "Kemi checks this payment again every 2 hours and will tell you if it gets paid.";
  return {
    subject,
    text: [subject, "", ...rows.map(([k, v]) => `${k}: ${v}`), "", foot].join("\n"),
    html: html(subject, rows, foot),
  };
}

export function recoveryAlert(
  p: { display_name: string },
  s: { provider_reference: string; amount: number | null; currency: string | null },
  contacted: boolean,
): AlertEmail {
  const amount = formatAmount(s.amount, s.currency) ?? "unknown amount";
  const subject = `${p.display_name}: ${amount} payment completed`;
  const line = contacted ? "The buyer paid after Kemi's message." : "The buyer paid on their own (Kemi hadn't messaged them).";
  const rows: [string, string][] = [["Amount", amount], ["Result", line], ["Reference", s.provider_reference]];
  const foot = "Counted in recovery_summary (or recovery_baseline if Kemi didn't message them).";
  return { subject, text: [subject, "", ...rows.map(([k, v]) => `${k}: ${v}`), "", foot].join("\n"), html: html(subject, rows, foot) };
}
