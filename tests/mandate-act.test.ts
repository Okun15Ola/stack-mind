import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { envAllowsLive, likePrefix, runAct, type ActStall, type ActStore, type ActionInsert, type ActionPatch } from "@/lib/act";
import { emailHash, unsubscribeToken, verifyUnsubscribeToken, withinSendingHours } from "@/lib/contact";
import type { Mailer, OutgoingEmail } from "@/lib/mailer";
import { decide, validRules, type DiagnosisForMandate, type MandateRule } from "@/lib/mandate";
import { renderRemedy, type MerchantProfile } from "@/lib/remedies";
import type { ReverifyResult, VerifiedStall } from "@/lib/reverify";
import { mailerImportViolations, mandateWriteViolations, readTree } from "./guards";

const SECRET = "x".repeat(40);
const ENV = { OPADA_ACT_ENABLED: "true", OPADA_UNSUBSCRIBE_SECRET: SECRET, OPADA_PUBLIC_URL: "https://opada.example" };
// 11:00 in Lagos (UTC+1).
const NOW = new Date("2026-12-11T10:00:00Z");

const rule = (over: Partial<MandateRule> = {}): MandateRule => ({
  id: "rule-1",
  reason: "FORGOT",
  remedy_type: "email_retry_link",
  band: "standing",
  min_confidence: 0.6,
  enabled: true,
  live_approved_at: null,
  ...over,
});
const diag = (over: Partial<DiagnosisForMandate> = {}): DiagnosisForMandate => ({
  id: "diag-1",
  reason: "FORGOT",
  confidence: 0.8,
  first_hand_evidence: [],
  ...over,
});

describe("Mandate: decide()", () => {
  it("acts on a Standing rule above the floor", () => {
    assert.deepEqual(decide(diag(), [rule()]), { kind: "act", rule: rule() });
  });
  it("INSUFFICIENT_EVIDENCE never acts, however confident", () => {
    const rules = [rule({ reason: "FORGOT", min_confidence: 0.1 })];
    assert.deepEqual(decide(diag({ reason: "INSUFFICIENT_EVIDENCE", confidence: 0.99 }), rules), { kind: "none", why: "insufficient_evidence" });
  });
  it("no rule for the reason means nothing", () => {
    assert.deepEqual(decide(diag({ reason: "NO_TRUST" }), [rule()]), { kind: "none", why: "no_rule" });
  });
  it("below the owner's floor means nothing", () => {
    assert.deepEqual(decide(diag({ confidence: 0.59 }), [rule()]), { kind: "none", why: "below_confidence_floor" });
  });
  it("a Never rule for the reason blocks every remedy for it", () => {
    const rules = [rule(), rule({ id: "r2", remedy_type: "email_transfer_option", band: "never" })];
    assert.deepEqual(decide(diag(), rules), { kind: "none", why: "band_never" });
  });
  it("Ask-once without first-hand evidence for the reason never acts", () => {
    const r = rule({ reason: "CARD_FAILING", band: "ask_once" });
    assert.deepEqual(decide(diag({ reason: "CARD_FAILING" }), [r]), { kind: "none", why: "ask_once_needs_first_hand" });
  });
  it("Ask-once with first-hand evidence still waits for the owner", () => {
    const r = rule({ reason: "CARD_FAILING", band: "ask_once" });
    const d = diag({ reason: "CARD_FAILING", first_hand_evidence: ["paystack:gateway_response"] });
    assert.deepEqual(decide(d, [r]), { kind: "none", why: "ask_once_needs_owner" });
  });
  it("disabled and malformed rows are dropped", () => {
    const rows = [
      { ...rule(), enabled: false },
      { ...rule(), reason: "INSUFFICIENT_EVIDENCE" },
      { ...rule(), remedy_type: "discount" },
      { ...rule(), min_confidence: 0 },
      { ...rule(), min_confidence: "0.700" },
    ];
    assert.deepEqual(validRules(rows).map((r) => r.min_confidence), [0.7]);
  });
});

