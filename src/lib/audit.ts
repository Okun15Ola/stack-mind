import { RULES_FOR } from "@/lib/diagnose";
import { decide, validFallback, validRules, type MandateRule } from "@/lib/mandate";
import type { PaymentProvider, ProviderId, StallRow } from "@/lib/payment-provider";
import { supabaseAdmin } from "@/lib/supabase-admin";

// The merchant console's 30-day dry-run audit (Phase 3c, migration 0028).
//
// Reads the merchant's last 30 days from their provider, re-checks each
// unfinished payment (capped), and works out what Kemi WOULD have done with
// the merchant's own rules. It is an estimate, and says so:
//   - reasons come from the deterministic rules only (no model call); a
//     payment the rules can't name counts as "needs a closer look", which in
//     a real run goes to the model and, if still unclear, to the neutral
//     reminder (the fallback) when the owner has it set;
//   - contact caps, sending hours and opt-outs aren't applied;
//   - nobody is contacted, and nothing is written to `stalls`, so nothing
//     here can ever be acted on.
// Only a summary is kept: counts, amounts by currency, reasons, reference
// prefixes. No buyer, email or reference.

export const AUDIT_DAYS = 30;
export const VERIFY_CAP = 60;
const DAY = 86_400_000;

export type AuditPayment = {
  reference: string;
  amount: number | null;
  currency: string | null;
  rawReason: string | null;
  paidLater: boolean | null; // null: not re-checked (over the cap or the check failed)
};

type Money = Record<string, number>;
export type AuditSummary = {
  days: number;
  from: string;
  to: string;
  unfinished: { count: number; amount: Money };
  paid_on_their_own: { count: number; amount: Money };
  in_scope: number;
  out_of_scope: number;
  would_message: { count: number; amount: Money };
  needs_closer_look: number;
  by_reason: Record<string, number>;
  prefixes: { prefix: string; count: number }[];
  rechecked: number;
  not_rechecked: number;
};

const add = (m: Money, amount: number | null, currency: string | null) => {
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0 || !currency) return;
  m[currency] = (m[currency] ?? 0) + amount;
};

// The leading word of a reference up to its first "_" or "-", e.g. "pm_",
// "order-". References without one are "(none)". Never more than 16 chars,
// and only letters, so no part of an id or a name can show here.
export function referencePrefix(reference: string): string {
  const m = /^([A-Za-z]{1,15})[_-]/.exec(reference ?? "");
  return m ? `${m[1]}${reference[m[1].length]}` : "(none)";
}

export function summariseAudit(
  payments: AuditPayment[],
  opts: {
    provider: ProviderId;
    referencePrefix: string;
    rules: MandateRule[];
    fallback: ReturnType<typeof validFallback>;
    from: Date;
    to: Date;
  },
): AuditSummary {
  const s: AuditSummary = {
    days: AUDIT_DAYS,
    from: opts.from.toISOString(),
    to: opts.to.toISOString(),
    unfinished: { count: 0, amount: {} },
    paid_on_their_own: { count: 0, amount: {} },
    in_scope: 0,
    out_of_scope: 0,
    would_message: { count: 0, amount: {} },
    needs_closer_look: 0,
    by_reason: {},
    prefixes: [],
    rechecked: 0,
    not_rechecked: 0,
  };
  const prefixes = new Map<string, number>();
  const classify = RULES_FOR[opts.provider].classify;

  for (const p of payments) {
    s.unfinished.count++;
    add(s.unfinished.amount, p.amount, p.currency);
    const pre = referencePrefix(p.reference);
    prefixes.set(pre, (prefixes.get(pre) ?? 0) + 1);
    if (p.paidLater === null) s.not_rechecked++;
    else s.rechecked++;
    if (p.paidLater) {
      s.paid_on_their_own.count++;
      add(s.paid_on_their_own.amount, p.amount, p.currency);
      continue;
    }
    if (!p.reference.startsWith(opts.referencePrefix)) {
      s.out_of_scope++;
      continue;
    }
    s.in_scope++;
    const ruled = classify(p.rawReason);
    const reason = ruled?.reason ?? "INSUFFICIENT_EVIDENCE";
    if (!ruled) s.needs_closer_look++;
    s.by_reason[ruled ? ruled.reason : "UNCLEAR"] = (s.by_reason[ruled ? ruled.reason : "UNCLEAR"] ?? 0) + 1;
    // Rules-matched reasons count as first-hand, as in a real run (first-hand.ts).
    const decision = decide(
      { id: "audit", reason, confidence: ruled?.confidence ?? 0, first_hand_evidence: ruled ? [RULES_FOR[opts.provider].fact] : [] },
      opts.rules,
      opts.fallback,
    );
    if (decision.kind === "act") {
      s.would_message.count++;
      add(s.would_message.amount, p.amount, p.currency);
    }
  }
  s.prefixes = [...prefixes.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([prefix, count]) => ({ prefix, count }));
  return s;
}

