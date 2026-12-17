import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { envAllowsLive, likePrefix, runAct, type ActStall, type ActStore, type ActionInsert, type ActionPatch } from "@/lib/act";
import { emailHash, unsubscribeToken, verifyUnsubscribeToken, withinSendingHours } from "@/lib/contact";
import type { Mailer, OutgoingEmail } from "@/lib/mailer";
import { decide, validFallback, validRules, type DiagnosisForMandate, type MandateRule } from "@/lib/mandate";
import { renderRemedy, type MerchantProfile } from "@/lib/remedies";
import type { ReverifyResult, VerifiedStall } from "@/lib/reverify";

// Every test injects reverify, so no provider is ever called.
const NO_PROVIDERS = {};
import { phoneHash } from "@/lib/whatsapp";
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
  merchant_id: "okunola",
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
  merchant_id: "okunola",
  provider: "paystack",
  provider_reference: "pm_abc",
  status: "diagnosed",
  amount: 700000,
  currency: "NGN",
  customer_identifier: "buyer@example.com",
  stalled_at: "2026-12-11T06:00:00Z",
  ...over,
});

const verified = (id: string): ReverifyResult => ({
  outcome: "open",
  stall: { id, reference: "pm_abc", provider: "paystack", providerStatus: "abandoned", rawFailureReason: null, verifiedAt: NOW } as unknown as VerifiedStall,
});