describe("contact helpers", () => {
  it("unsubscribe tokens verify, and a tampered one doesn't", () => {
    const h = emailHash(" Buyer@Example.com ");
    assert.equal(h, emailHash("buyer@example.com"));
    const t = unsubscribeToken(h, ENV);
    assert.equal(verifyUnsubscribeToken(t, ENV), h);
    const other = emailHash("someone@else.com");
    assert.equal(verifyUnsubscribeToken(`${other}.${t.split(".")[1]}`, ENV), null);
    assert.equal(verifyUnsubscribeToken("junk", ENV), null);
  });
  it("sending hours follow the merchant's timezone", () => {
    const p = { quiet_end_hour: 8, quiet_start_hour: 20, timezone: "Africa/Lagos" };
    assert.equal(withinSendingHours(new Date("2026-12-11T06:30:00Z"), p), false); // 07:30 Lagos
    assert.equal(withinSendingHours(new Date("2026-12-11T07:00:00Z"), p), true); // 08:00
    assert.equal(withinSendingHours(new Date("2026-12-11T19:00:00Z"), p), false); // 20:00
  });
  it("escapes LIKE wildcards in the prefix", () => {
    assert.equal(likePrefix("pm_"), "pm\\_%");
  });
  it("envAllowsLive needs OPADA_ACT_LIVE exactly true", () => {
    assert.equal(envAllowsLive({ OPADA_ACT_LIVE: "true" }), true);
    // The poller's OPADA_DRY_RUN=true must not switch the act stage off.
    assert.equal(envAllowsLive({ OPADA_ACT_LIVE: "true", OPADA_DRY_RUN: "true" }), true);
    assert.equal(envAllowsLive({ OPADA_ACT_LIVE: "1" }), false);
    assert.equal(envAllowsLive({}), false);
  });
});

describe("remedy emails", () => {
  const profile = { display_name: "PassMate", sender_name: "Okunola from PassMate", retry_url: "https://passmate.ng/app/plans" };
  it("carry the amount and link, and no buyer details", () => {
    const e = renderRemedy("email_transfer_option", profile, { amount: 700000, currency: "NGN" }, "https://opada.example/u");
    assert.match(e.text, /₦7,000/);
    assert.match(e.text, /Bank Transfer or USSD/);
    assert.match(e.html, /https:\/\/passmate\.ng\/app\/plans/);
    assert.match(e.text, /Unsubscribe: https:\/\/opada\.example\/u/);
  });
  it("leave the amount out when there isn't one", () => {
    const e = renderRemedy("email_retry_link", profile, { amount: null, currency: null }, "https://opada.example/u");
    assert.match(e.text, /You started your payment to PassMate/);
  });
});

// --- runAct with fakes ---------------------------------------------------------

const PROFILE: MerchantProfile = {
  display_name: "PassMate",
  sender_name: "Okunola from PassMate",
  reply_to: "hello@passmate.ng",
  reference_prefix: "pm_",
  retry_url: "https://passmate.ng/app/plans",
  quiet_end_hour: 8,
  quiet_start_hour: 20,
  timezone: "Africa/Lagos",
};

const stall = (over: Partial<ActStall> = {}): ActStall => ({
  id: "stall-1",
  paystack_reference: "pm_abc",
  status: "diagnosed",
  amount: 700000,
  currency: "NGN",
  customer_identifier: "buyer@example.com",
  stalled_at: "2026-12-11T06:00:00Z",
  ...over,
});

const verified = (id: string): ReverifyResult => ({
  outcome: "open",
  stall: { id, reference: "pm_abc", paystackStatus: "abandoned", gatewayResponse: null, verifiedAt: NOW } as unknown as VerifiedStall,
});

