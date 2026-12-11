// Stripe: a restricted read-only key, every call through stripeRequest and its
// GET allowlist, stalls as defined in src/lib/stripe.ts, and re-verification
// that resolves a buyer who came back and paid.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { firstHandEvidence, FIRST_HAND_TYPES, FIRST_HAND_FOR_REASON } from "@/lib/first-hand";
import { STRIPE_SYSTEM_PROMPT, SYSTEM_PROMPT, systemPromptFor } from "@/lib/diagnosis-model";
import type { StallForCheck } from "@/lib/payment-provider";
import { assertNoPii, buildModelInput, knownIdentifiers } from "@/lib/redact";
import {
  SESSION_SETTLE_MS,
  STRIPE_ALLOWLIST,
  STRIPE_API_VERSION,
  StripeEndpointBlockedError,
  StripeHttpError,
  StripeKeyRefusedError,
  stallFromPaymentIntent,
  stallFromSession,
  stripeKeyFor,
  stripeProvider,
  stripeRequest,
  type StripeCheckoutSession,
  type StripePaymentIntent,
} from "@/lib/stripe";
import { classifyStripeFailure, STRIPE_RULE_CODES } from "@/lib/stripe-rules";
import {
  EXPECTED_STRIPE_ALLOWLIST,
  allowlistViolations,
  firstHandTableViolations,
  provenanceVetoViolations,
  readTree,
  stripeEntrypointViolations,
  stripeGuardViolations,
} from "./guards";

const KEY = "rk_test_readonlykey123";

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
    if (body === undefined) throw new Error("unexpected Stripe call");
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});
const list = <T>(data: T[], has_more = false) => ({ object: "list", data, has_more });

const T0 = 1_796_000_000; // seconds
const session = (over: Partial<StripeCheckoutSession> = {}): StripeCheckoutSession => ({
  id: "cs_test_a1",
  object: "checkout.session",
  status: "expired",
  payment_status: "unpaid",
  mode: "subscription",
  amount_total: 499,
  currency: "usd",
  created: T0,
  customer: null,
  customer_email: "buyer@example.com",
  customer_details: null,
  client_reference_id: "user-uuid-1234",
  metadata: { userId: "user-uuid-1234", plan: "monthly", opada_buyer_ref: "q3V9mT0b2xYkLw8RfA1sZe" },
  ...over,
});
const intent = (over: Partial<StripePaymentIntent> = {}): StripePaymentIntent => ({
  id: "pi_test_b2",
  object: "payment_intent",
  status: "requires_payment_method",
  amount: 499,
  currency: "usd",
  created: T0,
  customer: "cus_test_c3",
  receipt_email: null,
  invoice: null,
  last_payment_error: {
    code: "card_declined",
    decline_code: "insufficient_funds",
    type: "card_error",
    payment_method: { billing_details: { email: "buyer@example.com" } },
  },
  ...over,
});

describe("the Stripe key", () => {
  it("refuses a standard secret key, test or live, whatever else is set", () => {
    for (const k of ["sk_test_abc", "sk_live_abc"]) {
      assert.throws(
        () => stripeKeyFor("stripe-poller", { STRIPE_RESTRICTED_KEY: k, STRIPE_LIVE_READ_ONLY: "true", OPADA_DRY_RUN: "true" }),
        StripeKeyRefusedError,
      );
    }
  });
  it("accepts a restricted test key", () => {
    assert.equal(stripeKeyFor("stripe-poller", { STRIPE_RESTRICTED_KEY: KEY }), KEY);
  });
  it("a live restricted key needs STRIPE_LIVE_READ_ONLY=true, and OPADA_DRY_RUN=true for the poller", () => {
    const live = "rk_live_abc";
    const log = () => {};
    assert.throws(() => stripeKeyFor("stripe-poller", { STRIPE_RESTRICTED_KEY: live }, log), /STRIPE_LIVE_READ_ONLY/);
    assert.throws(() => stripeKeyFor("stripe-poller", { STRIPE_RESTRICTED_KEY: live, STRIPE_LIVE_READ_ONLY: "true" }, log), /OPADA_DRY_RUN/);
    assert.equal(stripeKeyFor("stripe-poller", { STRIPE_RESTRICTED_KEY: live, STRIPE_LIVE_READ_ONLY: "true", OPADA_DRY_RUN: "true" }, log), live);
    assert.equal(stripeKeyFor("act", { STRIPE_RESTRICTED_KEY: live, STRIPE_LIVE_READ_ONLY: "true" }, log), live);
    assert.throws(() => stripeKeyFor("act", { STRIPE_RESTRICTED_KEY: live }, log), /STRIPE_LIVE_READ_ONLY/);
  });
  it("refuses anything that isn't a Stripe restricted key, and never echoes the key", () => {
    try {
      stripeKeyFor("stripe-poller", { STRIPE_RESTRICTED_KEY: "pk_live_secretish" });
      assert.fail("accepted");
    } catch (err) {
      assert.ok(err instanceof StripeKeyRefusedError);
      assert.ok(!String(err.message).includes("secretish"));
    }
  });
});