function fakes(opts: {
  stalls?: readonly ActStall[];
  rules?: MandateRule[];
  diagnosis?: DiagnosisForMandate | null;
  suppressed?: boolean;
  recent?: number;
  reverify?: ReverifyResult[];
  profile?: MerchantProfile | null;
  profiles?: MerchantProfile[];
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
    loadProfiles: async () => (opts.profiles ?? (opts.profile === undefined ? [PROFILE] : opts.profile ? [opts.profile] : [])),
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
      reverify: async ({ id }: { id: string }) => {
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
    assert.deepEqual(await runAct(NO_PROVIDERS, f.deps({ ...ENV, OPADA_ACT_ENABLED: "" })), { ran: false, why: "disabled" });
  });

  it("waits outside sending hours", async () => {
    const f = fakes({});
    const deps = { ...f.deps(), now: () => new Date("2026-12-11T21:00:00Z") };
    assert.deepEqual(await runAct(NO_PROVIDERS, deps), { ran: false, why: "quiet_hours" });
  });

  it("dry-run records exactly what would be sent and sends nothing", async () => {
    const f = fakes({});
    const r = await runAct(NO_PROVIDERS, f.deps());
    assert.deepEqual(r, { ran: true, mode: "dry_run", checked: 1, outcomes: { pm_abc: "dry_run_recorded" }, merchants: { okunola: "ran" } });
    assert.equal(f.sent.length, 0);
    assert.equal(f.inserted[0].mode, "dry_run");
    assert.equal(f.inserted[0].customer_hash, emailHash("buyer@example.com"));
    assert.match((f.inserted[0].payload as { text: string }).text, /Finish my payment/);
    assert.deepEqual(f.patches.map((p) => p.status), ["skipped"]);
    assert.deepEqual(f.patches[0].result, { dry_run: true });
  });

  it("stays dry-run with live env when the rule isn't signed off", async () => {
    const f = fakes({});
    await runAct(NO_PROVIDERS, f.deps({ ...ENV, OPADA_ACT_LIVE: "true" }));
    assert.equal(f.inserted[0].mode, "dry_run");
    assert.equal(f.sent.length, 0);
  });

  it("sends live only with a signed-off rule and both env flags", async () => {
    const f = fakes({ rules: [rule({ live_approved_at: "2026-12-11T09:00:00Z" })] });
    const r = await runAct(NO_PROVIDERS, f.deps({ ...ENV, OPADA_ACT_LIVE: "true" }));
    assert.equal(r.ran && r.outcomes.pm_abc, "sent");
    assert.equal(f.sent.length, 1);
    assert.equal(f.sent[0].to, "buyer@example.com");
    // No branding set: exactly what PassMate always had.
    assert.equal(f.sent[0].fromAddress, null);
    // Sent through the merchant's own SMTP login when it has one.
    assert.equal(f.sent[0].merchantId, "okunola");
    // One-tap "why didn't you finish?" links, on the same origin as unsubscribe.
    assert.match(f.sent[0].text, /Too expensive: https:\/\/opada\.example\/api\/v1\/feedback\?t=/);
    assert.ok(f.sent[0].unsubscribeUrl!.startsWith("https://opada.example/api/v1/unsubscribe?t="));
    assert.match(f.sent[0].text, /card, transfer or USSD/);
    assert.deepEqual(f.patches.map((p) => p.status), ["executing", "succeeded"]);
  });

  it("a branded merchant's email shows only the merchant: From, unsubscribe link and copy", async () => {
    const branded: MerchantProfile = {
      ...PROFILE,
      display_name: "Wings Chess",
      sender_name: "Wings Chess",
      reply_to: "hello@wingschess.com",
      retry_url: "https://wingschess.com/pricing",
      mail_from: "hello@wingschess.com",
      unsubscribe_base_url: "https://wingschess.com",
      retry_note: "No rush. The link below takes you straight back to Premium whenever you're ready.",
    };
    const f = fakes({ profiles: [branded], rules: [rule({ live_approved_at: "2026-12-11T09:00:00Z" })] });
    await runAct(NO_PROVIDERS, f.deps({ ...ENV, OPADA_ACT_LIVE: "true" }));
    assert.equal(f.sent.length, 1);
    const e = f.sent[0];
    assert.equal(e.fromAddress, "hello@wingschess.com");
    assert.ok(e.unsubscribeUrl!.startsWith("https://wingschess.com/api/v1/unsubscribe?t="));
    for (const part of [e.subject, e.text, e.html, e.fromName, e.replyTo, e.unsubscribeUrl!]) {
      assert.doesNotMatch(part, /opada/i);
      assert.doesNotMatch(part, /USSD|transfer/i);
    }
    assert.match(e.text, /straight back to Premium/);
  });

  it("a signed-off rule still stays dry-run without OPADA_ACT_LIVE", async () => {
    const f = fakes({ rules: [rule({ live_approved_at: "2026-12-11T09:00:00Z" })] });
    await runAct(NO_PROVIDERS, f.deps({ ...ENV, OPADA_ACT_LIVE: "false" }));
    assert.equal(f.sent.length, 0);
  });

  it("never chases a buyer who already paid (first check)", async () => {
    const f = fakes({ reverify: [{ outcome: "resolved", stallId: "stall-1", paidReference: "pm_abc" }] });
    const r = await runAct(NO_PROVIDERS, f.deps());
    assert.equal(r.ran && r.outcomes.pm_abc, "paid");
    assert.equal(f.inserted.length, 0);
  });

  it("re-checks immediately before executing, and stops if they paid in between", async () => {
    const f = fakes({
      rules: [rule({ live_approved_at: "2026-12-11T09:00:00Z" })],
      reverify: [verified("stall-1"), { outcome: "resolved", stallId: "stall-1", paidReference: "pm_abc" }],
    });
    const r = await runAct(NO_PROVIDERS, f.deps({ ...ENV, OPADA_ACT_LIVE: "true" }));
    assert.equal(r.ran && r.outcomes.pm_abc, "paid");
    assert.equal(f.inserted.length, 1);
    assert.equal(f.sent.length, 0);
    assert.equal(f.patches.length, 0);
  });

  it("a failed verification stops, never acts on stale data", async () => {
    const f = fakes({});
    const deps = { ...f.deps(), reverify: async () => Promise.reject(new Error("paystack down")) };
    const r = await runAct(NO_PROVIDERS, deps);
    assert.equal(r.ran && r.outcomes.pm_abc, "verify_failed");
    assert.equal(f.inserted.length, 0);
  });

  it("diagnoses an undiagnosed stall after verifying it", async () => {
    const f = fakes({ diagnosis: null });
    const r = await runAct(NO_PROVIDERS, f.deps());
    assert.equal(f.diagnosed, 1);
    assert.equal(r.ran && r.outcomes.pm_abc, "dry_run_recorded");
  });

  it("skips opted-out buyers, buyers at the cap, missing emails, and other products", async () => {
    for (const [opts, expected] of [
      [{ suppressed: true }, "opted_out"],
      [{ recent: 1 }, "contact_cap"],
      [{ stalls: [stall({ customer_identifier: "CUS_123" })] }, "no_email"],
      [{ stalls: [stall({ provider_reference: "sc_abc" })] }, "out_of_scope"],
      [{ diagnosis: diag({ reason: "INSUFFICIENT_EVIDENCE", confidence: 0.95 }) }, "insufficient_evidence"],
    ] as const) {
      const f = fakes(opts);
      const r = await runAct(NO_PROVIDERS, f.deps());
      const ref = Object.keys(r.ran ? r.outcomes : {})[0];
      assert.equal(r.ran && r.outcomes[ref], expected);
      assert.equal(f.inserted.length, 0, expected);
      assert.equal(f.sent.length, 0, expected);
    }
  });

  it("never logs a buyer's address", async () => {
    const f = fakes({ rules: [rule({ live_approved_at: "2026-12-11T09:00:00Z" })] });
    await runAct(NO_PROVIDERS, f.deps({ ...ENV, OPADA_ACT_LIVE: "true" }));
    assert.ok(f.logs.length > 0);
    assert.ok(f.logs.every((l) => !l.includes("buyer@example.com")));
  });
});

