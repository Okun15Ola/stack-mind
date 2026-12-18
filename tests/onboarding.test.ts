// Self-serve sign-up: validates, then calls the database function that
// creates everything dry-run. App code never writes the Mandate itself.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { newMerchantId, onboardMerchant, OnboardingError, validateOnboarding } from "@/lib/onboarding";

const GOOD = { displayName: "Acme Stores", ownerEmail: "Owner@Acme.ng ", referencePrefix: "acme_", retryUrl: "https://acme.ng/checkout" };

describe("onboarding input", () => {
  it("cleans good input", () => {
    const v = validateOnboarding(GOOD);
    assert.equal(v.ownerEmail, "owner@acme.ng");
    assert.equal(v.timezone, "Africa/Lagos");
  });
  for (const [field, bad] of [
    ["displayName", { displayName: "A" }],
    ["ownerEmail", { ownerEmail: "not-an-email" }],
    ["referencePrefix", { referencePrefix: "x" }],
    ["referencePrefix", { referencePrefix: "has space" }],
    ["retryUrl", { retryUrl: "http://acme.ng/checkout" }],
    ["retryUrl", { retryUrl: "acme.ng" }],
    ["timezone", { timezone: "Mars/Olympus" }],
  ] as const) {
    it(`refuses a bad ${field}`, () => {
      assert.throws(() => validateOnboarding({ ...GOOD, ...bad }), (e: OnboardingError) => e.field === field);
    });
  }
});

describe("merchant ids", () => {
  it("readable and suffixed", () => {
    assert.equal(newMerchantId("Acme Stores!", "3f9a1c"), "acme-stores-3f9a1c");
    assert.equal(newMerchantId("Ọjà Ìbàdàn", "aaaaaa"), "oja-ibadan-aaaaaa");
    assert.equal(newMerchantId("!!!", "abcdef"), "merchant-abcdef");
  });
});

describe("onboardMerchant", () => {
  it("calls the database function with the user and clean input", async () => {
    const calls: Record<string, unknown>[] = [];
    const r = await onboardMerchant("user-1", GOOD, { rpc: async (a) => (calls.push(a), { data: null, error: null }), suffix: () => "000001" });
    assert.equal(r.merchantId, "acme-stores-000001");
    assert.equal(calls[0].p_user_id, "user-1");
    assert.equal(calls[0].p_owner_email, "owner@acme.ng");
  });
  it("retries once on an id collision, then gives up", async () => {
    let n = 0;
    const r = await onboardMerchant("u", GOOD, { rpc: async () => (n++ === 0 ? { data: null, error: { message: "dup", code: "23505" } } : { data: null, error: null }) });
    assert.match(r.merchantId, /^acme-stores-/);
    await assert.rejects(onboardMerchant("u", GOOD, { rpc: async () => ({ data: null, error: { message: "dup", code: "23505" } }) }), OnboardingError);
  });
  it("needs a signed-in user", async () => {
    await assert.rejects(onboardMerchant("", GOOD, { rpc: async () => ({ data: null, error: null }) }), (e: OnboardingError) => e.field === "account");
  });
});

describe("the onboarding function never sets anything live", () => {
  const sql = readFileSync("supabase/migrations/0026_merchant_onboarding.sql", "utf8");
  const fn = sql.slice(sql.indexOf("create function public.onboard_merchant"), sql.indexOf("$$;"));
  it("every live_approved_at it writes is null", () => {
    const rules = fn.slice(fn.indexOf("insert into public.mandate_rules"));
    const rows = rules.slice(0, rules.indexOf(";")).match(/\(p_merchant_id,[^)]*\)/g) ?? [];
    assert.equal(rows.length, 3);
    for (const row of rows) assert.match(row, /,\s*null\)$/);
    assert.doesNotMatch(fn, /live_approved_at\s*=\s*now\(\)|now\(\)\s*\)\s*;?\s*--\s*live/);
    assert.match(fn, /'email_retry_link', null, lower/); // fallback not signed off
    assert.match(fn, /null, null, null, null\);/); // nudges off, not signed off
  });
  it("only the service role can call it", () => {
    assert.match(sql, /revoke all on function public\.onboard_merchant[^;]*from public, anon, authenticated;/);
    assert.match(sql, /grant execute on function public\.onboard_merchant[^;]*to service_role;/);
  });
});
