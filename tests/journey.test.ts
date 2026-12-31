// Kemi's sign-up nudge: a signed, strict report from the merchant; at most two
// emails per person, only while the merchant still lists them; the same
// opt-outs, cap and live sign-off as payment recovery.
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { describe, it } from "node:test";
import { runAct, type ActStore } from "@/lib/act";
import type { EmitterKeyStore } from "@/lib/behaviour/auth";
import {
  FRESH_MS,
  SECOND_NUDGE_GAP_MS,
  activationEmail,
  creditsEmail,
  creditsStep,
  creditsWording,
  handleJourneyReport,
  nextStep,
  parseJourneyReport,
  type JourneyCandidate,
  type ReportedCandidate,
} from "@/lib/journey";
import type { Mailer, OutgoingEmail } from "@/lib/mailer";
import type { MerchantProfile } from "@/lib/remedies";

const NOW = new Date("2026-12-17T10:00:00Z"); // 11am Lagos
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

const cand = (over: Partial<JourneyCandidate> = {}): JourneyCandidate => ({
  id: "c1", merchant_id: "okunola", subject_ref: "stu_abcdefgh", email: "student@example.com",
  signed_up_at: hoursAgo(5), occurred_at: null, exam_date: null, last_reported_at: hoursAgo(0.5), sends: [], ...over,
});

describe("journey report: strict contract", () => {
  const ok = { kind: "activation", candidates: [{ subject_ref: "stu_abcdefgh", email: " Student@Example.com ", signed_up_at: "2026-12-17T05:00:00Z", exam_date: "2027-01-20" }] };
  it("accepts a well-formed report and normalises the email", () => {
    const r = parseJourneyReport(JSON.stringify(ok));
    assert.ok(r.ok);
    if (r.ok) assert.equal(r.report.candidates[0].email, "student@example.com");
  });
  for (const [label, body] of [
    ["not JSON", "{"],
    ["an unknown top-level field", JSON.stringify({ ...ok, extra: 1 })],
    ["an unknown kind", JSON.stringify({ ...ok, kind: "winback" })],
    ["an unknown candidate field (a name)", JSON.stringify({ kind: "activation", candidates: [{ ...ok.candidates[0], full_name: "Ada" }] })],
    ["a bad email", JSON.stringify({ kind: "activation", candidates: [{ ...ok.candidates[0], email: "nope" }] })],
    ["a ref that's an email", JSON.stringify({ kind: "activation", candidates: [{ ...ok.candidates[0], subject_ref: "a@b.co" }] })],
    ["a bad exam date", JSON.stringify({ kind: "activation", candidates: [{ ...ok.candidates[0], exam_date: "soon" }] })],
    ["too many candidates", JSON.stringify({ kind: "activation", candidates: Array(501).fill(ok.candidates[0]) })],
  ] as const) {
    it(`rejects ${label}, without echoing it`, () => {
      const r = parseJourneyReport(body);
      assert.equal(r.ok, false);
      assert.ok(!JSON.stringify(r).includes("Ada") && !JSON.stringify(r).includes("@b.co"));
    });
  }
});

describe("journey report: signed like the behaviour trail", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw32 = (publicKey.export({ format: "der", type: "spki" }) as Buffer).subarray(12).toString("base64url");
  const keys: EmitterKeyStore = {
    lookup: async (id) => (id === "oek_live_AAAAAAAAAAAAAAAA" ? { key_id: id, merchant_id: "okunola", emitter_name: "passmate", environment: "live", public_keys: [raw32], revoked: false } : null),
  };
  const recorded: { merchant: string; n: ReportedCandidate[] }[] = [];
  const store = { record: async (m: string, _k: string, c: ReportedCandidate[]) => (recorded.push({ merchant: m, n: c }), c.length) };
  const body = JSON.stringify({ kind: "activation", candidates: [{ subject_ref: "stu_abcdefgh", email: "s@example.com", signed_up_at: "2026-12-17T05:00:00Z" }] });
  const headers = (ts: string, sig: string, id = "oek_live_AAAAAAAAAAAAAAAA") => new Headers({ "opada-key-id": id, "opada-timestamp": ts, "opada-signature": `v1=${sig}` });
  const ts = String(Math.floor(NOW.getTime() / 1000));
  const good = sign(null, Buffer.from(`${ts}.${body}`), privateKey).toString("base64url");

  it("records a signed report under the key's own merchant", async () => {
    const r = await handleJourneyReport(headers(ts, good), Buffer.from(body), NOW, { keys, store });
    assert.equal(r.status, 200);
    assert.equal(recorded.at(-1)!.merchant, "okunola");
  });
  it("refuses an unsigned, tampered, stale or unknown-key report before parsing", async () => {
    const tampered = Buffer.from(body.replace("s@example", "x@example"));
    assert.equal((await handleJourneyReport(new Headers(), Buffer.from(body), NOW, { keys, store })).status, 401);
    assert.equal((await handleJourneyReport(headers(ts, good), tampered, NOW, { keys, store })).status, 401);
    assert.equal((await handleJourneyReport(headers(ts, good), Buffer.from(body), new Date(NOW.getTime() + 600_000), { keys, store })).status, 401);
    assert.equal((await handleJourneyReport(headers(ts, good, "oek_live_BBBBBBBBBBBBBBBB"), Buffer.from(body), NOW, { keys, store })).status, 401);
  });
});

