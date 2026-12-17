// One-tap "why didn't you finish?": signed per stall, prefetch-safe, shown
// to the owner, and never carrying the buyer.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { unsubscribeToken, verifyWhyToken, whyToken, whyUrls } from "@/lib/contact";
import { digestEmail, summarise } from "@/lib/digest";
import { renderRemedy } from "@/lib/remedies";

const ENV = { OPADA_UNSUBSCRIBE_SECRET: "x".repeat(40), OPADA_PUBLIC_URL: "https://opada.example" };
const ID = "3f2c1a9e-5b7d-4c1e-9a0b-1234567890ab";
const PROFILE = { display_name: "finalyear.ng", sender_name: "finalyear.ng", retry_url: "https://finalyear.ng/billing", retry_note: null };

describe("one-tap why: tokens", () => {
  it("verifies its own token, refuses a forged or tampered one", () => {
    assert.equal(verifyWhyToken(whyToken(ID, ENV), ENV), ID);
    assert.equal(verifyWhyToken(whyToken(ID, { OPADA_UNSUBSCRIBE_SECRET: "y".repeat(40) }), ENV), null);
    assert.equal(verifyWhyToken(whyToken(ID, ENV).replace(/.$/, "A"), ENV), null);
    assert.equal(verifyWhyToken("not-a-token", ENV), null);
    assert.equal(verifyWhyToken(null, ENV), null);
  });
  it("an unsubscribe token is not a why token", () => {
    assert.equal(verifyWhyToken(unsubscribeToken("a".repeat(64), ENV), ENV), null);
  });
  it("links go on the merchant's own domain when it has one, four answers", () => {
    const urls = whyUrls(ID, ENV, "https://finalyear.ng");
    assert.deepEqual(urls.map((u) => u.label), ["Too expensive", "Payment problem", "Just looking", "Something else"]);
    assert.ok(urls.every((u) => u.url.startsWith("https://finalyear.ng/api/v1/feedback?t=")));
    assert.ok(whyUrls(ID, ENV)[0].url.startsWith("https://opada.example/"));
  });
});

describe("one-tap why: the email", () => {
  it("adds the buttons under the main action, and none when not given", () => {
    const why = whyUrls(ID, ENV, "https://finalyear.ng");
    const e = renderRemedy("email_retry_link", PROFILE, { amount: 399900, currency: "NGN" }, "https://finalyear.ng/u", why);
    assert.match(e.text, /Not buying right now\? One tap tells us why:\nToo expensive: https:\/\/finalyear\.ng\/api\/v1\/feedback/);
    assert.ok(e.html.indexOf("Too expensive") > e.html.indexOf(PROFILE.retry_url));
    const plain = renderRemedy("email_retry_link", PROFILE, { amount: 399900, currency: "NGN" }, "https://finalyear.ng/u");
    assert.ok(!plain.text.includes("One tap"));
  });
});

describe("one-tap why: the digest", () => {
  it("shows what buyers said", () => {
    const base = { amount: 399900, currency: "NGN", status: "diagnosed", resolved_at: null, reason: null, action: null };
    const e = digestEmail({ display_name: "finalyear.ng" }, summarise([{ ...base, answer: "price" }, { ...base, answer: "price" }, { ...base, answer: "payment" }]), "x");
    assert.match(e.text, /What buyers told Kemi: Too expensive: 2; Payment problem: 1/);
  });
});