export interface AuditStore {
  start(merchantId: string, provider: ProviderId): Promise<string>;
  finish(id: string, result: { summary: AuditSummary } | { error: string }): Promise<void>;
  merchantSetup(merchantId: string): Promise<{ referencePrefix: string; rules: MandateRule[]; fallback: ReturnType<typeof validFallback> }>;
  latest(merchantId: string): Promise<{ id: string; provider: string; status: string; started_at: string; finished_at: string | null; summary: AuditSummary | null; error: string | null }[]>;
}

export function supabaseAuditStore(): AuditStore {
  const db = () => supabaseAdmin();
  return {
    async start(merchantId, provider) {
      const { data, error } = await db().from("merchant_audits").insert({ merchant_id: merchantId, provider }).select("id").single();
      if (error || !data) throw new Error(`audit start (${error?.code ?? "db error"})`);
      return (data as { id: string }).id;
    },
    async finish(id, result) {
      const fields =
        "summary" in result
          ? { status: "done", summary: result.summary, finished_at: new Date().toISOString() }
          : { status: "failed", error: result.error.slice(0, 200), finished_at: new Date().toISOString() };
      const { error } = await db().from("merchant_audits").update(fields).eq("id", id);
      if (error) throw new Error(`audit finish (${error.code ?? "db error"})`);
    },
    async merchantSetup(merchantId) {
      const [{ data: profile, error: pe }, { data: rules, error: re }] = await Promise.all([
        db().from("merchant_profile").select("reference_prefix, fallback_remedy, fallback_live_approved_at").eq("merchant_id", merchantId).single(),
        db().from("mandate_rules").select("*").eq("merchant_id", merchantId),
      ]);
      if (pe || re || !profile) throw new Error(`audit setup (${pe?.code ?? re?.code ?? "no profile"})`);
      const p = profile as { reference_prefix: string; fallback_remedy: string | null; fallback_live_approved_at: string | null };
      return {
        referencePrefix: p.reference_prefix,
        rules: validRules(rules ?? []),
        fallback: validFallback({ fallback_remedy: p.fallback_remedy, fallback_live_approved_at: p.fallback_live_approved_at }),
      };
    },
    async latest(merchantId) {
      const { data, error } = await db()
        .from("merchant_audits")
        .select("id, provider, status, started_at, finished_at, summary, error")
        .eq("merchant_id", merchantId)
        .order("started_at", { ascending: false })
        .limit(5);
      if (error) throw new Error(`audit list (${error.code ?? "db error"})`);
      return (data ?? []) as Awaited<ReturnType<AuditStore["latest"]>>;
    },
  };
}

function toAuditPayment(row: StallRow, paidLater: boolean | null): AuditPayment {
  return { reference: row.provider_reference, amount: row.amount, currency: row.currency, rawReason: null, paidLater };
}

// Runs one audit end to end. Never throws: a failure is recorded on the audit.
export async function runAudit(
  merchantId: string,
  provider: PaymentProvider,
  deps: { store?: AuditStore; now?: () => Date; auditId?: string } = {},
): Promise<string> {
  const store = deps.store ?? supabaseAuditStore();
  const now = (deps.now ?? (() => new Date()))();
  const id = deps.auditId ?? (await store.start(merchantId, provider.id));
  try {
    const setup = await store.merchantSetup(merchantId);
    const to = new Date(now.getTime() - (provider.settleDelayMs ?? 15 * 60_000));
    const from = new Date(now.getTime() - AUDIT_DAYS * DAY);
    const { stalls } = await provider.listStalls({ from, to });
    const payments: AuditPayment[] = [];
    for (const [i, row] of stalls.entries()) {
      let paidLater: boolean | null = null;
      let rawReason = provider.rawFailureReason(row);
      if (i < VERIFY_CAP) {
        try {
          const v = await provider.verify({
            id: "audit",
            provider: provider.id,
            provider_reference: row.provider_reference,
            status: "open",
            amount: row.amount,
            currency: row.currency,
            stalled_at: row.stalled_at,
            resolved_reference: null,
          });
          paidLater = Boolean(v.paidReference);
          rawReason = v.rawFailureReason ?? rawReason;
        } catch {
          paidLater = null;
        }
      }
      payments.push({ ...toAuditPayment(row, paidLater), rawReason });
    }
    const summary = summariseAudit(payments, { provider: provider.id, ...setup, from, to });
    await store.finish(id, { summary });
  } catch (err) {
    const why = err instanceof Error ? err.message.replace(/[^\s@]+@[^\s@]+/g, "[email]") : "unknown error";
    console.error(`[audit] ${merchantId} ${provider.id} failed:`, why);
    await store.finish(id, { error: why }).catch(() => {});
  }
  return id;
}