function fakes(opts: {
  stalls?: readonly ActStall[];
  rules?: MandateRule[];
  diagnosis?: DiagnosisForMandate | null;
  suppressed?: boolean;
  recent?: number;
  reverify?: ReverifyResult[];
  profile?: MerchantProfile | null;
}) {
  const inserted: ActionInsert[] = [];
  const patches: ActionPatch[] = [];
  const sent: OutgoingEmail[] = [];
  const logs: string[] = [];
  let diagnosis = opts.diagnosis === undefined ? diag() : opts.diagnosis;
  let diagnosed = 0;
  const verifies = [...(opts.reverify ?? [])];
  let actionStatus = "pending";

  const store: ActStore = {
    loadProfile: async () => (opts.profile === undefined ? PROFILE : opts.profile),
    loadRules: async () => opts.rules ?? [rule()],
    candidateStalls: async () => [...(opts.stalls ?? [stall()])],
    loadDiagnosis: async () => diagnosis,
    isSuppressed: async () => opts.suppressed ?? false,
    recentContacts: async () => opts.recent ?? 0,
    hasAction: async () => false,
    insertAction: async (row) => {
      inserted.push(row);
      return "action-1";
    },
    actionStatus: async () => actionStatus,
    markAction: async (_id, patch) => {
      patches.push(patch);
    },
  };
  const mailer: Mailer = {
    send: async (e) => {
      sent.push(e);
      return { messageId: "m1" };
    },
  };
  return {
    inserted,
    patches,
    sent,
    logs,
    get diagnosed() {
      return diagnosed;
    },
    deps: (env: Record<string, string> = ENV) => ({
      store,
      env,
      now: () => NOW,
      log: (l: string) => logs.push(l),
      mailer: () => mailer,
      reverify: async (id: string) => {
        const next = verifies.shift() ?? verified(id);
        if (next.outcome === "resolved") actionStatus = "cancelled";
        return next;
      },
      diagnose: async () => {
        diagnosed++;
        diagnosis = diag();
      },
    }),
  };
}