describe("stripeRequest: GET allowlist", () => {
  it("holds exactly the read endpoints Opada uses, and only GET", () => {
    assert.deepEqual(allowlistViolations(STRIPE_ALLOWLIST, EXPECTED_STRIPE_ALLOWLIST), []);
  });
  it("refuses writes and anything off the list before sending", async () => {
    for (const [method, path] of [
      ["POST", "/v1/checkout/sessions"],
      ["POST", "/v1/refunds"],
      ["DELETE", "/v1/customers/cus_1"],
      ["GET", "/v1/customers/cus_1"],
      ["GET", "/v1/charges"],
      ["GET", "/v1/checkout/sessions/cs_1/line_items"],
      ["GET", "/v1/checkout/sessions/../refunds"],
      ["GET", "/v1/payment_intents?x=1"],
      ["GET", "//evil.example/v1/payment_intents"],
      ["POST", "/v1/payment_intents/pi_1/cancel"],
    ]) {
      await assert.rejects(stripeRequest(KEY, method, path), StripeEndpointBlockedError, `${method} ${path}`);
    }
    assert.equal(calls.length, 0);
  });
  it("sends a GET with the pinned API version, no redirects, to api.stripe.com", async () => {
    replies.push(list([]));
    await stripeRequest(KEY, "GET", "/v1/checkout/sessions", { status: "expired" });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url.host, "api.stripe.com");
    assert.equal(calls[0].init.method, "GET");
    assert.equal(calls[0].init.redirect, "error");
    assert.equal((calls[0].init.headers as Record<string, string>)["Stripe-Version"], STRIPE_API_VERSION);
  });
  it("an HTTP error keeps the status and error type only, never Stripe's message", async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: { type: "invalid_request_error", message: "No such customer: buyer@example.com" } }), {
        status: 400,
      })) as typeof fetch;
    await assert.rejects(stripeRequest(KEY, "GET", "/v1/payment_intents"), (err: unknown) => {
      assert.ok(err instanceof StripeHttpError);
      assert.ok(!err.message.includes("example.com"));
      assert.match(err.message, /invalid_request_error/);
      return true;
    });
  });
});