describe("who gets which nudge", () => {
  it("step 1 from 3 hours after sign-up, while the merchant still lists them", () => {
    assert.deepEqual(nextStep(cand(), NOW), { step: 1 });
    assert.deepEqual(nextStep(cand({ signed_up_at: hoursAgo(2) }), NOW), { step: null, why: "too_soon" });
    assert.deepEqual(nextStep(cand({ last_reported_at: new Date(NOW.getTime() - FRESH_MS - 60_000).toISOString() }), NOW), { step: null, why: "stale" });
    assert.deepEqual(nextStep(cand({ signed_up_at: hoursAgo(24 * 8) }), NOW), { step: null, why: "too_old" });
  });
  it("step 2 only after the contact-cap window, then never again", () => {
    const s1 = (h: number) => ({ step: 1, status: "sent", created_at: hoursAgo(h) });
    assert.deepEqual(nextStep(cand({ signed_up_at: hoursAgo(80), sends: [s1(60)] }), NOW), { step: null, why: "waiting" });
    assert.deepEqual(nextStep(cand({ signed_up_at: hoursAgo(100), sends: [s1(SECOND_NUDGE_GAP_MS / 3_600_000 + 1)] }), NOW), { step: 2 });
    assert.deepEqual(nextStep(cand({ signed_up_at: hoursAgo(100), sends: [s1(90), { step: 2, status: "sent", created_at: hoursAgo(1) }] }), NOW), { step: null, why: "done" });
    assert.deepEqual(nextStep(cand({ signed_up_at: hoursAgo(100), sends: [{ step: 1, status: "failed", created_at: hoursAgo(90) }] }), NOW), { step: null, why: "done" });
  });
});

describe("nudge emails", () => {
  const P = { display_name: "PassMate", sender_name: "PassMate", activation_url: "https://passmate.ng/app/practice/smart", activation_task: "your first 20 questions, picked from your courses", activation_exam_label: "NMCN exam", timezone: "Africa/Lagos" };
  it("step 1: the one thing to do, one button, an unsubscribe link", () => {
    const e = activationEmail(P, 1, null, NOW, "https://opada.example/u");
    assert.equal(e.subject, "Your PassMate account is ready");
    assert.match(e.text, /The quickest way in: your first 20 questions, picked from your courses\./);
    assert.match(e.text, /Start now: https:\/\/passmate\.ng\/app\/practice\/smart/);
    assert.match(e.text, /Unsubscribe: https:\/\/opada\.example\/u/);
  });
  it("step 2 counts down to the exam when the date is known, and says it's the last", () => {
    const e = activationEmail(P, 2, "2027-01-20", NOW, "https://opada.example/u");
    assert.equal(e.subject, "34 days to your NMCN exam");
    assert.match(e.text, /last email like this/);
    assert.equal(activationEmail(P, 2, null, NOW, "u").subject, "Still want to give PassMate a go?");
    assert.equal(activationEmail(P, 2, "2026-01-01", NOW, "u").subject, "Still want to give PassMate a go?");
  });
});