describe("runAct", () => {
  it("is off unless OPADA_ACT_ENABLED=true", async () => {
    const f = fakes({});
    assert.deepEqual(await runAct("sk_test_x", f.deps({ ...ENV, OPADA_ACT_ENABLED: "" })), { ran: false, why: "disabled" });
  });

  it("waits outside sending hours", async () => {
    const f = fakes({});
    const deps = { ...f.deps(), now: () => new Date("2026-12-11T21:00:00Z") };
    assert.deepEqual(await runAct("sk_test_x", deps), { ran: false, why: "quiet_hours" });
  });

  it("dry-run records exactly what would be sent and sends nothing", async () => {
    const f = fakes({});
    const r = await runAct("sk_test_x", f.deps());
    assert.deepEqual(r, { ran: true, mode: "dry_run", checked: 1, outcomes: { pm_abc: "dry_run_recorded" } });
    assert.equal(f.sent.length, 0);
    assert.equal(f.inserted[0].mode, "dry_run");
    assert.equal(f.inserted[0].customer_hash, emailHash("buyer@example.com"));
    assert.match(f.inserted[0].payload.text, /Finish my payment/);
    assert.deepEqual(f.patches.map((p) => p.status), ["skipped"]);
    assert.deepEqual(f.patches[0].result, { dry_run: true });
  });

  it("stays dry-run with live env when the rule isn't signed off", async () => {
    const f = fakes({});
    await runAct("sk_test_x", f.deps({ ...ENV, OPADA_ACT_LIVE: "true" }));
    assert.equal(f.inserted[0].mode, "dry_run");
    assert.equal(f.sent.length, 0);
  });

  it("sends live only with a signed-off rule and both env flags", async () => {
    const f = fakes({ rules: [rule({ live_approved_at: "2026-12-11T09:00:00Z" })] });
    const r = await runAct("sk_test_x", f.deps({ ...ENV, OPADA_ACT_LIVE: "true" }));
    assert.equal(r.ran && r.outcomes.pm_abc, "sent");
    assert.equal(f.sent.length, 1);
    assert.equal(f.sent[0].to, "buyer@example.com");
    assert.deepEqual(f.patches.map((p) => p.status), ["executing", "succeeded"]);
  });

  it("a signed-off rule still stays dry-run without OPADA_ACT_LIVE", async () => {
    const f = fakes({ rules: [rule({ live_approved_at: "2026-12-11T09:00:00Z" })] });
    await runAct("sk_test_x", f.deps({ ...ENV, OPADA_ACT_LIVE: "false" }));
    assert.equal(f.sent.length, 0);
  });

  it("never chases a buyer who already paid (first check)", async () => {
    const f = fakes({ reverify: [{ outcome: "resolved", stallId: "stall-1", paidReference: "pm_abc" }] });
    const r = await runAct("sk_test_x", f.deps());
    assert.equal(r.ran && r.outcomes.pm_abc, "paid");
    assert.equal(f.inserted.length, 0);
  });

  it("re-checks immediately before executing, and stops if they paid in between", async () => {
    const f = fakes({
      rules: [rule({ live_approved_at: "2026-12-11T09:00:00Z" })],
      reverify: [verified("stall-1"), { outcome: "resolved", stallId: "stall-1", paidReference: "pm_abc" }],
    });
    const r = await runAct("sk_test_x", f.deps({ ...ENV, OPADA_ACT_LIVE: "true" }));
    assert.equal(r.ran && r.outcomes.pm_abc, "paid");
    assert.equal(f.inserted.length, 1);
    assert.equal(f.sent.length, 0);
    assert.equal(f.patches.length, 0);
  });

  it("a failed verification stops, never acts on stale data", async () => {
    const f = fakes({});
    const deps = { ...f.deps(), reverify: async () => Promise.reject(new Error("paystack down")) };
    const r = await runAct("sk_test_x", deps);
    assert.equal(r.ran && r.outcomes.pm_abc, "verify_failed");
    assert.equal(f.inserted.length, 0);
  });

  it("diagnoses an undiagnosed stall after verifying it", async () => {
    const f = fakes({ diagnosis: null });
    const r = await runAct("sk_test_x", f.deps());
    assert.equal(f.diagnosed, 1);
    assert.equal(r.ran && r.outcomes.pm_abc, "dry_run_recorded");
  });

  it("skips opted-out buyers, buyers at the cap, missing emails, and other products", async () => {
    for (const [opts, expected] of [
      [{ suppressed: true }, "opted_out"],
      [{ recent: 1 }, "contact_cap"],
      [{ stalls: [stall({ customer_identifier: "CUS_123" })] }, "no_email"],
      [{ stalls: [stall({ paystack_reference: "sc_abc" })] }, "out_of_scope"],
      [{ diagnosis: diag({ reason: "INSUFFICIENT_EVIDENCE", confidence: 0.95 }) }, "insufficient_evidence"],
    ] as const) {
      const f = fakes(opts);
      const r = await runAct("sk_test_x", f.deps());
      const ref = Object.keys(r.ran ? r.outcomes : {})[0];
      assert.equal(r.ran && r.outcomes[ref], expected);
      assert.equal(f.inserted.length, 0, expected);
      assert.equal(f.sent.length, 0, expected);
    }
  });

  it("never logs a buyer's address", async () => {
    const f = fakes({ rules: [rule({ live_approved_at: "2026-12-11T09:00:00Z" })] });
    await runAct("sk_test_x", f.deps({ ...ENV, OPADA_ACT_LIVE: "true" }));
    assert.ok(f.logs.length > 0);
    assert.ok(f.logs.every((l) => !l.includes("buyer@example.com")));
  });
});

describe("guards on the real tree", () => {
  it("only mailer.ts loads an email transport", () => {
    assert.deepEqual(mailerImportViolations(readTree("src", "scripts")), []);
  });
  it("app code never writes the Mandate", () => {
    assert.deepEqual(mandateWriteViolations(readTree("src", "scripts")), []);
  });
});
