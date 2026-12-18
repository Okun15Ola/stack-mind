import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { MERCHANT_ID_PATTERN } from "@/lib/merchant";
import { supabaseAdmin } from "@/lib/supabase-admin";

// Payment-provider keys stored per merchant, encrypted (Phase 2, migration
// 0024). Until now each key lived in a Vercel env var; a merchant connecting
// without Okunola touching Vercel needs them in the database instead.
//
// - AES-256-GCM under OPADA_CREDENTIALS_KEY (32 random bytes, base64), which
//   lives only in Vercel and the operator's .env.local. The database alone
//   decrypts nothing.
// - The merchant id and provider are bound in as associated data, so a row
//   copied onto another merchant or provider fails to decrypt instead of
//   handing one merchant's key to another's run.
// - Only the provider files (paystack.ts, stripe.ts, bachs.ts) may ask for a
//   decrypted key, through storedCredential(), and they pass it straight into
//   their own key checks (paystackKeyFor and friends), which apply exactly
//   as they do to an env key. Only scripts/store-key.ts writes one.
//   `credentialViolations` in tests/guards.ts holds both, with fixtures.
// - A key, decrypted or not, never reaches a log or an error message.
// - No OPADA_CREDENTIALS_KEY: storage is off and every provider reads its env
//   var as before. A stored row that fails to decrypt throws: the entrypoint
//   refuses to start rather than fall back to a different key.

export type CredentialProvider = "paystack" | "stripe" | "bachs";
export const CREDENTIAL_PROVIDERS: readonly CredentialProvider[] = ["paystack", "stripe", "bachs"];

// The result of checking a key a merchant pastes in the console. `why` is
// written for the merchant and never echoes the provider's message.
export type ConnectCheck = { ok: true; live: boolean } | { ok: false; why: string };

export const CREDENTIALS_KEY_VAR = "OPADA_CREDENTIALS_KEY";
const VERSION = "v1";

export class CredentialError extends Error {
  constructor(why: string) {
    super(`credential: ${why}`);
    this.name = "CredentialError";
  }
}

// The master key, or null when storage is off. Wrong length is an error, never
// "off": a typo must not silently fall back to env keys.
export function masterKeyFrom(env: Record<string, string | undefined>): Buffer | null {
  const raw = env[CREDENTIALS_KEY_VAR]?.trim();
  if (!raw) return null;
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) throw new CredentialError(`${CREDENTIALS_KEY_VAR} must be 32 random bytes, base64 (npm run credentials-key)`);
  return key;
}

export function newMasterKey(): string {
  return randomBytes(32).toString("base64");
}

function aad(merchantId: string, provider: CredentialProvider): Buffer {
  if (!MERCHANT_ID_PATTERN.test(merchantId)) throw new CredentialError("invalid merchant id");
  if (!CREDENTIAL_PROVIDERS.includes(provider)) throw new CredentialError("unknown provider");
  return Buffer.from(`opada:${merchantId}:${provider}`, "utf8");
}

export function encryptCredential(secret: string, merchantId: string, provider: CredentialProvider, key: Buffer): string {
  if (!secret) throw new CredentialError("empty key");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(aad(merchantId, provider));
  const ct = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return [VERSION, iv.toString("base64"), cipher.getAuthTag().toString("base64"), ct.toString("base64")].join(".");
}

export function decryptCredential(blob: string, merchantId: string, provider: CredentialProvider, key: Buffer): string {
  const parts = blob.split(".");
  if (parts.length !== 4 || parts[0] !== VERSION) throw new CredentialError("stored key is not in a known format");
  const [, iv, tag, ct] = parts.map((p, i) => (i === 0 ? Buffer.alloc(0) : Buffer.from(p, "base64")));
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(aad(merchantId, provider));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
  } catch {
    // Wrong master key, a tampered row, or a row moved to another merchant.
    throw new CredentialError(`stored ${provider} key for ${merchantId} could not be decrypted`);
  }
}

export interface CredentialStore {
  load(merchantId: string, provider: CredentialProvider): Promise<string | null>;
  merchants?(provider: CredentialProvider): Promise<string[]>;
  hints?(merchantId: string): Promise<{ provider: CredentialProvider; key_hint: string; updated_at: string }[]>;
  save(row: { merchant_id: string; provider: CredentialProvider; ciphertext: string; key_hint: string }): Promise<void>;
}

