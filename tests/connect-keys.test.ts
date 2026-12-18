// Connect refuses keys that can move money before making any request.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkBachsConnectKey } from "@/lib/bachs";
import { checkPaystackConnectKey, paystackKeyFor } from "@/lib/paystack";
import { checkStripeConnectKey } from "@/lib/stripe";

describe("Connect key checks (no request made for a refused key)", () => {
  it("Paystack: secret keys are refused; only restricted keys", async () => {
    for (const k of ["sk_live_abc", "sk_test_abc"]) {
      const r = await checkPaystackConnectKey(k);
      assert.equal(r.ok, false);
      assert.match(!r.ok ? r.why : "", /can move money/);
    }
    assert.equal((await checkPaystackConnectKey("pk_live_abc")).ok, false);
  });
  it("Stripe: secret keys are refused", async () => {
    const r = await checkStripeConnectKey("sk_live_abc");
    assert.equal(r.ok, false);
    assert.equal((await checkStripeConnectKey("pk_live_abc")).ok, false);
  });
  it("Bachs: only its key formats", async () => {
    assert.equal((await checkBachsConnectKey("rk_live_abc")).ok, false);
  });
});

describe("stored Paystack restricted keys run through the same live checks", () => {
  it("rk_test_ works everywhere; rk_live_ needs the live flags like sk_live_", () => {
    assert.equal(paystackKeyFor("act", { PAYSTACK_SECRET_KEY: "rk_test_x" }, () => {}), "rk_test_x");
    assert.throws(() => paystackKeyFor("act", { PAYSTACK_SECRET_KEY: "rk_live_x" }, () => {}), /PAYSTACK_LIVE_READ_ONLY/);
    assert.equal(paystackKeyFor("act", { PAYSTACK_SECRET_KEY: "rk_live_x", PAYSTACK_LIVE_READ_ONLY: "true" }, () => {}), "rk_live_x");
    assert.throws(() => paystackKeyFor("poller", { PAYSTACK_SECRET_KEY: "rk_live_x", PAYSTACK_LIVE_READ_ONLY: "true" }, () => {}), /OPADA_DRY_RUN/);
  });
});
