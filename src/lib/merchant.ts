// Which merchant a provider account's stalls belong to.
//
// Every stall carries a merchant_id (migration 0009). The Paystack account
// belongs to one merchant, named by PAYSTACK_MERCHANT_ID: the id registered
// in public.merchants (0009 prints it). A typo can't file stalls under a
// merchant that doesn't exist: stalls.merchant_id references merchants, so
// the first insert fails.
//
// Like the Paystack key, each entrypoint that writes stalls reads this once
// at startup and passes it down; library code never reads it.

export const PAYSTACK_MERCHANT_FLAG = "PAYSTACK_MERCHANT_ID";

// Same shape as the database check on public.merchants.id.
export const MERCHANT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export class MerchantIdError extends Error {
  constructor(name: string, why: string) {
    super(`${name} ${why}`);
    this.name = "MerchantIdError";
  }
}

// The Stripe account likewise belongs to one merchant (Wings Chess).
export const STRIPE_MERCHANT_FLAG = "STRIPE_MERCHANT_ID";

function merchantIdFrom(flag: string, env: Record<string, string | undefined>): string {
  const id = env[flag]?.trim();
  if (!id) throw new MerchantIdError(flag, "is not set (the merchant id registered in public.merchants)");
  if (!MERCHANT_ID_PATTERN.test(id)) throw new MerchantIdError(flag, "is not a valid merchant id");
  return id;
}

export function paystackMerchantId(env: Record<string, string | undefined> = process.env): string {
  return merchantIdFrom(PAYSTACK_MERCHANT_FLAG, env);
}

export function stripeMerchantId(env: Record<string, string | undefined> = process.env): string {
  return merchantIdFrom(STRIPE_MERCHANT_FLAG, env);
}

// The Bachs account belongs to one merchant (finalyear.ng).
export const BACHS_MERCHANT_FLAG = "BACHS_MERCHANT_ID";

export function bachsMerchantId(env: Record<string, string | undefined> = process.env): string {
  return merchantIdFrom(BACHS_MERCHANT_FLAG, env);
}

// The merchant an env key belongs to, or null when that flag is unset. Invalid
// is an error. Used where a merchant without an env key is normal (it may have
// a stored key instead, src/lib/credentials.ts).
export function envMerchantId(flag: string, env: Record<string, string | undefined> = process.env): string | null {
  if (!env[flag]?.trim()) return null;
  return merchantIdFrom(flag, env);
}
