import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { describe, it } from "node:test";
import { cloudApiSender, consentedWhatsApp, phoneHash, stopRequests, verifyMetaSignature, whatsAppRemedy } from "@/lib/whatsapp";
import { readTree, whatsAppGraphViolations } from "./guards";

describe("whatsapp consent", () => {
  it("needs a Nigerian E.164 number and an accepted consent version", () => {
    assert.equal(consentedWhatsApp("+2348031234567", "wa-payment-help-v1"), "+2348031234567");
    assert.equal(consentedWhatsApp("+2348031234567", undefined), null);
    assert.equal(consentedWhatsApp("+2348031234567", "yes"), null);
    assert.equal(consentedWhatsApp("08031234567", "wa-payment-help-v1"), null);
    assert.equal(consentedWhatsApp("+447700900123", "wa-payment-help-v1"), null);
    assert.equal(consentedWhatsApp(null, null), null);
  });
});

describe("whatsapp templates", () => {
  const profile = { whatsapp_template_retry_link: "pm_finish_payment", whatsapp_template_transfer_option: null, whatsapp_language: null };
  it("uses the merchant's template with the amount as {{1}}", () => {
    assert.deepEqual(whatsAppRemedy("email_retry_link", profile, { amount: 700000, currency: "NGN" }), {
      template: "pm_finish_payment",
      language: "en",
      params: ["₦7,000"],
    });
  });
  it("no template for the remedy, or no amount: no WhatsApp", () => {
    assert.equal(whatsAppRemedy("email_transfer_option", profile, { amount: 700000, currency: "NGN" }), null);
    assert.equal(whatsAppRemedy("email_retry_link", profile, { amount: null, currency: "NGN" }), null);
  });
});

describe("cloud api sender", () => {
  it("refuses to start without its settings", () => {
    assert.throws(() => cloudApiSender({}), /OPADA_WA_PHONE_NUMBER_ID/);
    assert.throws(() => cloudApiSender({ OPADA_WA_PHONE_NUMBER_ID: "abc", OPADA_WA_TOKEN: "t" }), /OPADA_WA_PHONE_NUMBER_ID/);
  });
  it("sends a template and returns the message id", async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    const fake = (async (url: string, init: RequestInit) => {
      seen = { url, init };
      return new Response(JSON.stringify({ messages: [{ id: "wamid.1" }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const r = await cloudApiSender({ OPADA_WA_PHONE_NUMBER_ID: "123456789", OPADA_WA_TOKEN: "tok" }, fake).send("+2348031234567", {
      template: "pm_finish_payment",
      language: "en",
      params: ["₦7,000"],
    });
    assert.deepEqual(r, { messageId: "wamid.1" });
    assert.equal(seen!.url, "https://graph.facebook.com/v21.0/123456789/messages");
    const body = JSON.parse(String(seen!.init.body));
    assert.equal(body.type, "template");
    assert.equal(body.template.name, "pm_finish_payment");
    assert.deepEqual(body.template.components[0].parameters, [{ type: "text", text: "₦7,000" }]);
  });
  it("errors carry Meta's code, never the number", async () => {
    const fake = (async () => new Response(JSON.stringify({ error: { code: 131026, message: "+2348031234567 undeliverable" } }), { status: 400 })) as unknown as typeof fetch;
    await assert.rejects(
      cloudApiSender({ OPADA_WA_PHONE_NUMBER_ID: "123456789", OPADA_WA_TOKEN: "tok" }, fake).send("+2348031234567", { template: "t", language: "en", params: ["x"] }),
      (err: Error) => err.message === "whatsapp send failed (131026)",
    );
  });
});

describe("whatsapp webhook helpers", () => {
  it("verifies Meta's signature and rejects a tampered body", () => {
    const body = Buffer.from('{"entry":[]}');
    const sig = `sha256=${createHmac("sha256", "secret").update(body).digest("hex")}`;
    assert.equal(verifyMetaSignature(body, sig, "secret"), true);
    assert.equal(verifyMetaSignature(Buffer.from('{"entry":[1]}'), sig, "secret"), false);
    assert.equal(verifyMetaSignature(body, sig, undefined), false);
    assert.equal(verifyMetaSignature(body, null, "secret"), false);
  });
  it("finds STOP replies by text or button, and ignores everything else", () => {
    const msg = (m: Record<string, unknown>) => ({ entry: [{ changes: [{ value: { messages: [m] } }] }] });
    assert.deepEqual(stopRequests(msg({ from: "2348031234567", text: { body: "STOP" } })), ["+2348031234567"]);
    assert.deepEqual(stopRequests(msg({ from: "2348031234567", text: { body: " opt out! " } })), ["+2348031234567"]);
    assert.deepEqual(stopRequests(msg({ from: "2348031234567", button: { payload: "Stop", text: "Stop messages" } })), ["+2348031234567"]);
    assert.deepEqual(stopRequests(msg({ from: "2348031234567", text: { body: "please don't stop the discount" } })), []);
    assert.deepEqual(stopRequests(msg({ from: "not-a-number", text: { body: "STOP" } })), []);
    assert.deepEqual(stopRequests({ nonsense: true }), []);
    assert.deepEqual(stopRequests(null), []);
  });
  it("hashes numbers the same way the act stage does", () => {
    assert.match(phoneHash("+2348031234567"), /^[0-9a-f]{64}$/);
  });
  it("only whatsapp.ts reaches the Graph API", () => {
    assert.deepEqual(whatsAppGraphViolations(readTree("src", "scripts")), []);
  });
});
