import { randomBytes } from "node:crypto";
import { MERCHANT_ID_PATTERN } from "@/lib/merchant";
import { supabaseAdmin } from "@/lib/supabase-admin";

// Self-serve sign-up (Phase 3a, migration 0026). A signed-in user creates a
// merchant: the database function onboard_merchant() writes the merchant, its
// profile and its default rules in one transaction, always dry-run, nudges
// off, sending via the platform. This module only validates and calls it:
// app code never writes the Mandate tables directly (mandateWriteViolations),
// and nothing here can set anything live.

export type OnboardingInput = {
  displayName: string;
  ownerEmail: string;
  referencePrefix: string;
  retryUrl: string;
  timezone?: string;
};

export class OnboardingError extends Error {
  constructor(
    readonly field: keyof OnboardingInput | "account",
    why: string,
  ) {
    super(why);
    this.name = "OnboardingError";
  }
}

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const PREFIX = /^[A-Za-z0-9_-]{2,32}$/;

export function validateOnboarding(input: OnboardingInput): Required<OnboardingInput> {
  const displayName = input.displayName?.trim() ?? "";
  if (displayName.length < 2 || displayName.length > 60) throw new OnboardingError("displayName", "Use 2 to 60 characters for the business name.");
  const ownerEmail = input.ownerEmail?.trim().toLowerCase() ?? "";
  if (!EMAIL.test(ownerEmail)) throw new OnboardingError("ownerEmail", "That email address doesn't look right.");
  const referencePrefix = input.referencePrefix?.trim() ?? "";
  if (!PREFIX.test(referencePrefix)) {
    throw new OnboardingError("referencePrefix", "The reference prefix is 2 to 32 letters, numbers, - or _ (for example pm_ or order-).");
  }
  const retryUrl = input.retryUrl?.trim() ?? "";
  let parsed: URL;
  try {
    parsed = new URL(retryUrl);
  } catch {
    throw new OnboardingError("retryUrl", "Enter the full link to your checkout or pricing page.");
  }
  if (parsed.protocol !== "https:") throw new OnboardingError("retryUrl", "The checkout link must start with https://");
  const timezone = input.timezone?.trim() || "Africa/Lagos";
  try {
    new Intl.DateTimeFormat("en", { timeZone: timezone });
  } catch {
    throw new OnboardingError("timezone", "Unknown timezone.");
  }
  return { displayName, ownerEmail, referencePrefix, retryUrl: parsed.toString(), timezone };
}

// A readable, unguessable id: "acme-stores-3f9a1c".
export function newMerchantId(displayName: string, suffix = randomBytes(3).toString("hex")): string {
  const slug = displayName
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  const id = `${slug || "merchant"}-${suffix}`;
  if (!MERCHANT_ID_PATTERN.test(id)) throw new OnboardingError("displayName", "Couldn't make an id from that name.");
  return id;
}

export type OnboardingRpc = (args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string; code?: string } | null }>;

export async function onboardMerchant(
  userId: string,
  input: OnboardingInput,
  deps: { rpc?: OnboardingRpc; suffix?: () => string } = {},
): Promise<{ merchantId: string }> {
  if (!userId) throw new OnboardingError("account", "Sign in first.");
  const v = validateOnboarding(input);
  const rpc: OnboardingRpc = deps.rpc ?? (async (args) => supabaseAdmin().rpc("onboard_merchant", args));
  // An id collision (vanishingly rare) is retried once with a new suffix.
  for (let attempt = 0; attempt < 2; attempt++) {
    const merchantId = newMerchantId(v.displayName, deps.suffix?.());
    const { error } = await rpc({
      p_user_id: userId,
      p_merchant_id: merchantId,
      p_display_name: v.displayName,
      p_owner_email: v.ownerEmail,
      p_reference_prefix: v.referencePrefix,
      p_retry_url: v.retryUrl,
      p_timezone: v.timezone,
    });
    if (!error) return { merchantId };
    if (error.code !== "23505") throw new OnboardingError("account", `Couldn't create the account (${error.code ?? "db error"}).`);
  }
  throw new OnboardingError("account", "Couldn't create the account. Try again.");
}

// The merchants this user owns.
export async function merchantsForUser(userId: string): Promise<string[]> {
  const { data, error } = await supabaseAdmin().from("merchant_accounts").select("merchant_id").eq("user_id", userId);
  if (error) throw new Error(`merchant accounts: ${error.code ?? "db error"}`);
  return ((data ?? []) as { merchant_id: string }[]).map((r) => r.merchant_id);
}
