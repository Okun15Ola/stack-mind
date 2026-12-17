// Bachs (finalyear.ng): a key scoped to Payments → Read, every call through
// bachsRequest and its GET allowlist, stalls as defined in src/lib/bachs.ts,
// and re-verification that never calls an unconfirmed payment unpaid.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { FIRST_HAND_FOR_REASON, FIRST_HAND_TYPES, firstHandEvidence } from "@/lib/first-hand";
import { BACHS_SYSTEM_PROMPT, SYSTEM_PROMPT, systemPromptFor } from "@/lib/diagnosis-model";
import type { StallForCheck } from "@/lib/payment-provider";
import { assertNoPii, buildModelInput, knownIdentifiers } from "@/lib/redact";
import {
  BACHS_ALLOWLIST,
  BachsEndpointBlockedError,
  BachsHttpError,
  BachsKeyRefusedError,
  LATE_FINAL_MS,
  bachsAmountMinor,
  bachsFailureCode,
  bachsPaymentMethod,
  bachsKeyFor,
  bachsProvider,
  bachsRequest,
  bachsShape,
  merchantReference,
  stallFromBachsPayment,
  type BachsPayment,
} from "@/lib/bachs";
import { classifyBachsFailure } from "@/lib/bachs-rules";
import {
  EXPECTED_BACHS_ALLOWLIST,
  allowlistViolations,
  bachsEntrypointViolations,
  bachsGuardViolations,
  firstHandTableViolations,
  readTree,
} from "./guards";

const AUTH = { key: "sk_sandbox_scopedkey123", host: "sandbox-api.bachs.io" };

