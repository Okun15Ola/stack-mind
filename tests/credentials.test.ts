// Stored merchant keys: encrypted per merchant and provider, fed into each
// provider's own key checks, and only the provider files may ask for them.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { describe, it } from "node:test";
import {
  CredentialError,
  decryptCredential,
  encryptCredential,
  masterKeyFrom,
  saveCredential,
  storedCredential,
  connectedMerchants,
  type CredentialStore,
} from "@/lib/credentials";
import { pollerIdFor } from "@/lib/poller";
import { bachsEnvFor, bachsKeyFor } from "@/lib/bachs";
import { paystackEnvFor, paystackKeyFor } from "@/lib/paystack";
import { stripeEnvFor, stripeKeyFor } from "@/lib/stripe";
import { credentialViolations, readTree } from "./guards";

const MASTER = randomBytes(32);
const ENV = { OPADA_CREDENTIALS_KEY: MASTER.toString("base64") };

function memoryStore(): CredentialStore & { rows: Map<string, { ciphertext: string; key_hint: string }> } {
  const rows = new Map<string, { ciphertext: string; key_hint: string }>();
  return {
    rows,
    async load(m, p) {
      return rows.get(`${m}:${p}`)?.ciphertext ?? null;
    },
    async save(r) {
      rows.set(`${r.merchant_id}:${r.provider}`, { ciphertext: r.ciphertext, key_hint: r.key_hint });
    },
  };
}

describe("stored merchant keys", () => {
  it("round-trips, and the stored text holds no part of the key", () => {
    const blob = encryptCredential("sk_test_abc123secret", "okunola", "paystack", MASTER);
    assert.ok(!blob.includes("abc123"));
    assert.equal(decryptCredential(blob, "okunola", "paystack", MASTER), "sk_test_abc123secret");
  });

  it("a row moved to another merchant or provider does not decrypt", () => {
    const blob = encryptCredential("sk_live_x1", "finalyear", "bachs", MASTER);
    assert.throws(() => decryptCredential(blob, "okunola", "bachs", MASTER), CredentialError);
    assert.throws(() => decryptCredential(blob, "finalyear", "paystack", MASTER), CredentialError);
  });

  it("the wrong master key or a tampered row does not decrypt, and the error carries no key", () => {
    const blob = encryptCredential("sk_live_topsecret", "finalyear", "bachs", MASTER);
    assert.throws(() => decryptCredential(blob, "finalyear", "bachs", randomBytes(32)), (e: Error) => !/topsecret/.test(e.message));
    const parts = blob.split(".");
    parts[3] = Buffer.from("tampered").toString("base64");
    assert.throws(() => decryptCredential(parts.join("."), "finalyear", "bachs", MASTER), CredentialError);
  });

  it("no master key means storage is off; a malformed one is an error, not off", async () => {
    assert.equal(masterKeyFrom({}), null);
    assert.throws(() => masterKeyFrom({ OPADA_CREDENTIALS_KEY: "short" }), CredentialError);
    const store = memoryStore();
    assert.equal(await storedCredential("paystack", "okunola", { env: {}, store }), null);
  });

  it("save then load gives the key back; only the last 4 characters are kept in the clear", async () => {
    const store = memoryStore();
    const { hint } = await saveCredential("bachs", "finalyear", "sk_live_abcd9876", { env: ENV, store });
    assert.equal(hint, "9876");
    assert.equal(store.rows.get("finalyear:bachs")?.key_hint, "9876");
    assert.equal(await storedCredential("bachs", "finalyear", { env: ENV, store }), "sk_live_abcd9876");
    assert.equal(await storedCredential("bachs", "okunola", { env: ENV, store }), null);
  });
});

describe("providers read a stored key through their own checks", () => {
  const load = (value: string | null) => async () => value;

  it("Paystack: a stored live key still needs PAYSTACK_LIVE_READ_ONLY", async () => {
    const env = await paystackEnvFor("okunola", { PAYSTACK_SECRET_KEY: "sk_test_env" }, load("sk_live_stored"));
    assert.throws(() => paystackKeyFor("act", env, () => {}), /PAYSTACK_LIVE_READ_ONLY/);
    const ok = await paystackEnvFor("okunola", { PAYSTACK_LIVE_READ_ONLY: "true" }, load("sk_live_stored"));
    assert.equal(paystackKeyFor("act", ok, () => {}), "sk_live_stored");
  });

  it("Paystack: nothing stored falls back to the env key, for the merchant it belongs to only", async () => {
    const base = { PAYSTACK_SECRET_KEY: "sk_test_env", PAYSTACK_MERCHANT_ID: "okunola" };
    const own = await paystackEnvFor("okunola", base, load(null));
    assert.equal(paystackKeyFor("act", own, () => {}), "sk_test_env");
    const other = await paystackEnvFor("shopx", base, load(null));
    assert.throws(() => paystackKeyFor("act", other, () => {}), /not set/);
  });

  it("Stripe and Bachs: another merchant never borrows the env key", async () => {
    const s = await stripeEnvFor("otherco", { STRIPE_RESTRICTED_KEY: "rk_test_env", STRIPE_MERCHANT_ID: "wingschess" }, load(null));
    assert.throws(() => stripeKeyFor("act", s, () => {}), /not set/);
    const b = await bachsEnvFor("otherco", { BACHS_FINALYEAR_SECRET_KEY: "sk_sandbox_env", BACHS_MERCHANT_ID: "finalyear" }, load(null));
    assert.throws(() => bachsKeyFor("act", b, () => {}), /not set/);
  });

  it("Stripe: a stored standard secret key is refused like an env one", async () => {
    const env = await stripeEnvFor("wingschess", {}, load("sk_live_notrestricted"));
    assert.throws(() => stripeKeyFor("act", env, () => {}));
  });

  it("Bachs: a stored live key still needs BACHS_LIVE_READ_ONLY", async () => {
    const env = await bachsEnvFor("finalyear", {}, load("sk_live_stored"));
    assert.throws(() => bachsKeyFor("act", env, () => {}), /BACHS_LIVE_READ_ONLY/);
  });

  it("a stored key that fails to decrypt stops the entrypoint", async () => {
    const broken = async () => {
      throw new CredentialError("stored bachs key for finalyear could not be decrypted");
    };
    await assert.rejects(bachsEnvFor("finalyear", {}, broken), CredentialError);
  });
});

describe("credentials guard on the real tree", () => {
  it("only the provider files ask for a stored key; only credentials.ts decrypts", () => {
    assert.deepEqual(credentialViolations(readTree("src", "scripts")), []);
  });
});

describe("connected merchants", () => {
  it("the env merchant first, then each stored merchant once; none stored when storage is off", async () => {
    const store: CredentialStore = { load: async () => null, save: async () => {}, merchants: async () => ["finalyear", "shopx"] };
    assert.deepEqual(await connectedMerchants("bachs", "finalyear", { env: ENV, store }), ["finalyear", "shopx"]);
    assert.deepEqual(await connectedMerchants("bachs", null, { env: ENV, store }), ["finalyear", "shopx"]);
    assert.deepEqual(await connectedMerchants("bachs", "finalyear", { env: {}, store }), ["finalyear"]);
  });

  it("each merchant has its own cursor; the env merchant keeps the original one", () => {
    const p = { pollerId: "bachs_payments" };
    assert.equal(pollerIdFor(p, "finalyear", "finalyear"), "bachs_payments");
    assert.equal(pollerIdFor(p, "shopx", "finalyear"), "bachs_payments:shopx");
    assert.equal(pollerIdFor(p, "shopx", null), "bachs_payments:shopx");
  });
});