describe("what is a Stripe stall", () => {
  const cutoff = new Date((T0 + 3600) * 1000);
  it("an expired unpaid Checkout Session", () => {
    const row = stallFromSession(session());
    assert.ok(row);
    assert.equal(row.provider, "stripe");
    assert.equal(row.provider_reference, "cs_test_a1");
    assert.equal(row.currency, "USD");
    assert.equal(row.customer_identifier, "buyer@example.com");
    assert.equal(row.gateway_response, null);
    assert.equal(row.stalled_at, new Date(T0 * 1000).toISOString());
  });
  it("not a complete, open or paid session", () => {
    assert.equal(stallFromSession(session({ status: "complete" })), null);
    assert.equal(stallFromSession(session({ status: "open" })), null);
    assert.equal(stallFromSession(session({ payment_status: "paid" })), null);
  });
  it("a failed PaymentIntent, with Stripe's code", () => {
    const row = stallFromPaymentIntent(intent(), cutoff);
    assert.ok(row);
    assert.equal(row.error_code, "insufficient_funds");
    assert.equal(row.provider_reference, "pi_test_b2");
  });
  it("never a subscription charge (Stripe's own retries and emails cover it)", () => {
    assert.equal(stallFromPaymentIntent(intent({ invoice: "in_1" }), cutoff), null);
  });
  it("not a PaymentIntent with no error, a different status, or one too young", () => {
    assert.equal(stallFromPaymentIntent(intent({ last_payment_error: null }), cutoff), null);
    assert.equal(stallFromPaymentIntent(intent({ status: "succeeded" }), cutoff), null);
    assert.equal(stallFromPaymentIntent(intent({ created: T0 + 7200 }), cutoff), null);
  });
  it("the poller waits out a session's 24-hour life before judging it", () => {
    assert.ok(stripeProvider(KEY).settleDelayMs! >= 24 * 60 * 60_000);
    assert.equal(stripeProvider(KEY).settleDelayMs, SESSION_SETTLE_MS);
  });
});

describe("stripeProvider.listStalls", () => {
  it("lists expired sessions and payment intents in the window, skipping a PaymentIntent a session owns", async () => {
    const from = new Date((T0 - 3600) * 1000);
    const to = new Date((T0 + 3600) * 1000);
    replies.push(
      list([session()]),
      list([intent(), intent({ id: "pi_test_owned" }), intent({ id: "pi_test_sub", invoice: "in_1" })]),
      list([]), // pi_test_b2: no owning session
      list([session({ id: "cs_test_owner" })]), // pi_test_owned: owned
    );
    const r = await stripeProvider(KEY).listStalls({ from, to });
    assert.deepEqual(r.stalls.map((s) => s.provider_reference), ["cs_test_a1", "pi_test_b2"]);
    assert.equal(r.fetched, 4);
    assert.equal(calls[0].url.searchParams.get("status"), "expired");
    assert.equal(calls[0].url.searchParams.get("created[gte]"), String(T0 - 3600));
    assert.equal(calls[0].url.searchParams.get("created[lte]"), String(T0 + 3600));
    assert.equal(calls[2].url.searchParams.get("payment_intent"), "pi_test_b2");
    for (const c of calls) assert.equal(c.init.method, "GET");
  });
  it("pages through has_more", async () => {
    replies.push(list([session({ id: "cs_test_p1" })], true), list([session({ id: "cs_test_p2" })]), list([]));
    const r = await stripeProvider(KEY).listStalls({ from: new Date(0), to: new Date((T0 + 10) * 1000) });
    assert.equal(r.stalls.length, 2);
    assert.equal(calls[1].url.searchParams.get("starting_after"), "cs_test_p1");
  });
});

