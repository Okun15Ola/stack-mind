// The PaymentProvider seam: Paystack behind it must behave exactly as the
// code did before the seam, and a stall is never checked against a provider
// it didn't come from.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { RULES_FOR } from "@/lib/diagnose";
import { classifyGatewayResponse } from "@/lib/gateway-rules";
import { PROVIDER_IDS, ProviderMismatchError, providerFor, type PaymentProvider, type StallForCheck } from "@/lib/payment-provider";
import { paystackProvider, stallFromTransaction, type PaystackTransaction } from "@/lib/paystack";

const KEY = "sk_test_providerkey123";

type Call = { url: URL; method: string | undefined };
let calls: Call[] = [];
let replies: unknown[] = [];
const realFetch = globalThis.fetch;
beforeEach(() => {
  calls = [];
  replies = [];
  globalThis.fetch = (async (url: URL, init: RequestInit) => {
    calls.push({ url: new URL(String(url)), method: init.method });
    const data = replies.shift();
    if (data === undefined) throw new Error("unexpected Paystack call");
    return new Response(JSON.stringify({ status: true, data }), { status: 200 });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const STALL: StallForCheck = {
  id: "stall-1",
  provider: "paystack",
  provider_reference: "pm_abc",
  status: "new",
  amount: 300000,
  currency: "NGN",
  stalled_at: "2026-11-02T09:30:00Z",
  resolved_reference: null,
};

const tx = (over: Partial<PaystackTransaction> = {}): PaystackTransaction => ({
  reference: "pm_abc",
  status: "abandoned",
  amount: 300000,
  currency: "NGN",
  gateway_response: "Declined",
  created_at: "2026-11-02T09:30:00Z",
  customer: { id: 7, email: "buyer@example.com" } as PaystackTransaction["customer"],
  ...over,
});

describe("paystackProvider.verify: the same calls and answers as before the seam", () => {
  it("a settled reference is paid on itself, after one verify call", async () => {
    replies.push(tx({ status: "success" }));
    const r = await paystackProvider(KEY).verify(STALL);
    assert.deepEqual(r, { status: "success", paidReference: "pm_abc", rawFailureReason: "Declined" });
    assert.deepEqual(calls.map((c) => `${c.method} ${c.url.pathname}`), ["GET /transaction/verify/pm_abc"]);
  });

  it("an unpaid reference is paid if the same customer paid the same amount and currency since", async () => {
    replies.push(tx(), [
      { reference: "pm_other", status: "success", amount: 1, currency: "NGN" },
      { reference: "pm_retry", status: "success", amount: 300000, currency: "NGN" },
    ]);
    const r = await paystackProvider(KEY).verify(STALL);
    assert.deepEqual(r, { status: "abandoned", paidReference: "pm_retry", rawFailureReason: "Declined" });
    assert.equal(calls[1].url.pathname, "/transaction");
    assert.equal(calls[1].url.searchParams.get("customer"), "7");
    assert.equal(calls[1].url.searchParams.get("status"), "success");
    assert.equal(calls[1].url.searchParams.get("from"), new Date(STALL.stalled_at).toISOString());
    for (const c of calls) assert.equal(c.method, "GET");
  });

  it("open when nothing matches", async () => {
    replies.push(tx(), []);
    const r = await paystackProvider(KEY).verify(STALL);
    assert.deepEqual(r, { status: "abandoned", paidReference: null, rawFailureReason: "Declined" });
  });

  it("refuses when it can't rule out a payment on another reference", async () => {
    replies.push(tx({ customer: { email: "buyer@example.com" } }));
    await assert.rejects(paystackProvider(KEY).verify(STALL), /cannot check for other payments/);
  });
});

describe("paystackProvider.listStalls", () => {
  it("maps with stallFromTransaction, cut off at the window's end, and counts what it fetched", async () => {
    const to = new Date("2026-11-02T11:45:00Z");
    const list = [tx(), tx({ reference: "pm_paid", status: "success" }), tx({ reference: "pm_young", created_at: "2026-11-02T11:50:00Z" })];
    replies.push(list);
    const r = await paystackProvider(KEY).listStalls({ from: new Date("2026-11-01T00:00:00Z"), to });
    assert.equal(r.fetched, 3);
    assert.deepEqual(r.stalls, [stallFromTransaction(list[0], to)]);
    assert.equal(r.stalls[0].provider, "paystack");
    assert.equal(r.stalls[0].provider_reference, "pm_abc");
  });

  it("makes no call for an empty window", async () => {
    const at = new Date("2026-11-02T11:45:00Z");
    assert.deepEqual(await paystackProvider(KEY).listStalls({ from: at, to: at }), { fetched: 0, stalls: [] });
    assert.equal(calls.length, 0);
  });

  it("raw failure reason is gateway_response, verbatim", () => {
    assert.equal(paystackProvider(KEY).rawFailureReason({ gateway_response: "Declined", error_code: "x" }), "Declined");
  });
});

describe("providerFor: a stall is only checked against its own provider", () => {
  const paystack = paystackProvider(KEY);
  it("returns the stall's provider", () => {
    assert.equal(providerFor({ paystack }, { id: "s", provider: "paystack" }), paystack);
  });
  it("refuses an unknown provider", () => {
    assert.throws(() => providerFor({ paystack }, { id: "s", provider: "stripe" }), ProviderMismatchError);
  });
  it("refuses when the run has no provider for the stall", () => {
    assert.throws(() => providerFor({}, { id: "s", provider: "paystack" }), ProviderMismatchError);
  });
  it("refuses a provider registered under another provider's name", () => {
    const impostor = { ...paystack, id: "other" } as unknown as PaymentProvider;
    assert.throws(() => providerFor({ paystack: impostor }, { id: "s", provider: "paystack" }), ProviderMismatchError);
  });
});

describe("diagnosis rules per provider", () => {
  it("every provider has rules, and Paystack's are the gateway rules, unchanged", () => {
    assert.deepEqual(Object.keys(RULES_FOR).sort(), [...PROVIDER_IDS].sort());
    assert.equal(RULES_FOR.paystack.classify, classifyGatewayResponse);
  });
});