describe("runAct with two merchants", () => {
  const WINGS: MerchantProfile = { ...PROFILE, merchant_id: "wingschess", display_name: "Wings Chess", reference_prefix: "cs_", timezone: "UTC" };

  // A store that filters by merchant like the real queries, and records which
  // merchant each query asked for.
  function twoMerchants(opts: { wingsRules?: MandateRule[]; recentFor?: Record<string, number> } = {}) {
    const asked: string[] = [];
    const inserted: ActionInsert[] = [];
    const stalls = [stall(), stall({ id: "stall-w", merchant_id: "wingschess", provider_reference: "cs_abc" })];
    const store: ActStore = {
      loadProfiles: async () => [PROFILE, WINGS],
      loadRules: async (m) => (asked.push(`rules:${m}`), m === "okunola" ? [rule()] : opts.wingsRules ?? []),
      candidateStalls: async (m) => (asked.push(`stalls:${m}`), stalls.filter((x) => x.merchant_id === m)),
      loadDiagnosis: async () => diag(),
      isSuppressed: async () => false,
      recentContacts: async (m) => (asked.push(`cap:${m}`), opts.recentFor?.[m] ?? 0),
      hasAction: async () => false,
      insertAction: async (row) => (inserted.push(row), "action-1"),
      actionStatus: async () => "pending",
      markAction: async () => {},
    };
    const deps = {
      store,
      env: ENV,
      now: () => NOW,
      log: () => {},
      mailer: () => ({ send: async () => assert.fail("sent") }),
      reverify: async ({ id }: { id: string }) => verified(id),
      diagnose: async () => {},
    };
    return { deps, asked, inserted };
  }

  it("each merchant's stalls are judged by that merchant's rules only", async () => {
    const f = twoMerchants();
    const r = await runAct(NO_PROVIDERS, f.deps);
    assert.ok(r.ran);
    assert.equal(r.outcomes.pm_abc, "dry_run_recorded");
    // Wings Chess has no rules: PassMate's rule never acts on its buyer.
    assert.equal(r.outcomes.cs_abc, "no_rule");
    assert.deepEqual(r.merchants, { okunola: "ran", wingschess: "ran" });
    assert.equal(f.inserted.length, 1);
    assert.equal(f.inserted[0].stall_id, "stall-1");
    assert.deepEqual(f.asked.filter((a) => a.startsWith("rules:")), ["rules:okunola", "rules:wingschess"]);
  });

  it("the contact cap counts per merchant", async () => {
    const f = twoMerchants({ wingsRules: [rule()], recentFor: { okunola: 1 } });
    const r = await runAct(NO_PROVIDERS, f.deps);
    assert.ok(r.ran);
    assert.equal(r.outcomes.pm_abc, "contact_cap");
    assert.equal(r.outcomes.cs_abc, "dry_run_recorded");
    assert.deepEqual(f.asked.filter((a) => a.startsWith("cap:")), ["cap:okunola", "cap:wingschess"]);
  });

  it("a stall the query returned for the wrong merchant is out of scope (second lock)", async () => {
    const f = fakes({ stalls: [stall({ merchant_id: "wingschess" })] });
    const r = await runAct(NO_PROVIDERS, f.deps());
    assert.equal(r.ran && r.outcomes.pm_abc, "out_of_scope");
    assert.equal(f.inserted.length, 0);
  });

  it("quiet hours are per merchant", async () => {
    const f = twoMerchants({ wingsRules: [rule()] });
    // 21:00 UTC is 22:00 in Lagos (quiet) and 21:00 in UTC (quiet too) ...
    const quiet = await runAct(NO_PROVIDERS, { ...f.deps, now: () => new Date("2026-12-11T21:00:00Z") });
    assert.deepEqual(quiet, { ran: false, why: "quiet_hours" });
    // ... while 19:30 UTC is 20:30 in Lagos (quiet) but 19:30 in UTC (open).
    const g = twoMerchants({ wingsRules: [rule()] });
    const r = await runAct(NO_PROVIDERS, { ...g.deps, now: () => new Date("2026-12-11T19:30:00Z") });
    assert.ok(r.ran);
    assert.deepEqual(r.merchants, { okunola: "quiet_hours", wingschess: "ran" });
    assert.deepEqual(Object.keys(r.outcomes), ["cs_abc"]);
  });

  it("no profiles: nothing runs", async () => {
    const f = fakes({ profiles: [] });
    assert.deepEqual(await runAct(NO_PROVIDERS, f.deps()), { ran: false, why: "no_profile" });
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

describe("recovery follow-ups", () => {
  const due = [
    { id: "stall-a", provider: "paystack" },
    { id: "stall-b", provider: "paystack" },
    { id: "stall-c", provider: "paystack" },
  ];
  function withFollowUps(f: ReturnType<typeof fakes>, results: (ReverifyResult | Error)[], seen: unknown[][]) {
    const base = f.deps();
    const queue = [...results];
    return {
      ...base,
      store: {
        ...base.store,
        candidateStalls: async () => [],
        followUpStalls: async (...args: unknown[]) => {
          seen.push(args);
          return due;
        },
      },
      reverify: async () => {
        const next = queue.shift()!;
        if (next instanceof Error) throw next;
        return next;
      },
    };
  }

  it("re-checks open stalls and counts the ones that paid", async () => {
    const seen: unknown[][] = [];
    const f = fakes({});
    const r = await runAct(
      NO_PROVIDERS,
      withFollowUps(f, [{ outcome: "resolved", stallId: "stall-a", paidReference: "pm_a" }, verified("stall-b"), new Error("paystack down")], seen),
    );
    assert.ok(r.ran);
    assert.deepEqual(r.ran && r.follow_ups, { checked: 3, paid: 1, failed: 1 });
    // Window: stalled in the last 5 days, last verified over 2 hours ago.
    const [, prefix, since, checkedBefore, limit] = seen[0] as [string, string, Date, Date, number];
    assert.equal(prefix, "pm_");
    assert.equal(NOW.getTime() - since.getTime(), 5 * 24 * 3_600_000);
    assert.equal(NOW.getTime() - checkedBefore.getTime(), 2 * 3_600_000);
    assert.equal(limit, 15);
    assert.equal(f.sent.length, 0);
  });

  it("still re-checks in quiet hours, and never contacts anyone", async () => {
    const seen: unknown[][] = [];
    const f = fakes({});
    const deps = { ...withFollowUps(f, [verified("stall-a"), verified("stall-b"), verified("stall-c")], seen), now: () => new Date("2026-12-11T21:00:00Z") };
    assert.deepEqual(await runAct(NO_PROVIDERS, deps), { ran: false, why: "quiet_hours" });
    assert.equal(seen.length, 1);
    assert.equal(f.inserted.length, 0);
    assert.equal(f.sent.length, 0);
  });

  it("a failure loading follow-ups doesn't stop the run", async () => {
    const f = fakes({});
    const base = f.deps();
    const deps = { ...base, store: { ...base.store, followUpStalls: async () => Promise.reject(new Error("db down")) } };
    const r = await runAct(NO_PROVIDERS, deps);
    assert.equal(r.ran && Object.values(r.outcomes)[0], "dry_run_recorded");
    assert.ok(f.logs.some((l) => l.includes("follow-ups for")));
  });
});

describe("runAct on WhatsApp", () => {
  const WA_PROFILE: MerchantProfile = { ...PROFILE, whatsapp_template_retry_link: "pm_finish_payment", whatsapp_template_transfer_option: "pm_pay_by_transfer" };
  const WA_ENV = { ...ENV, OPADA_WHATSAPP_ENABLED: "true" };
  const optedIn = (over: Partial<ActStall> = {}) => stall({ whatsapp: "+2348031234567", whatsapp_consent: "wa-payment-help-v1", ...over });
  const LIVE_RULE = [rule({ live_approved_at: "2026-12-11T09:00:00Z" })];

  function run(opts: Parameters<typeof fakes>[0], env: Record<string, string>, suppressed: string[] = []) {
    const f = fakes({ profile: WA_PROFILE, ...opts });
    const wa: { to: string; template: string; params: string[] }[] = [];
    const base = f.deps(env);
    const deps = {
      ...base,
      store: { ...base.store, isSuppressed: async (h: string) => suppressed.includes(h) },
      whatsapp: () => ({
        send: async (to: string, m: { template: string; params: string[] }) => {
          wa.push({ to, template: m.template, params: m.params });
          return { messageId: "wamid.1" };
        },
      }),
    };
    return { f, wa, go: () => runAct(NO_PROVIDERS, deps) };
  }

  it("goes on WhatsApp when the buyer opted in, and not by email too", async () => {
    const { f, wa, go } = run({ stalls: [optedIn()], rules: LIVE_RULE }, { ...WA_ENV, OPADA_ACT_LIVE: "true" });
    const r = await go();
    assert.equal(r.ran && r.outcomes.pm_abc, "sent");
    assert.deepEqual(wa, [{ to: "+2348031234567", template: "pm_finish_payment", params: ["₦7,000"] }]);
    assert.equal(f.sent.length, 0);
    assert.equal(f.inserted[0].payload.channel, "whatsapp");
    // The number is never in the payload or the logs.
    assert.ok(!JSON.stringify(f.inserted[0]).includes("8031234567"));
    assert.ok(f.logs.every((l) => !l.includes("8031234567")));
  });

  it("falls back to email when the channel is off, consent is missing, or there's no template", async () => {
    for (const [opts, env] of [
      [{ stalls: [optedIn()] }, ENV],
      [{ stalls: [optedIn({ whatsapp_consent: null })] }, WA_ENV],
      [{ stalls: [optedIn()], rules: [rule({ reason: "CARD_FAILING", remedy_type: "email_transfer_option" })], diagnosis: diag({ reason: "CARD_FAILING" }) }, WA_ENV],
    ] as const) {
      // The retry template exists; the transfer one doesn't.
      const profile = { ...WA_PROFILE, whatsapp_template_transfer_option: null };
      const { f, wa, go } = run({ ...opts, profile } as Parameters<typeof fakes>[0], env as Record<string, string>);
      await go();
      assert.equal(wa.length, 0);
      assert.equal(f.inserted[0].payload.channel, "email");
    }
  });

  it("reaches a buyer with no email on WhatsApp (dry-run records it)", async () => {
    const { f, wa, go } = run({ stalls: [optedIn({ customer_identifier: "CUS_123" })] }, WA_ENV);
    const r = await go();
    assert.equal(r.ran && r.outcomes.pm_abc, "dry_run_recorded");
    assert.equal(wa.length, 0);
    assert.equal(f.inserted[0].payload.channel, "whatsapp");
    assert.equal(f.inserted[0].customer_hash, phoneHash("+2348031234567"));
  });

  it("a STOP on WhatsApp stops email too", async () => {
    const { f, wa, go } = run({ stalls: [optedIn()], rules: LIVE_RULE }, { ...WA_ENV, OPADA_ACT_LIVE: "true" }, [phoneHash("+2348031234567")]);
    const r = await go();
    assert.equal(r.ran && r.outcomes.pm_abc, "opted_out");
    assert.equal(wa.length + f.sent.length + f.inserted.length, 0);
  });

  it("an email opt-out stops WhatsApp too", async () => {
    const { f, wa, go } = run({ stalls: [optedIn()], rules: LIVE_RULE }, { ...WA_ENV, OPADA_ACT_LIVE: "true" }, [emailHash("buyer@example.com")]);
    const r = await go();
    assert.equal(r.ran && r.outcomes.pm_abc, "opted_out");
    assert.equal(wa.length + f.sent.length, 0);
  });
});

describe("fallback for INSUFFICIENT_EVIDENCE", () => {
  const unclear = diag({ reason: "INSUFFICIENT_EVIDENCE", confidence: 0.9 });
  it("without a fallback, nothing", () => {
    assert.deepEqual(decide(unclear, [rule()], null), { kind: "none", why: "insufficient_evidence" });
  });
  it("with the owner's fallback, the neutral reminder, whatever the confidence", () => {
    const fb = { remedy_type: "email_retry_link" as const, live_approved_at: null };
    assert.deepEqual(decide(diag({ reason: "INSUFFICIENT_EVIDENCE", confidence: 0.01 }), [], fb), {
      kind: "act",
      fallback: true,
      rule: { id: "fallback", remedy_type: "email_retry_link", live_approved_at: null },
    });
  });
  it("only the neutral remedy can be a fallback", () => {
    assert.equal(validFallback({ fallback_remedy: "email_transfer_option" }), null);
    assert.equal(validFallback({ fallback_remedy: null }), null);
    assert.deepEqual(validFallback({ fallback_remedy: "email_retry_link", fallback_live_approved_at: "2026-12-16T19:00:00Z" }), {
      remedy_type: "email_retry_link",
      live_approved_at: "2026-12-16T19:00:00Z",
    });
    const sneaky = { remedy_type: "email_transfer_option" as const, live_approved_at: null };
    assert.deepEqual(decide(unclear, [], sneaky), { kind: "none", why: "insufficient_evidence" });
  });
  it("a fallback never applies to a named reason with no rule", () => {
    const fb = { remedy_type: "email_retry_link" as const, live_approved_at: "x" };
    assert.deepEqual(decide(diag({ reason: "NO_TRUST" }), [], fb), { kind: "none", why: "no_rule" });
  });

  it("runAct sends the fallback live only with its own sign-off", async () => {
    for (const [signed, expected] of [[null, "dry_run_recorded"], ["2026-12-16T19:00:00Z", "sent"]] as const) {
      const f = fakes({
        profile: { ...PROFILE, fallback_remedy: "email_retry_link", fallback_live_approved_at: signed },
        diagnosis: unclear,
      });
      const r = await runAct(NO_PROVIDERS, f.deps({ ...ENV, OPADA_ACT_LIVE: "true" }));
      assert.equal(r.ran && Object.values(r.outcomes)[0], expected);
      assert.equal(f.inserted[0].remedy_type, "email_retry_link");
      assert.equal(f.inserted[0].payload.rule_id, "fallback");
      assert.match((f.inserted[0].payload as { text: string }).text, /didn't finish/);
    }
  });
});

describe("owner alerts", () => {
  const OWNER = { ...PROFILE, owner_alert_email: "owner@example.com" };
  function withAlerts(f: ReturnType<typeof fakes>, env: Record<string, string>, extra: Partial<ActStore> = {}) {
    const claimed = new Set<string>();
    const base = f.deps(env);
    return {
      claimed,
      deps: {
        ...base,
        store: {
          ...base.store,
          claimOwnerAlert: async (id: string, kind: string) => {
            const k = `${kind}:${id}`;
            if (claimed.has(k)) return false;
            claimed.add(k);
            return true;
          },
          ...extra,
        },
      },
    };
  }
  const toOwner = (f: ReturnType<typeof fakes>) => f.sent.filter((e) => e.to === "owner@example.com");

  it("tells the owner once what Kemi found and did, buyer email included", async () => {
    const f = fakes({ profile: OWNER, rules: [rule({ live_approved_at: "2026-12-11T09:00:00Z" })] });
    const { deps } = withAlerts(f, { ...ENV, OPADA_ACT_LIVE: "true" });
    await runAct(NO_PROVIDERS, deps);
    await runAct(NO_PROVIDERS, deps);
    const alerts = toOwner(f);
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].subject, "PassMate: unfinished ₦7,000 payment");
    assert.match(alerts[0].text, /Buyer: buyer@example\.com/);
    assert.match(alerts[0].text, /Why it stopped: probably forgot/);
    assert.match(alerts[0].text, /What Kemi did: Sent the "your payment didn't finish, here's the link" reminder by email\./);
    assert.equal(alerts[0].unsubscribeUrl, undefined);
    assert.ok(f.logs.every((l) => !l.includes("owner@example.com") && !l.includes("buyer@example.com")));
  });

  it("says so when Kemi only dry-ran or decided not to message", async () => {
    for (const [opts, expected] of [
      [{}, /Would have sent .* dry-run/],
      [{ diagnosis: diag({ reason: "INSUFFICIENT_EVIDENCE" }) }, /couldn't tell why[\s\S]*no fallback reminder/],
    ] as const) {
      const f = fakes({ profile: OWNER, ...opts });
      await runAct(NO_PROVIDERS, withAlerts(f, ENV).deps);
      assert.match(toOwner(f)[0].text, expected);
    }
  });

  it("no owner address, or the buyer already paid: no alert", async () => {
    const quiet = fakes({});
    await runAct(NO_PROVIDERS, withAlerts(quiet, ENV).deps);
    assert.equal(toOwner(quiet).length, 0);
    const paid = fakes({ profile: OWNER, reverify: [{ outcome: "resolved", stallId: "stall-1", paidReference: "pm_abc" }] });
    await runAct(NO_PROVIDERS, withAlerts(paid, ENV).deps);
    assert.equal(toOwner(paid).length, 0);
  });

  it("tells the owner when an alerted payment is later paid", async () => {
    const f = fakes({ profile: OWNER, stalls: [] });
    const { deps } = withAlerts(f, ENV, {
      followUpStalls: async () => [{ id: "stall-9", provider: "paystack", provider_reference: "pm_xyz", amount: 700000, currency: "NGN", owner_alerted_at: "2026-12-16T10:00:00Z" }],
      wasContacted: async () => true,
    });
    await runAct(NO_PROVIDERS, { ...deps, reverify: async () => ({ outcome: "resolved", stallId: "stall-9", paidReference: "pm_xyz" }) as ReverifyResult });
    const alerts = toOwner(f);
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].subject, "PassMate: ₦7,000 payment completed");
    assert.match(alerts[0].text, /paid after Kemi's message/);
  });

  it("tells the owner about a payment that aged out before Kemi reached it, once, quiet hours or not", async () => {
    const old = stall({ id: "stall-7", provider_reference: "pm_old", stalled_at: "2026-12-09T07:00:00Z" });
    const f = fakes({ profile: OWNER, stalls: [], diagnosis: diag({ reason: "INSUFFICIENT_EVIDENCE" }) });
    const { deps } = withAlerts(f, ENV, { agedOutStalls: async () => [old] });
    const night = { ...deps, now: () => new Date("2026-12-11T23:30:00Z") };
    await runAct(NO_PROVIDERS, night);
    await runAct(NO_PROVIDERS, night);
    const alerts = toOwner(f);
    assert.equal(alerts.length, 1);
    assert.match(alerts[0].text, /passed 48 hours before Kemi could reach them/);
    assert.match(alerts[0].text, /Reference: pm_old/);
    assert.equal(f.inserted.length, 0);
    assert.ok(f.sent.every((e) => e.to === "owner@example.com"));
  });

  it("never reports an aged-out payment that has since been paid, or one outside the product", async () => {
    const paid = fakes({ profile: OWNER, stalls: [] });
    const a = withAlerts(paid, ENV, { agedOutStalls: async () => [stall({ id: "stall-8" })] });
    await runAct(NO_PROVIDERS, { ...a.deps, reverify: async () => ({ outcome: "resolved", stallId: "stall-8", paidReference: "pm_abc" }) as ReverifyResult });
    assert.equal(toOwner(paid).length, 0);

    const other = fakes({ profile: OWNER, stalls: [] });
    const b = withAlerts(other, ENV, { agedOutStalls: async () => [stall({ id: "stall-x", provider_reference: "sc_abc" }), stall({ id: "stall-y", merchant_id: "wingschess" })] });
    await runAct(NO_PROVIDERS, b.deps);
    assert.equal(toOwner(other).length, 0);
  });

  it("sends the weekly digest once, on Monday morning, with no buyer in it", async () => {
    const f = fakes({ profile: OWNER, stalls: [] });
    const weeks = new Set<string>();
    const { deps } = withAlerts(f, ENV, {
      digestStalls: async () => [{ amount: 700000, currency: "NGN", status: "diagnosed", resolved_at: null, reason: "FORGOT", action: null }],
      claimDigest: async (m: string, w: string) => (weeks.has(`${m}:${w}`) ? false : (weeks.add(`${m}:${w}`), true)),
    });
    const monday = { ...deps, now: () => new Date("2026-12-21T08:00:00Z") };
    await runAct(NO_PROVIDERS, monday);
    await runAct(NO_PROVIDERS, monday);
    await runAct(NO_PROVIDERS, { ...deps, now: () => new Date("2026-12-22T08:00:00Z") });
    const digests = toOwner(f).filter((e) => /this week/.test(e.subject));
    assert.equal(digests.length, 1);
    assert.match(digests[0].text, /Unfinished payments: 1 \(₦7,000\)/);
    assert.ok(!digests[0].text.includes("buyer@example.com"));
  });

  it("issue alerts go to the owner once a day, in sending hours only", async () => {
    const f = fakes({ profile: OWNER, stalls: [] });
    const claimed = new Set<string>();
    const facts = { failedSendsLastDay: 3, stalls: [] };
    const { deps } = withAlerts(f, ENV, {
      issueFacts: async () => facts,
      claimIssue: async (m: string, sig: string, d: string) => (claimed.has(`${m}:${sig}:${d}`) ? false : (claimed.add(`${m}:${sig}:${d}`), true)),
    });
    await runAct(NO_PROVIDERS, deps);
    await runAct(NO_PROVIDERS, deps);
    await runAct(NO_PROVIDERS, { ...deps, now: () => new Date("2026-12-11T23:30:00Z") });
    assert.equal(toOwner(f).filter((e) => /emails are failing/.test(e.subject)).length, 1);
  });
});