describe("runAct: sign-up nudges", () => {
  const ENV = { OPADA_ACT_ENABLED: "true", OPADA_UNSUBSCRIBE_SECRET: "s".repeat(40), OPADA_PUBLIC_URL: "https://opada.example" };
  const PROFILE: MerchantProfile = {
    merchant_id: "okunola", display_name: "PassMate", sender_name: "PassMate", reply_to: "hello@passmate.ng", reference_prefix: "pm_",
    retry_url: "https://passmate.ng/app/plans", quiet_end_hour: 8, quiet_start_hour: 20, timezone: "Africa/Lagos",
    activation_url: "https://passmate.ng/app/practice/smart", activation_task: "your first 20 questions", activation_exam_label: "NMCN exam",
  };
  function setup(opts: { profile?: MerchantProfile; candidates?: JourneyCandidate[]; suppressed?: boolean; recent?: number }) {
    const sent: OutgoingEmail[] = [];
    const claims: { step: number; mode: string }[] = [];
    const marks: string[] = [];
    const store: ActStore = {
      loadProfiles: async () => [opts.profile ?? PROFILE],
      loadRules: async () => [],
      candidateStalls: async () => [],
      loadDiagnosis: async () => null,
      isSuppressed: async () => opts.suppressed ?? false,
      recentContacts: async () => opts.recent ?? 0,
      hasAction: async () => false,
      insertAction: async () => "a",
      actionStatus: async () => "pending",
      markAction: async () => {},
      activationCandidates: async () => opts.candidates ?? [cand()],
      claimJourneySend: async (row) => (claims.push({ step: row.step, mode: row.mode }), `send-${claims.length}`),
      markJourneySend: async (_id, status) => void marks.push(status),
    };
    const mailer: Mailer = { send: async (e) => (sent.push(e), { messageId: "m" }) };
    const deps = (env: Record<string, string> = ENV) => ({ store, env, now: () => NOW, log: () => {}, mailer: () => mailer, reverify: async () => { throw new Error("no stalls"); } });
    return { sent, claims, marks, deps };
  }

  it("dry-run unless the owner signed it off AND OPADA_ACT_LIVE", async () => {
    const t = setup({});
    await runAct({}, t.deps({ ...ENV, OPADA_ACT_LIVE: "true" }));
    assert.deepEqual(t.claims, [{ step: 1, mode: "dry_run" }]);
    assert.deepEqual(t.marks, ["skipped"]);
    assert.equal(t.sent.length, 0);
  });
  it("live: sends step 1 through the merchant's own login", async () => {
    const t = setup({ profile: { ...PROFILE, activation_live_approved_at: "2026-12-17T09:00:00Z" } });
    await runAct({}, t.deps({ ...ENV, OPADA_ACT_LIVE: "true" }));
    assert.equal(t.sent.length, 1);
    assert.equal(t.sent[0].to, "student@example.com");
    assert.equal(t.sent[0].merchantId, "okunola");
    assert.deepEqual(t.marks, ["sent"]);
  });
  it("opted out, over the cap, stale, another merchant's, or no activation link: nothing", async () => {
    for (const t of [
      setup({ suppressed: true }),
      setup({ recent: 1 }),
      setup({ candidates: [cand({ last_reported_at: hoursAgo(5) })] }),
      setup({ candidates: [cand({ merchant_id: "finalyear" })] }),
      setup({ profile: { ...PROFILE, activation_url: null } }),
    ]) {
      await runAct({}, t.deps({ ...ENV, OPADA_ACT_LIVE: "true" }));
      assert.equal(t.claims.length, 0);
    }
  });
  it("quiet hours: nothing", async () => {
    const t = setup({});
    await runAct({}, { ...t.deps(), now: () => new Date("2026-12-17T21:30:00Z") });
    assert.equal(t.claims.length, 0);
  });
});

