// Who a buyer email is from: the merchant's own identity, or Paywaken's
// sending domain as "<merchant> via Paywaken" with replies to the merchant.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buyerSender } from "@/lib/act";

const base = { sender_name: "finalyear.ng", mail_from: "admin@finalyear.ng" };

describe("buyerSender", () => {
  it("own (or unset): the merchant's name and From, as before", () => {
    assert.deepEqual(buyerSender({ ...base, send_via: "own" }, {}), { fromName: "finalyear.ng", fromAddress: "admin@finalyear.ng", via: "merchant" });
    assert.deepEqual(buyerSender({ ...base, send_via: null }, {}), { fromName: "finalyear.ng", fromAddress: "admin@finalyear.ng", via: "merchant" });
  });
  it("platform: '<merchant> via Paywaken', never the merchant's own From", () => {
    assert.deepEqual(buyerSender({ ...base, send_via: "platform" }, {}), { fromName: "finalyear.ng via Paywaken", fromAddress: null, via: "platform" });
  });
  it("the platform name can be changed without code", () => {
    assert.equal(buyerSender({ ...base, send_via: "platform" }, { OPADA_PLATFORM_NAME: "Kemi" }).fromName, "finalyear.ng via Kemi");
  });
});