export function supabaseCredentialStore(): CredentialStore {
  return {
    async load(merchantId, provider) {
      const { data, error } = await supabaseAdmin()
        .from("merchant_credentials")
        .select("ciphertext")
        .eq("merchant_id", merchantId)
        .eq("provider", provider)
        .maybeSingle();
      if (error) throw new CredentialError(`stored key lookup failed (${error.code ?? "db error"})`);
      return (data as { ciphertext: string } | null)?.ciphertext ?? null;
    },
    async merchants(provider) {
      const { data, error } = await supabaseAdmin()
        .from("merchant_credentials")
        .select("merchant_id")
        .eq("provider", provider)
        .order("merchant_id");
      if (error) throw new CredentialError(`stored key list failed (${error.code ?? "db error"})`);
      return ((data ?? []) as { merchant_id: string }[]).map((r) => r.merchant_id);
    },
    async hints(merchantId) {
      const { data, error } = await supabaseAdmin()
        .from("merchant_credentials")
        .select("provider, key_hint, updated_at")
        .eq("merchant_id", merchantId)
        .order("provider");
      if (error) throw new CredentialError(`stored key list failed (${error.code ?? "db error"})`);
      return (data ?? []) as { provider: CredentialProvider; key_hint: string; updated_at: string }[];
    },
    async save(row) {
      const { error } = await supabaseAdmin()
        .from("merchant_credentials")
        .upsert({ ...row, updated_at: new Date().toISOString() }, { onConflict: "merchant_id,provider" });
      if (error) throw new CredentialError(`saving the key failed (${error.code ?? "db error"})`);
    },
  };
}

// The merchant's decrypted key for this provider, or null when storage is off
// or nothing is stored. Called only by the provider files.
export async function storedCredential(
  provider: CredentialProvider,
  merchantId: string,
  deps: { env?: Record<string, string | undefined>; store?: CredentialStore } = {},
): Promise<string | null> {
  const key = masterKeyFrom(deps.env ?? process.env);
  if (!key) return null;
  const blob = await (deps.store ?? supabaseCredentialStore()).load(merchantId, provider);
  if (!blob) return null;
  return decryptCredential(blob, merchantId, provider, key);
}

// Encrypt and store a key. Called only by scripts/store-key.ts.
export async function saveCredential(
  provider: CredentialProvider,
  merchantId: string,
  secret: string,
  deps: { env?: Record<string, string | undefined>; store?: CredentialStore } = {},
): Promise<{ hint: string }> {
  const key = masterKeyFrom(deps.env ?? process.env);
  if (!key) throw new CredentialError(`${CREDENTIALS_KEY_VAR} is not set`);
  const hint = secret.slice(-4);
  await (deps.store ?? supabaseCredentialStore()).save({
    merchant_id: merchantId,
    provider,
    ciphertext: encryptCredential(secret, merchantId, provider, key),
    key_hint: hint,
  });
  return { hint };
}

// Which merchants have a key stored for this provider (no key is decrypted).
// Empty when storage is off. The schedulers poll each of these as well as the
// merchant named by the provider's env flag.
export async function storedMerchants(
  provider: CredentialProvider,
  deps: { env?: Record<string, string | undefined>; store?: CredentialStore } = {},
): Promise<string[]> {
  if (!masterKeyFrom(deps.env ?? process.env)) return [];
  const store = deps.store ?? supabaseCredentialStore();
  return (await store.merchants?.(provider)) ?? [];
}

// The env-named merchant (if any) plus every merchant with a stored key, once each.
export async function connectedMerchants(
  provider: CredentialProvider,
  envMerchant: string | null,
  deps: { env?: Record<string, string | undefined>; store?: CredentialStore } = {},
): Promise<string[]> {
  const out = envMerchant ? [envMerchant] : [];
  for (const m of await storedMerchants(provider, deps)) if (!out.includes(m)) out.push(m);
  return out;
}

// What the console shows: which providers are connected, with the key's last
// 4 characters. Nothing is decrypted.
export async function connectedKeys(merchantId: string, store: CredentialStore = supabaseCredentialStore()) {
  return (await store.hints?.(merchantId)) ?? [];
}