describe("out of credits", () => {
  const wall = (over: Partial<JourneyCandidate> = {}) => cand({ signed_up_at: null, occurred_at: hoursAgo(2), ...over });
  it("the report: occurred_at required for this kind, signed_up_at for sign-ups", () => {
    const ok = { subject_ref: "run_abcdefgh", email: "s@example.com", occurred_at: "2026-12-17T08:00:00Z" };
    assert.ok(parseJourneyReport(JSON.stringify({ kind: "credits_ran_out", candidates: [ok] })).ok);
    assert.equal(parseJourneyReport(JSON.stringify({ kind: "credits_ran_out", candidates: [{ ...ok, occurred_at: undefined }] })).ok, false);
    assert.equal(parseJourneyReport(JSON.stringify({ kind: "activation", candidates: [ok] })).ok, false);
    assert.equal(parseJourneyReport(JSON.stringify({ kind: "credits_ran_out", candidates: [{ ...ok, occurred_at: "yesterday" }] })).ok, false);
  });
  it("the report: an optional offer slug, only on out-of-credits candidates", () => {
    const ok = { subject_ref: "paywall_abcdefgh", email: "s@example.com", occurred_at: "2026-12-17T08:00:00Z" };
    const parsed = parseJourneyReport(JSON.stringify({ kind: "credits_ran_out", candidates: [{ ...ok, offer: "nclex" }] }));
    assert.ok(parsed.ok && parsed.report.candidates[0].offer === "nclex");
    assert.ok(parseJourneyReport(JSON.stringify({ kind: "credits_ran_out", candidates: [{ ...ok, offer: null }] })).ok);
    for (const bad of ["NCLEX", "1nclex", "nclex prep", "", "x".repeat(33), 7, { a: 1 }]) {
      assert.equal(parseJourneyReport(JSON.stringify({ kind: "credits_ran_out", candidates: [{ ...ok, offer: bad }] })).ok, false, `offer ${JSON.stringify(bad)}`);
    }
    const signup = { subject_ref: "signup_abcdefgh", email: "s@example.com", signed_up_at: "2026-12-17T08:00:00Z", offer: "nclex" };
    assert.equal(parseJourneyReport(JSON.stringify({ kind: "activation", candidates: [signup] })).ok, false);
  });
  it("wording per offer: complete entries only, never another offer's words", () => {
    const nclex = { url: "https://passmate.ng/app/plans?product=nclex_3m", subject: "Finish your NCLEX prep", message: "You've used your 20 free NCLEX questions.", button: "Get NCLEX prep" };
    const p = { credits_url: "https://passmate.ng/app/plans", credits_subject: "Unlock PassMate", credits_message: null, credits_button: null, credits_offers: { nclex } };
    assert.deepEqual(creditsWording(p, null), { url: "https://passmate.ng/app/plans", subject: "Unlock PassMate", message: null, button: null });
    assert.deepEqual(creditsWording(p, "nclex"), nclex);
    assert.equal(creditsWording(p, "other"), null);
    assert.equal(creditsWording({ ...p, credits_offers: null }, "nclex"), null);
    assert.equal(creditsWording({ ...p, credits_offers: [nclex] }, "nclex"), null);
    assert.equal(creditsWording({ ...p, credits_offers: { nclex: { ...nclex, url: "http://passmate.ng" } } }, "nclex"), null);
    assert.equal(creditsWording({ ...p, credits_offers: { nclex: { ...nclex, url: "javascript:alert(1)" } } }, "nclex"), null);
    assert.equal(creditsWording({ ...p, credits_offers: { nclex: { ...nclex, message: "short" } } }, "nclex"), null);
    assert.equal(creditsWording({ ...p, credits_offers: { nclex: { ...nclex, button: undefined } } }, "nclex"), null);
    assert.equal(creditsWording({ ...p, credits_url: null }, null), null);
  });
  it("one email, an hour after hitting the wall, within 3 days, while still reported", () => {
    assert.deepEqual(creditsStep(wall(), NOW), { step: 1 });
    assert.deepEqual(creditsStep(wall({ occurred_at: hoursAgo(0.5) }), NOW), { step: null, why: "too_soon" });
    assert.deepEqual(creditsStep(wall({ occurred_at: hoursAgo(80) }), NOW), { step: null, why: "too_old" });
    assert.deepEqual(creditsStep(wall({ last_reported_at: hoursAgo(5) }), NOW), { step: null, why: "stale" });
    assert.deepEqual(creditsStep(wall({ sends: [{ step: 1, status: "sent", created_at: hoursAgo(1) }] }), NOW), { step: null, why: "done" });
  });
  it("the email names the offer and says nothing is lost", () => {
    const e = creditsEmail({ display_name: "finalyear.ng", sender_name: "finalyear.ng", credits_url: "https://finalyear.ng/billing", credits_offer: "10,000 words for ₦3,999" }, "https://finalyear.ng/u");
    assert.equal(e.subject, "Your next chapter is waiting");
    assert.match(e.text, /Top up \(10,000 words for ₦3,999\) and pick up exactly where you left off\. Nothing in your project is lost\./);
    assert.match(e.text, /Top up and continue: https:\/\/finalyear\.ng\/billing/);
  });

  it("uses the merchant's own subject, message and button when set (PassMate)", () => {
    const e = creditsEmail({
      display_name: "PassMate", sender_name: "PassMate", credits_url: "https://passmate.ng/app/plans", credits_offer: null,
      credits_subject: "Unlock the rest of PassMate",
      credits_message: "You tried a part of PassMate that needs the Student plan.\n\nIt's ₦7,000 for 6 months, or ₦2,000 for a month.",
      credits_button: "Get the Student plan",
    }, "https://passmate.ng/u");
    assert.equal(e.subject, "Unlock the rest of PassMate");
    assert.match(e.text, /^Hi,\n\nYou tried a part of PassMate that needs the Student plan\.\n\nIt's ₦7,000 for 6 months, or ₦2,000 for a month\.\n\nGet the Student plan: https:\/\/passmate\.ng\/app\/plans/);
    assert.doesNotMatch(e.text, /chapter|words|Top up/);
    assert.match(e.html, /Get the Student plan<\/a>/);
  });

  it("keeps finalyear.ng's wording when the merchant's own is blank", () => {
    const e = creditsEmail({ display_name: "finalyear.ng", sender_name: "finalyear.ng", credits_url: "https://finalyear.ng/billing", credits_offer: null, credits_subject: " ", credits_message: "", credits_button: null }, "https://finalyear.ng/u");
    assert.equal(e.subject, "Your next chapter is waiting");
    assert.match(e.text, /Top up and continue:/);
  });
});

describe("runAct: out-of-credits nudges", () => {
  const ENV = { OPADA_ACT_ENABLED: "true", OPADA_ACT_LIVE: "true", OPADA_UNSUBSCRIBE_SECRET: "s".repeat(40), OPADA_PUBLIC_URL: "https://opada.example" };
  const PROFILE: MerchantProfile = {
    merchant_id: "finalyear", display_name: "finalyear.ng", sender_name: "finalyear.ng", reply_to: "admin@finalyear.ng", reference_prefix: "words_",
    retry_url: "https://finalyear.ng/billing", quiet_end_hour: 8, quiet_start_hour: 20, timezone: "Africa/Lagos",
    credits_url: "https://finalyear.ng/billing", credits_offer: "10,000 words for ₦3,999",
  };
  function run(profile: MerchantProfile, recent = 0, over: Partial<JourneyCandidate> = {}) {
    const sent: OutgoingEmail[] = [];
    const claims: { mode: string }[] = [];
    const store: ActStore = {
      loadProfiles: async () => [profile], loadRules: async () => [], candidateStalls: async () => [], loadDiagnosis: async () => null,
      isSuppressed: async () => false, recentContacts: async () => recent, hasAction: async () => false, insertAction: async () => "a",
      actionStatus: async () => "pending", markAction: async () => {},
      creditsCandidates: async () => [cand({ merchant_id: "finalyear", signed_up_at: null, occurred_at: hoursAgo(2), ...over })],
      claimJourneySend: async (row) => (claims.push({ mode: row.mode }), "s1"),
      markJourneySend: async () => {},
    };
    const mailer: Mailer = { send: async (e) => (sent.push(e), { messageId: "m" }) };
    return { sent, claims, go: () => runAct({}, { store, env: ENV, now: () => NOW, log: () => {}, mailer: () => mailer, reverify: async () => { throw new Error("x"); } }) };
  }
  it("dry-run until signed off, then live through the merchant's login", async () => {
    const dry = run(PROFILE);
    await dry.go();
    assert.deepEqual(dry.claims, [{ mode: "dry_run" }]);
    assert.equal(dry.sent.length, 0);
    const live = run({ ...PROFILE, credits_live_approved_at: "2026-12-17T09:00:00Z" });
    await live.go();
    assert.equal(live.sent[0].subject, "Your next chapter is waiting");
    assert.equal(live.sent[0].merchantId, "finalyear");
  });
  it("the shared contact cap applies", async () => {
    const capped = run({ ...PROFILE, credits_live_approved_at: "2026-12-17T09:00:00Z" }, 1);
    await capped.go();
    assert.equal(capped.claims.length, 0);
  });
  it("an offer candidate gets that offer's link and words", async () => {
    const offers = { nclex: { url: "https://finalyear.ng/nclex", subject: "Finish your NCLEX prep", message: "You've used your 20 free NCLEX questions.", button: "Get NCLEX prep" } };
    const live = run({ ...PROFILE, credits_live_approved_at: "2026-12-17T09:00:00Z", credits_offers: offers }, 0, { offer: "nclex" });
    await live.go();
    assert.equal(live.sent[0].subject, "Finish your NCLEX prep");
    assert.match(live.sent[0].text, /Get NCLEX prep: https:\/\/finalyear\.ng\/nclex/);
    assert.doesNotMatch(live.sent[0].text, /chapter|words for/);
  });
  it("an offer with no wording is never emailed, not even in dry-run", async () => {
    for (const profile of [PROFILE, { ...PROFILE, credits_live_approved_at: "2026-12-17T09:00:00Z", credits_offers: { other: {} } }]) {
      const r = run(profile, 0, { offer: "nclex" });
      await r.go();
      assert.equal(r.claims.length, 0);
      assert.equal(r.sent.length, 0);
    }
  });
});
