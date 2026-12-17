import { html, type AlertEmail } from "@/lib/owner-alerts";
import { formatAmount } from "@/lib/remedies";

// "Kemi chases you" (migration 0019): patterns that point at a problem on the
// merchant's side rather than with one buyer. Each signal is sent at most once
// per product per day (claimed in issue_alerts), during sending hours only.
//
// Thresholds are deliberately high: an owner who gets a false alarm twice
// stops reading them. Each needs a minimum count in the last 24 hours AND,
// where a baseline makes sense, well above the product's own normal rate.

export type IssueStall = {
  stalled_at: string;
  amount: number | null;
  currency: string | null;
  reason: string | null;
  // The provider's failure code or text, verbatim (Stripe/Bachs error_code,
  // Paystack gateway_response). Read for "declined"-style signals only.
  failure: string | null;
  // How the buyer tried to pay, when the provider says (Bachs payment_method
  // type, Paystack channel).
  method: string | null;
  // The issuing bank, when the provider says (Paystack authorization.bank).
  bank: string | null;
};

export type IssueFacts = {
  stalls: readonly IssueStall[]; // stalled in the last 15 days
  failedSendsLastDay: number;
};

export type Issue = { signal: "send_failures" | "declines" | "transfers" | "surge"; email: AlertEmail };

const DAY = 24 * 60 * 60_000;
const BASELINE_DAYS = 14;

const declined = (s: IssueStall) => s.reason === "CARD_FAILING" || /declin/i.test(s.failure ?? "");
const isTransfer = (s: IssueStall) => /transfer/i.test(s.method ?? "");

function split(stalls: readonly IssueStall[], now: Date) {
  const cut = now.getTime() - DAY;
  const from = now.getTime() - (BASELINE_DAYS + 1) * DAY;
  const recent = stalls.filter((s) => Date.parse(s.stalled_at) > cut);
  const before = stalls.filter((s) => {
    const t = Date.parse(s.stalled_at);
    return t <= cut && t > from;
  });
  return { recent, before };
}

// Recent count is a spike: at least `min`, and at least 3x the daily average
// of the 14 days before (or any count, if there was no history at all).
function spike(recent: number, before: number, min: number): boolean {
  if (recent < min) return false;
  const perDay = before / BASELINE_DAYS;
  return perDay === 0 || recent >= 3 * perDay;
}

function topShare(values: (string | null)[]): [string, number] | null {
  const counts = new Map<string, number>();
  for (const v of values) if (v) counts.set(v, (counts.get(v) ?? 0) + 1);
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  return top ?? null;
}

function email(p: { display_name: string }, title: string, rows: [string, string][], foot: string): AlertEmail {
  const subject = `${p.display_name}: ${title}`;
  return { subject, text: [subject, "", ...rows.map(([k, v]) => `${k}: ${v}`), "", foot].join("\n"), html: html(subject, rows, foot) };
}

export function detectIssues(p: { display_name: string }, facts: IssueFacts, now: Date): Issue[] {
  const out: Issue[] = [];
  const { recent, before } = split(facts.stalls, now);
  const money = (xs: IssueStall[]) => formatAmount(xs.reduce((n, s) => n + (s.amount ?? 0), 0), xs.find((s) => s.currency)?.currency ?? null) ?? "unknown amount";
  const foot = "Kemi sends this at most once a day per problem. It's a pattern across buyers, not one person.";

  if (facts.failedSendsLastDay >= 2) {
    out.push({
      signal: "send_failures",
      email: email(p, "Kemi's emails are failing", [
        ["What happened", `${facts.failedSendsLastDay} of Kemi's emails to buyers failed to send in the last 24 hours.`],
        ["Likely cause", "The email login for this product changed or expired (password, app password, or the sending address)."],
        ["What to check", "The SMTP settings for this product in Vercel, then send a test from that mailbox."],
      ], foot),
    });
  }

  const recentDeclines = recent.filter(declined);
  if (spike(recentDeclines.length, before.filter(declined).length, 3)) {
    const bank = topShare(recentDeclines.map((s) => s.bank));
    const rows: [string, string][] = [
      ["What happened", `${recentDeclines.length} card payments were declined in the last 24 hours (${money(recentDeclines)}).`],
      ["Normal for you", `${(before.filter(declined).length / BASELINE_DAYS).toFixed(1)} a day over the last 2 weeks.`],
    ];
    if (bank && bank[1] >= 2 && bank[1] / recentDeclines.length >= 0.6) {
      rows.push(["Pattern", `${bank[1]} of ${recentDeclines.length} were cards from ${bank[0]}. That bank may be blocking online payments right now.`]);
    }
    rows.push(["What to check", "Your payment provider's status page, and whether bank transfer is offered as an alternative at checkout."]);
    out.push({ signal: "declines", email: email(p, "unusual number of card declines", rows, foot) });
  }

  const recentTransfers = recent.filter(isTransfer);
  if (spike(recentTransfers.length, before.filter(isTransfer).length, 3)) {
    out.push({
      signal: "transfers",
      email: email(p, "bank transfers aren't arriving", [
        ["What happened", `${recentTransfers.length} buyers chose bank transfer in the last 24 hours and the money never arrived (${money(recentTransfers)}).`],
        ["Normal for you", `${(before.filter(isTransfer).length / BASELINE_DAYS).toFixed(1)} a day over the last 2 weeks.`],
        ["What to check", "Make a small test transfer yourself. If it doesn't confirm, contact your payment provider; if it does, the transfer instructions may be confusing buyers."],
      ], foot),
    });
  }

  // A surge already explained by declines or transfers isn't a second problem.
  if (!out.some((i) => i.signal === "declines" || i.signal === "transfers") && spike(recent.length, before.length, 6)) {
    out.push({
      signal: "surge",
      email: email(p, "many more unfinished payments than usual", [
        ["What happened", `${recent.length} payments didn't finish in the last 24 hours (${money(recent)}).`],
        ["Normal for you", `${(before.length / BASELINE_DAYS).toFixed(1)} a day over the last 2 weeks.`],
        ["What to check", "Try a payment yourself on the live site. A broken checkout page, a price change or an ad sending the wrong people all look like this."],
      ], foot),
    });
  }
  return out;
}
