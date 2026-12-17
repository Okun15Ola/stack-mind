// The one seam between Opada and a payment provider (Paystack today).
//
// Shaped like DiagnosisModel (src/lib/diagnosis-model.ts): the provider does
// the provider-specific work and returns plain facts; every judgement about
// what to do with them stays in Opada's own code. A provider only ever READS
// from its API: each implementation sends every call through its own
// endpoint allowlist (paystackRequest() for Paystack), which tests/guards.ts
// enforces.
//
// What a provider does NOT decide:
//   - why a payment stalled. It hands over its raw failure reason verbatim;
//     classification is the rules for that provider (gateway-rules.ts for
//     Paystack) and then the model;
//   - whether to act. That is the Mandate.

// Every provider the code knows. The database check on stalls.provider
// (0010_payment_provider.sql) lists the same values.
export const PROVIDER_IDS = ["paystack", "stripe", "bachs"] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

export function isProviderId(v: unknown): v is ProviderId {
  return typeof v === "string" && (PROVIDER_IDS as readonly string[]).includes(v);
}

export type StallSource = "webhook" | "poll";
// "paystack": the provider's own status said abandoned. "unstall": we called
// it abandoned by age. null: not an abandonment (an explicit failure).
export type AbandonedBy = "paystack" | "unstall" | null;

// A stall as a provider maps it, before Opada adds whose stall it is.
export type StallRow = {
  provider: ProviderId;
  provider_reference: string;
  event_type: string;
  source: StallSource;
  provider_status: string | null;
  abandoned_by: AbandonedBy;
  amount: number | null;
  currency: string | null;
  customer_identifier: string | null;
  // Paystack's gateway_response, verbatim. Null for other providers.
  gateway_response: string | null;
  error_code: string | null;
  stalled_at: string;
  payload: unknown;
};

// What re-verification needs to know about a stored stall.
export type StallForCheck = {
  id: string;
  provider: string;
  provider_reference: string;
  status: string;
  amount: number | null;
  currency: string | null;
  stalled_at: string;
  resolved_reference: string | null;
};

export type ProviderVerification = {
  // The payment's status at the provider right now.
  status: string;
  // The reference the customer paid on (this one, or a later payment of the
  // same amount and currency by the same customer), or null if unpaid.
  paidReference: string | null;
  // The provider's own description of the failure at verification time,
  // verbatim, or null. Never classified here.
  rawFailureReason: string | null;
};

export interface PaymentProvider {
  readonly id: ProviderId;
  // The poller's lease and cursor row in poller_state.
  readonly pollerId: string;
  // How long after creation a payment's outcome is final at this provider.
  // The poller never looks at anything younger than this (or the abandon
  // threshold, whichever is longer): a payment judged too early and passed
  // by the cursor would never be looked at again. Stripe Checkout Sessions
  // stay open up to 24 hours. Unset: the abandon threshold alone.
  readonly settleDelayMs?: number;
  // Stalls among payments initiated in [from, to]. `to` is also the cutoff:
  // nothing initiated after it is old enough to call. Throws rather than
  // return a partial list, so the poller never advances past unseen data.
  // `fetched` is how many payments the provider returned, stalls or not.
  listStalls(window: { from: Date; to: Date }): Promise<{ fetched: number; stalls: StallRow[] }>;
  // Re-checks one stall against the provider now. Throws on any provider
  // error, and whenever it cannot rule out that the customer has paid.
  verify(stall: StallForCheck): Promise<ProviderVerification>;
  // The raw failure reason as stored at ingest, for when verification
  // returned none.
  rawFailureReason(row: { gateway_response: string | null; error_code: string | null }): string | null;
}

export type ProviderSet = Partial<Record<ProviderId, PaymentProvider>>;

export class ProviderMismatchError extends Error {}

// The provider for this stall, or a throw. A stall is never checked against
// another provider's API: a reference unknown there would read as "not paid".
export function providerFor(providers: ProviderSet, stall: { id: string; provider: string }): PaymentProvider {
  if (!isProviderId(stall.provider)) {
    throw new ProviderMismatchError(`stall ${stall.id}: unknown provider "${String(stall.provider)}"`);
  }
  const p = providers[stall.provider];
  if (!p) throw new ProviderMismatchError(`stall ${stall.id}: no ${stall.provider} provider configured for this run`);
  if (p.id !== stall.provider) throw new ProviderMismatchError(`stall ${stall.id}: provider ${p.id} cannot verify a ${stall.provider} stall`);
  return p;
}