describe("stripeProvider.verify", () => {
  const stall = (over: Partial<StallForCheck> = {}): StallForCheck => ({
    id: "stall-s",
    provider: "stripe",
    provider_reference: "cs_test_a1",
    status: "new",
    amount: 499,
    currency: "USD",
    stalled_at: new Date(T0 * 1000).toISOString(),
    resolved_reference: null,
    ...over,
  });

  it("a session completed since is paid on itself", async () => {
    replies.push(session({ status: "complete", payment_status: "paid" }));
    assert.deepEqual(await stripeProvider(KEY).verify(stall()), { status: "complete", paidReference: "cs_test_a1", rawFailureReason: null });
  });
  it("an expired session is paid if the same buyer completed a new one since", async () => {
    replies.push(session(), list([session({ id: "cs_test_new", status: "complete" })]));
    const r = await stripeProvider(KEY).verify(stall());
    assert.deepEqual(r, { status: "expired", paidReference: "cs_test_new", rawFailureReason: null });
    assert.equal(calls[1].url.searchParams.get("customer_details[email]"), "buyer@example.com");
    assert.equal(calls[1].url.searchParams.get("status"), "complete");
    assert.equal(calls[1].url.searchParams.get("created[gte]"), String(T0));
  });
  it("filters by customer when the session had one", async () => {
    replies.push(session({ customer: "cus_test_c3" }), list([]));
    const r = await stripeProvider(KEY).verify(stall());
    assert.equal(r.paidReference, null);
    assert.equal(calls[1].url.searchParams.get("customer"), "cus_test_c3");
  });
  it("refuses when it can't rule out a payment elsewhere", async () => {
    replies.push(session({ customer_email: null }));
    await assert.rejects(stripeProvider(KEY).verify(stall()), /cannot check for other payments/);
  });
  it("a PaymentIntent that succeeded (or is processing) is paid", async () => {
    for (const status of ["succeeded", "processing", "requires_capture"]) {
      replies.push(intent({ status }));
      const r = await stripeProvider(KEY).verify(stall({ provider_reference: "pi_test_b2" }));
      assert.equal(r.paidReference, "pi_test_b2", status);
    }
  });
  it("a PaymentIntent is paid if the customer paid the same amount and currency since", async () => {
    replies.push(intent(), list([intent({ id: "pi_test_retry", status: "succeeded" })]));
    const r = await stripeProvider(KEY).verify(stall({ provider_reference: "pi_test_b2" }));
    assert.deepEqual(r, { status: "requires_payment_method", paidReference: "pi_test_retry", rawFailureReason: "insufficient_funds" });
  });
  it("refuses a reference that is neither", async () => {
    await assert.rejects(stripeProvider(KEY).verify(stall({ provider_reference: "ch_1" })), /not a Checkout Session or PaymentIntent/);
  });
});

describe("Stripe rules: unambiguous codes only", () => {
  for (const [code, reason] of [
    ["insufficient_funds", "NO_FUNDS_NOW"],
    ["card_velocity_exceeded", "NO_FUNDS_NOW"],
    ["expired_card", "CARD_FAILING"],
    ["incorrect_cvc", "CARD_FAILING"],
    ["lost_card", "CARD_FAILING"],
    ["stolen_card", "CARD_FAILING"],
    ["card_not_supported", "CARD_FAILING"],
    ["processing_error", "PROVIDER_DOWN"],
    ["issuer_not_available", "PROVIDER_DOWN"],
    [" Insufficient_Funds ", "NO_FUNDS_NOW"],
  ] as const) {
    it(`${code.trim()} -> ${reason}`, () => assert.equal(classifyStripeFailure(code)?.reason, reason));
  }
  for (const code of [
    "generic_decline",
    "card_declined",
    "do_not_honor",
    "call_issuer",
    "fraudulent",
    "try_again_later",
    "authentication_required",
    "insufficient funds", // text, not a code
    "",
    null,
  ]) {
    it(`${JSON.stringify(code)} goes to the model`, () => assert.equal(classifyStripeFailure(code), null));
  }
  it("no code is listed under two reasons", () => {
    assert.equal(new Set(STRIPE_RULE_CODES).size, STRIPE_RULE_CODES.length);
  });
});

describe("first-hand: a Stripe code counts only when the Stripe rules matched", () => {
  it("rules match -> first-hand for that reason", () => {
    assert.deepEqual(firstHandEvidence("NO_FUNDS_NOW", { gatewayRulesReason: null, stripeRulesReason: "NO_FUNDS_NOW", trailEvents: [] }), [
      "stripe:decline_code",
    ]);
  });
  it("a model-assigned reason never counts the code", () => {
    assert.deepEqual(firstHandEvidence("CARD_FAILING", { gatewayRulesReason: null, stripeRulesReason: null, trailEvents: [] }), []);
  });
  it("a rules match for another reason doesn't count", () => {
    assert.deepEqual(firstHandEvidence("CARD_FAILING", { gatewayRulesReason: null, stripeRulesReason: "NO_FUNDS_NOW", trailEvents: [] }), []);
  });
  it("the table still passes its guard", () => {
    assert.deepEqual(firstHandTableViolations(FIRST_HAND_TYPES, FIRST_HAND_FOR_REASON), []);
  });
  it("the database check lists exactly the first-hand types", () => {
    const dir = join("supabase", "migrations");
    const latest = readdirSync(dir)
      .filter((f) => f.endsWith(".sql"))
      .sort()
      .map((f) => readFileSync(join(dir, f), "utf8"))
      .filter((t) => t.includes("diagnoses_first_hand_evidence_check check"))
      .pop()!;
    const listed = [...latest.slice(latest.lastIndexOf("first_hand_evidence <@ array[")).matchAll(/'([a-z_]+:[a-z_]+)'/g)].map((m) => m[1]);
    assert.deepEqual(listed.sort(), [...FIRST_HAND_TYPES].sort());
  });
});

