// The 30-day audit: an estimate from the merchant's own rules, summary only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { referencePrefix, runAudit, summariseAudit, VERIFY_CAP, type AuditPayment, type AuditStore, type AuditSummary } from "@/lib/audit";
import type { MandateRule } from "@/lib/mandate";
import type { PaymentProvider, StallRow } from "@/lib/payment-provider";

const RULES: MandateRule[] = [
  { id: "r1", reason: "CARD_FAILING", remedy_type: "email_retry_link", band: "standing", min_confidence: 0.7, enabled: true, live_approved_at: null },
  { id: "r2", reason: "NO_FUNDS_NOW", remedy_type: "email_retry_link", band: "standing", min_confidence: 0.7, enabled: true, live_approved_at: null },
] as MandateRule[];
const FALLBACK = { remedy_type: "email_retry_link", live_approved_at: null } as const;
const OPTS = { provider: "bachs" as const, referencePrefix: "words_", rules: RULES, fallback: FALLBACK, from: new Date("2026-11-18T00:00:00Z"), to: new Date("2026-12-18T00:00:00Z") };
const pay = (over: Partial<AuditPayment>): AuditPayment => ({ reference: "words_abc", amount: 399900, currency: "NGN", rawReason: null, paidLater: false, ...over });

describe("summariseAudit", () => {
  it("counts paid-later, out-of-scope, reasons and would-message", () => {
    const s = summariseAudit(
      [
        pay({ rawReason: "insufficient_funds" }),
        pay({ paidLater: true }),
        pay({ reference: "sub_x1" }),
        pay({ rawReason: "something odd" }),
        pay({ paidLater: null, amount: 100000 }),
      ],
      OPTS,
    );
    assert.equal(s.unfinished.count, 5);
    assert.equal(s.paid_on_their_own.count, 1);
    assert.equal(s.out_of_scope, 1);
    assert.equal(s.in_scope, 3);
    assert.equal(s.by_reason.NO_FUNDS_NOW, 1);
    assert.equal(s.by_reason.UNCLEAR, 2);
    // the rule-matched one plus two unclear ones through the fallback
    assert.equal(s.would_message.count, 3);
    assert.equal(s.not_rechecked, 1);
  });
  it("without a fallback, unclear payments get no message", () => {
    const s = summariseAudit([pay({ rawReason: "something odd" })], { ...OPTS, fallback: null });
    assert.equal(s.would_message.count, 0);
  });
  it("keeps no reference, email or buyer in the summary", () => {
    const s = summariseAudit([pay({ reference: "words_secret123" })], OPTS);
    assert.doesNotMatch(JSON.stringify(s), /secret123|@/);
  });
});

describe("reference prefixes", () => {
  it("only the leading word and its separator", () => {
    assert.equal(referencePrefix("pm_student_6m_ea79"), "pm_");
    assert.equal(referencePrefix("order-12345"), "order-");
    assert.equal(referencePrefix("T169809891137085"), "(none)");
    assert.equal(referencePrefix("1234_abc"), "(none)");
  });
});

describe("runAudit", () => {
  const row = (ref: string): StallRow => ({
    provider: "bachs", provider_reference: ref, event_type: "poll", source: "poll", provider_status: "failed", abandoned_by: null,
    amount: 399900, currency: "NGN", customer_identifier: "buyer@x.ng", gateway_response: null, error_code: "insufficient_funds",
    stalled_at: "2026-12-10T00:00:00Z", payload: {},
  });
  function fakes(rows: StallRow[], verifyFails = false) {
    let finished: { summary: AuditSummary } | { error: string } | null = null;
    let verifies = 0;
    const provider = {
      id: "bachs", pollerId: "bachs_payments",
      listStalls: async () => ({ fetched: rows.length, stalls: rows }),
      verify: async () => { verifies++; if (verifyFails) throw new Error("boom"); return { status: "failed", paidReference: null, rawFailureReason: "insufficient_funds" }; },
      rawFailureReason: (r: { error_code: string | null }) => r.error_code,
    } as unknown as PaymentProvider;
    const store: AuditStore = {
      start: async () => "a1",
      finish: async (_id, r) => { finished = r; },
      merchantSetup: async () => ({ referencePrefix: "words_", rules: RULES, fallback: FALLBACK }),
      latest: async () => [],
    };
    return { provider, store, get finished() { return finished; }, get verifies() { return verifies; } };
  }
  it("re-checks at most VERIFY_CAP payments and stores the summary", async () => {
    const f = fakes(Array.from({ length: VERIFY_CAP + 5 }, (_, i) => row(`words_${i}`)));
    await runAudit("finalyear", f.provider, { store: f.store });
    assert.equal(f.verifies, VERIFY_CAP);
    const r = f.finished as { summary: AuditSummary };
    assert.equal(r.summary.unfinished.count, VERIFY_CAP + 5);
    assert.equal(r.summary.not_rechecked, 5);
  });
  it("a failing re-check doesn't fail the audit", async () => {
    const f = fakes([row("words_1")], true);
    await runAudit("finalyear", f.provider, { store: f.store });
    assert.ok("summary" in (f.finished as object));
  });
  it("records a failure without the buyer's email", async () => {
    const f = fakes([]);
    f.store.merchantSetup = async () => { throw new Error("lookup for buyer@x.ng failed"); };
    await runAudit("finalyear", f.provider, { store: f.store });
    const r = f.finished as { error: string };
    assert.doesNotMatch(r.error, /buyer@x\.ng/);
  });
  it("never writes stalls or sends anything", () => {
    const src = readFileSync("src/lib/audit.ts", "utf8");
    assert.doesNotMatch(src, /from\(\s*["']stalls["']\s*\)|mailer|send\(/);
  });
});
