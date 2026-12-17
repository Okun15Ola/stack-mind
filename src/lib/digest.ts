import { REASON, html, type AlertEmail } from "@/lib/owner-alerts";
import { formatAmount } from "@/lib/remedies";
import { WHY_LABELS, type WhyAnswer } from "@/lib/contact";

// The weekly digest (migration 0018): one email per product to its owner,
// Monday from 8am in the product's timezone, about the unfinished payments
// of the 7 days before. Counts and money only: no buyer appears in it.
//
// The cohort is the stalls that STALLED in the week, so every number is
// about the same payments. A payment that stalled last week and was paid
// this week shows in last week's digest only if it was already paid then;
// recovery_summary has the full monthly picture.

export type DigestStall = {
  amount: number | null;
  currency: string | null;
  status: string;
  resolved_at: string | null;
  reason: string | null;
  // The first action Kemi took, if any.
  action: { mode: "dry_run" | "live"; status: string; executed_at: string | null } | null;
  // The buyer's one-tap answer, if they gave one (migration 0020).
  answer?: string | null;
};

export type DigestFacts = {
  unfinished: number;
  unfinishedAmount: number;
  paidAfterKemi: number;
  paidAfterKemiAmount: number;
  paidOnTheirOwn: number;
  messaged: number;
  wouldHaveMessaged: number;
  sendFailed: number;
  notReached: number;
  stillOpen: number;
  stillOpenAmount: number;
  reasons: [string, number][];
  answers: [string, number][];
  currency: string | null;
};

const RECOVERY_WINDOW_MS = 72 * 60 * 60_000;

export function summarise(stalls: readonly DigestStall[]): DigestFacts {
  const f: DigestFacts = {
    unfinished: 0, unfinishedAmount: 0, paidAfterKemi: 0, paidAfterKemiAmount: 0, paidOnTheirOwn: 0,
    messaged: 0, wouldHaveMessaged: 0, sendFailed: 0, notReached: 0, stillOpen: 0, stillOpenAmount: 0,
    reasons: [], answers: [], currency: null,
  };
  const reasons = new Map<string, number>();
  const answers = new Map<string, number>();
  for (const s of stalls) {
    const amount = typeof s.amount === "number" && s.amount > 0 ? s.amount : 0;
    f.unfinished++;
    f.unfinishedAmount += amount;
    f.currency ??= s.currency;
    if (s.reason) reasons.set(s.reason, (reasons.get(s.reason) ?? 0) + 1);
    if (s.answer) answers.set(s.answer, (answers.get(s.answer) ?? 0) + 1);

    const a = s.action;
    const contactedAt = a?.executed_at && (a.status === "succeeded" || (a.mode === "dry_run" && a.status === "skipped")) ? Date.parse(a.executed_at) : null;
    if (a?.mode === "live" && a.status === "succeeded") f.messaged++;
    else if (a?.mode === "dry_run" && a.status === "skipped") f.wouldHaveMessaged++;
    else if (a?.status === "failed") f.sendFailed++;
    else if (!a && s.status !== "resolved") f.notReached++;

    if (s.status === "resolved") {
      const paidAt = s.resolved_at ? Date.parse(s.resolved_at) : NaN;
      const afterLiveMessage =
        a?.mode === "live" && contactedAt !== null && Number.isFinite(paidAt) && paidAt >= contactedAt && paidAt <= contactedAt + RECOVERY_WINDOW_MS;
      if (afterLiveMessage) {
        f.paidAfterKemi++;
        f.paidAfterKemiAmount += amount;
      } else {
        f.paidOnTheirOwn++;
      }
    } else {
      f.stillOpen++;
      f.stillOpenAmount += amount;
    }
  }
  f.reasons = [...reasons.entries()].sort((x, y) => y[1] - x[1]).slice(0, 3);
  f.answers = [...answers.entries()].sort((x, y) => y[1] - x[1]);
  return f;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function digestEmail(p: { display_name: string }, f: DigestFacts, weekLabel: string): AlertEmail {
  const money = (minor: number) => formatAmount(minor, f.currency) ?? "₦0";
  const subject =
    f.unfinished === 0
      ? `${p.display_name}: no unfinished payments this week`
      : f.paidAfterKemi > 0
        ? `${p.display_name}: Kemi recovered ${money(f.paidAfterKemiAmount)} this week`
        : `${p.display_name}: ${plural(f.unfinished, "unfinished payment")} this week`;

  const rows: [string, string][] = [["Week", weekLabel]];
  if (f.unfinished === 0) {
    rows.push(["Unfinished payments", "None. Everyone who started paying finished."]);
  } else {
    rows.push(["Unfinished payments", `${f.unfinished} (${money(f.unfinishedAmount)})`]);
    rows.push(["Paid after Kemi's message", `${f.paidAfterKemi} (${money(f.paidAfterKemiAmount)})`]);
    rows.push(["Paid on their own", String(f.paidOnTheirOwn)]);
    rows.push(["Kemi messaged", String(f.messaged)]);
    if (f.wouldHaveMessaged > 0) rows.push(["Would have messaged (test mode)", String(f.wouldHaveMessaged)]);
    if (f.sendFailed > 0) rows.push(["Sending failed", `${f.sendFailed}: check the email settings`]);
    if (f.notReached > 0) rows.push(["Not messaged", `${f.notReached} (no rule, already contacted, opted out, or too late)`]);
    rows.push(["Still unpaid", `${f.stillOpen} (${money(f.stillOpenAmount)})`]);
    if (f.reasons.length > 0) {
      rows.push(["Why they stopped", f.reasons.map(([r, n]) => `${REASON[r] ?? r}: ${n}`).join("; ")]);
    }
    if (f.answers.length > 0) {
      rows.push(["What buyers told Kemi", f.answers.map(([a, n]) => `${WHY_LABELS[a as WhyAnswer] ?? a}: ${n}`).join("; ")]);
    }
  }
  const foot = "Sent every Monday by Kemi. Counts the payments that stalled that week; a payment counts as recovered if it was paid within 72 hours of Kemi's message.";
  return {
    subject,
    text: [subject, "", ...rows.map(([k, v]) => `${k}: ${v}`), "", foot].join("\n"),
    html: html(subject, rows, foot),
  };
}

// Monday of the week `now` falls in, in the product's timezone, as YYYY-MM-DD,
// and whether it is past 8am there. The digest goes out once per week_start.
export function digestDue(now: Date, timezone: string, hour = 8): { due: boolean; weekStart: string; from: Date; to: Date; label: string } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone: timezone, weekday: "short", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  ) as Record<string, string>;
  const dow = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(parts.weekday);
  const localDay = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day));
  const monday = new Date(localDay - dow * 86_400_000);
  const weekStart = monday.toISOString().slice(0, 10);
  // The 7 days before this Monday, as instants (timezone offset ignored: a
  // few hours either side of midnight doesn't change a weekly count much,
  // and the window never overlaps the next one).
  const to = new Date(monday.getTime());
  const from = new Date(monday.getTime() - 7 * 86_400_000);
  const fmt = (d: Date) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }).format(d);
  const label = `${fmt(from)} to ${fmt(new Date(to.getTime() - 86_400_000))}`;
  return { due: dow === 0 && Number(parts.hour) >= hour, weekStart, from, to, label };
}
