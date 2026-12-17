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
  signed_up_at: hoursAgo(5), exam_date: null, last_reported_at: hoursAgo(0.5), sends: [], ...over,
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