type Call = { url: URL; init: RequestInit };
let calls: Call[] = [];
let replies: unknown[] = [];
const realFetch = globalThis.fetch;
beforeEach(() => {
  calls = [];
  replies = [];
  globalThis.fetch = (async (url: URL, init: RequestInit) => {
    calls.push({ url: new URL(String(url)), init });
    const body = replies.shift();
    if (body === undefined) throw new Error("unexpected Bachs call");
    if (body instanceof Response) return body;
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const page = (items: BachsPayment[], next: string | null = null) => ({ items, pagination: { next_cursor: next, has_more: next !== null } });

const payment = (over: Partial<BachsPayment> = {}): BachsPayment => ({
  id: "pay_1",
  reference: "ref_abc123",
  status: "failed",
  substatus: "declined",
  amount: "2500.00",
  currency: "NGN",
  customer_email: "student@example.com",
  customer_name: "Ada Student",
  metadata: { reference: "words_9f1c", user_id: "user-123", type: "words" },
  created_at: "2026-12-16T10:00:00Z",
  ...over,
});

const FROM = new Date("2026-12-16T09:00:00Z");
const TO = new Date("2026-12-16T12:00:00Z");

describe("Bachs key", () => {
  it("accepts a sandbox key anywhere, on the sandbox host", () => {
    assert.deepEqual(bachsKeyFor("bachs-poller", { BACHS_FINALYEAR_SECRET_KEY: "sk_sandbox_x" }), { key: "sk_sandbox_x", host: "sandbox-api.bachs.io" });
  });
  it("a live key needs BACHS_LIVE_READ_ONLY=true, and the poller also needs OPADA_DRY_RUN=true", () => {
    const live = { BACHS_FINALYEAR_SECRET_KEY: "sk_live_x" };
    assert.throws(() => bachsKeyFor("act", live), BachsKeyRefusedError);
    assert.deepEqual(bachsKeyFor("act", { ...live, BACHS_LIVE_READ_ONLY: "true" }, () => {}), { key: "sk_live_x", host: "api.bachs.io" });
    assert.throws(() => bachsKeyFor("bachs-poller", { ...live, BACHS_LIVE_READ_ONLY: "true" }), /OPADA_DRY_RUN/);
    assert.deepEqual(bachsKeyFor("bachs-poller", { ...live, BACHS_LIVE_READ_ONLY: "true", OPADA_DRY_RUN: "true" }, () => {}).host, "api.bachs.io");
  });
  it("refuses a missing or foreign key, and never echoes it", () => {
    assert.throws(() => bachsKeyFor("act", {}), /not set/);
    try {
      bachsKeyFor("act", { BACHS_FINALYEAR_SECRET_KEY: "rk_live_secretvalue" });
      assert.fail("accepted");
    } catch (e) {
      assert.ok(e instanceof BachsKeyRefusedError);
      assert.ok(!String((e as Error).message).includes("secretvalue"));
    }
  });
});

describe("bachsRequest", () => {
  it("allows GET /v1/payments only", async () => {
    assert.deepEqual(allowlistViolations(BACHS_ALLOWLIST, EXPECTED_BACHS_ALLOWLIST), []);
    replies.push(page([]));
    await bachsRequest(AUTH, "GET", "/v1/payments", { limit: "100" });
    assert.equal(calls[0].url.href, "https://sandbox-api.bachs.io/v1/payments?limit=100");
    assert.equal(calls[0].init.method, "GET");
    assert.equal(calls[0].init.redirect, "error");
  });
  it("refuses anything else before a request is sent", async () => {
    for (const [method, path] of [
      ["POST", "/v1/payments"],
      ["POST", "/v1/checkout-sessions"],
      ["GET", "/v1/payouts"],
      ["GET", "/v1/payments/../payouts"],
      ["GET", "/v1/payments?status=failed"],
    ]) {
      await assert.rejects(bachsRequest(AUTH, method, path), BachsEndpointBlockedError);
    }
    await assert.rejects(bachsRequest({ key: "k", host: "evil.example.com" }, "GET", "/v1/payments"), BachsEndpointBlockedError);
    assert.equal(calls.length, 0);
  });
  it("an HTTP error keeps the status and code only", async () => {
    replies.push(new Response(JSON.stringify({ detail: "student@example.com not allowed", error_code: "FORBIDDEN" }), { status: 403 }));
    await assert.rejects(bachsRequest(AUTH, "GET", "/v1/payments"), (e: unknown) => {
      assert.ok(e instanceof BachsHttpError);
      assert.match(e.message, /HTTP 403 FORBIDDEN/);
      assert.ok(!e.message.includes("student@example.com"));
      return true;
    });
  });
});

describe("what is a Bachs stall", () => {
  it("a payment that ended unpaid, keyed on finalyear.ng's own reference, amount in kobo", () => {
    const row = stallFromBachsPayment(payment(), FROM, TO)!;
    assert.equal(row.provider, "bachs");
    assert.equal(row.provider_reference, "words_9f1c");
    assert.equal(row.amount, 250000);
    assert.equal(row.currency, "NGN");
    assert.equal(row.error_code, "declined");
    assert.equal(row.customer_identifier, "student@example.com");
    assert.equal(row.gateway_response, null);
  });
  it("both naming schemes in Bachs's docs count: expired, incomplete/abandoned", () => {
    assert.ok(stallFromBachsPayment(payment({ status: "expired", substatus: null }), FROM, TO));
    assert.ok(stallFromBachsPayment(payment({ status: "incomplete", substatus: "abandoned" }), FROM, TO));
  });
  it("paid, still open, underpaid or unknown statuses are not stalls", () => {
    for (const status of ["succeeded", "accepted", "open", "created", "underpaid", "refunded", "weird_new_status", null]) {
      assert.equal(stallFromBachsPayment(payment({ status }), FROM, TO), null, String(status));
    }
  });
  it("no merchant reference (only Bachs's own ids), or no creation time: not a stall", () => {
    assert.equal(stallFromBachsPayment(payment({ metadata: null, reference: "ref_x" }), FROM, TO), null);
    assert.equal(stallFromBachsPayment(payment({ created_at: null, transaction_date: null }), FROM, TO), null);
  });
  it("looks back LATE_FINAL_MS before the window, never past its end", () => {
    const early = new Date(FROM.getTime() - LATE_FINAL_MS + 60_000).toISOString();
    assert.ok(stallFromBachsPayment(payment({ created_at: early }), FROM, TO));
    const tooEarly = new Date(FROM.getTime() - LATE_FINAL_MS - 60_000).toISOString();
    assert.equal(stallFromBachsPayment(payment({ created_at: tooEarly }), FROM, TO), null);
    assert.equal(stallFromBachsPayment(payment({ created_at: "2026-12-16T12:30:00Z" }), FROM, TO), null);
  });
  it("the reason comes from failure_message when substatus is empty (Bachs's live shape)", () => {
    const live = payment({ substatus: null, failure_message: "The payment was declined. Try again or use another payment method.", payment_method: { type: "ngn_card", brand: null, last4: null } });
    assert.equal(stallFromBachsPayment(live, FROM, TO)!.error_code, "declined");
    assert.equal(bachsFailureCode(payment({ substatus: null, failure_message: "Insufficient funds on card." })), "insufficient_funds");
    assert.equal(bachsFailureCode(payment({ substatus: null, failure_message: "Something new happened" })), "Something new happened");
    assert.equal(bachsFailureCode(payment({ substatus: null, failure_message: null })), null);
    assert.equal(bachsPaymentMethod(live), "ngn_card");
    assert.equal(bachsPaymentMethod(payment({ payment_method: null })), null);
  });
  it("amounts: decimal strings only, never guessed", () => {
    assert.equal(bachsAmountMinor("42.00"), 4200);
    assert.equal(bachsAmountMinor("42.5"), 4250);
    assert.equal(bachsAmountMinor("1500"), 150000);
    assert.equal(bachsAmountMinor("4,200.00"), null);
    assert.equal(bachsAmountMinor("abc"), null);
  });
  it("the merchant reference comes from metadata first, never a Bachs id", () => {
    assert.equal(merchantReference(payment()), "words_9f1c");
    assert.equal(merchantReference(payment({ metadata: null, reference: "words_x" })), "words_x");
    assert.equal(merchantReference(payment({ metadata: null, reference: "chk_123" })), null);
  });
  it("the shape log carries status words and field names, never buyer data", () => {
    const shape = JSON.stringify(bachsShape([payment(), payment({ status: "succeeded", substatus: null })]));
    assert.ok(!shape.includes("student@example.com") && !shape.includes("Ada") && !shape.includes("words_9f1c"));
    assert.match(shape, /failed\/declined/);
  });
});

describe("Bachs provider", () => {
  const stall = (over: Partial<StallForCheck> = {}): StallForCheck => ({
    id: "stall-1",
    provider: "bachs",
    provider_reference: "words_9f1c",
    status: "diagnosed",
    amount: 250000,
    currency: "NGN",
    stalled_at: "2026-12-16T10:00:00Z",
    resolved_reference: null,
    ...over,
  });
  const quiet = () => {};

  it("lists every page and keeps the stalls in the window", async () => {
    replies.push(page([payment(), payment({ id: "pay_2", status: "succeeded", metadata: { reference: "words_paid" } })], "c2"));
    replies.push(page([payment({ id: "pay_3", metadata: { reference: "words_other" }, status: "expired" })]));
    const { fetched, stalls } = await bachsProvider(AUTH, quiet).listStalls({ from: FROM, to: TO });
    assert.equal(fetched, 3);
    assert.deepEqual(stalls.map((s) => s.provider_reference), ["words_9f1c", "words_other"]);
    assert.equal(calls[1].url.searchParams.get("cursor"), "c2");
  });
  it("throws rather than return a partial list", async () => {
    replies.push({ nope: true });
    await assert.rejects(bachsProvider(AUTH, quiet).listStalls({ from: FROM, to: TO }), /no items/);
  });
  it("verify: still unpaid", async () => {
    replies.push(page([payment()]));
    const v = await bachsProvider(AUTH, quiet).verify(stall());
    assert.equal(v.paidReference, null);
    assert.equal(v.rawFailureReason, "declined");
  });
  it("verify: paid since on the same reference", async () => {
    replies.push(page([payment({ status: "succeeded" }), payment()]));
    assert.equal((await bachsProvider(AUTH, quiet).verify(stall())).paidReference, "words_9f1c");
  });
  it("verify: came back and paid on a new top-up of the same amount", async () => {
    replies.push(page([payment({ id: "pay_9", status: "succeeded", metadata: { reference: "words_new" }, created_at: "2026-12-16T11:00:00Z" }), payment()]));
    assert.equal((await bachsProvider(AUTH, quiet).verify(stall())).paidReference, "words_new");
  });
  it("verify: a different amount, or an earlier payment, doesn't count", async () => {
    replies.push(page([payment({ id: "pay_9", status: "succeeded", amount: "5000.00", metadata: { reference: "words_new" }, created_at: "2026-12-16T11:00:00Z" }), payment({ id: "pay_8", status: "succeeded", metadata: { reference: "words_old" }, created_at: "2026-12-15T11:00:00Z" }), payment()]));
    assert.equal((await bachsProvider(AUTH, quiet).verify(stall())).paidReference, null);
  });
  it("verify throws (so Kemi doesn't act) when it can't be sure", async () => {
    const p = bachsProvider(AUTH, quiet);
    replies.push(page([]));
    await assert.rejects(p.verify(stall()), /not found/);
    replies.push(page([payment({ status: "open" })]));
    await assert.rejects(p.verify(stall()), /still open/);
    replies.push(page([payment({ status: "mystery" })]));
    await assert.rejects(p.verify(stall()), /unrecognised/);
    replies.push(page([payment({ customer_email: null })]));
    await assert.rejects(p.verify(stall()), /no buyer email/);
  });
});

describe("Bachs diagnosis", () => {
  it("rules: only insufficient_funds names one reason", () => {
    assert.equal(classifyBachsFailure("insufficient_funds")?.reason, "NO_FUNDS_NOW");
    for (const c of ["declined", "timed_out", "abandoned", "expired", "last_attempt_failed", null]) assert.equal(classifyBachsFailure(c), null);
  });
  it("bachs:substatus is first-hand only when the rules matched the same reason", () => {
    assert.deepEqual(firstHandTableViolations(FIRST_HAND_TYPES, FIRST_HAND_FOR_REASON), []);
    assert.deepEqual(firstHandEvidence("NO_FUNDS_NOW", { gatewayRulesReason: null, bachsRulesReason: "NO_FUNDS_NOW", trailEvents: [] }), ["bachs:substatus"]);
    assert.deepEqual(firstHandEvidence("CARD_FAILING", { gatewayRulesReason: null, bachsRulesReason: "NO_FUNDS_NOW", trailEvents: [] }), []);
  });
  it("model input: its own prompt, the substatus, no buyer data", () => {
    const row = stallFromBachsPayment(payment(), FROM, TO)!;
    const stored = { gateway_response: null, amount: row.amount, currency: row.currency, event_type: row.event_type, payload: row.payload };
    const input = buildModelInput(stored, "declined", { kind: "no_ref" }, "bachs");
    assert.equal(input.provider, "bachs");
    assert.equal(input.decline_code, "declined");
    assert.equal(input.amount_minor_units, 250000);
    assert.equal(input.card.available, false);
    const transfer = buildModelInput({ ...stored, payload: { ...(row.payload as object), payment_method: { type: "ngn_bank_transfer" } } }, null, { kind: "no_ref" }, "bachs");
    assert.equal(transfer.payment_channel, "ngn_bank_transfer");
    assert.equal(systemPromptFor(input), BACHS_SYSTEM_PROMPT);
    assert.notEqual(BACHS_SYSTEM_PROMPT, SYSTEM_PROMPT);
    assert.ok(!/Stripe|Paystack/.test(BACHS_SYSTEM_PROMPT));
    const ids = knownIdentifiers({ id: "stall-1", customer_identifier: row.customer_identifier, payload: row.payload });
    assert.ok(ids.includes("Ada Student") && ids.includes("user-123"));
    assertNoPii(input, ids);
    assert.ok(!JSON.stringify(input).includes("student@example.com"));
  });
});

describe("Bachs guards on the real code", () => {
  it("every Bachs call goes through bachsRequest, GET only", () => {
    assert.deepEqual(bachsGuardViolations(readTree("src", "scripts")), []);
  });
  it("each entrypoint asks for the key under its own name", () => {
    assert.deepEqual(bachsEntrypointViolations(readTree("src", "scripts")), []);
  });
  it("finalyear.ng's Mandate starts in dry-run and alerts admin@finalyear.ng", () => {
    const sql = readFileSync(join("supabase", "mandates", "finalyear.sql"), "utf8");
    assert.match(sql, /'words_'/);
    assert.match(sql, /'admin@finalyear\.ng'/);
    assert.doesNotMatch(sql.replace(/^--.*$/gm, ""), /now\(\)/);
    assert.doesNotMatch(sql.replace(/^--.*$/gm, ""), /Opada/i);
  });
});
