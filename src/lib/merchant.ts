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

export function paystackMerchantId(env: Record<string, string | undefined> = process.env): string {
  const id = env[PAYSTACK_MERCHANT_FLAG]?.trim();
  if (!id) throw new MerchantIdError(PAYSTACK_MERCHANT_FLAG, "is not set (the merchant id registered in public.merchants)");
  if (!MERCHANT_ID_PATTERN.test(id)) throw new MerchantIdError(PAYSTACK_MERCHANT_FLAG, "is not a valid merchant id");
  return id;
}