describe("Stripe model input", () => {
  const row = (payload: unknown) => ({
    id: "stall-s",
    gateway_response: null,
    amount: 499,
    currency: "USD",
    event_type: "checkout.session.expired",
    customer_identifier: "buyer@example.com",
    payload,
  });

  it("carries no buyer identity, and passes the PII gate", () => {
    const r = row(session({ customer_details: { email: "buyer@example.com" } }));
    const input = buildModelInput(r, null, { kind: "no_ref" }, "stripe");
    assert.equal(input.provider, "stripe");
    assert.equal(input.gateway_response, null);
    const text = JSON.stringify(input);
    for (const secret of ["example.com", "user-uuid-1234", "cs_test_a1", "q3V9mT0b2xYkLw8RfA1sZe"]) assert.ok(!text.includes(secret), secret);
    assert.doesNotThrow(() => assertNoPii(input, knownIdentifiers(r)));
  });
  it("knows a Stripe payload's identifiers, for the gate", () => {
    const ids = knownIdentifiers(row(intent({ receipt_email: "r@example.com" })));
    for (const v of ["buyer@example.com", "r@example.com", "cus_test_c3", "pi_test_b2"]) assert.ok(ids.includes(v), v);
    const sids = knownIdentifiers(row(session()));
    for (const v of ["buyer@example.com", "user-uuid-1234", "cs_test_a1"]) assert.ok(sids.includes(v), v);
  });
  it("a PaymentIntent's code and card facts reach the model; an expired session's card is a gap", () => {
    const pi = intent();
    (pi.last_payment_error!.payment_method as Record<string, unknown>).card = { brand: "visa", country: "US", funding: "credit", last4: "4242" };
    const input = buildModelInput(row(pi), "generic_decline", { kind: "no_ref" }, "stripe");
    assert.equal(input.decline_code, "generic_decline");
    assert.deepEqual(input.card, { available: true, type: "credit", brand: "visa", bank: null, country_code: "US" });
    assert.ok(!JSON.stringify(input).includes("4242"));
    assert.equal(buildModelInput(row(session()), null, { kind: "no_ref" }, "stripe").card.available, false);
  });
  it("Stripe gets its own prompt; Paystack's is untouched", () => {
    const paystack = buildModelInput(row({ reference: "pm_1", gateway_response: "Declined" }), "Declined");
    assert.equal("provider" in paystack, false);
    assert.equal("decline_code" in paystack, false);
    assert.equal(systemPromptFor(paystack), SYSTEM_PROMPT);
    assert.equal(systemPromptFor(buildModelInput(row(session()), null, { kind: "no_ref" }, "stripe")), STRIPE_SYSTEM_PROMPT);
    assert.ok(!/paystack/i.test(STRIPE_SYSTEM_PROMPT));
    assert.deepEqual(provenanceVetoViolations({ STRIPE_SYSTEM_PROMPT }), []);
  });
});

describe("Stripe guards on the real tree", () => {
  it("every Stripe call goes through stripeRequest, GET only, and the key is read only in stripe.ts", () => {
    assert.deepEqual(stripeGuardViolations(readTree("src", "scripts")), []);
  });
  it("only the named entrypoints ask for the Stripe key, each under its own name", () => {
    assert.deepEqual(stripeEntrypointViolations(readTree("src", "scripts")), []);
  });
});
