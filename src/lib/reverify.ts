import { providerFor, type ProviderId, type ProviderSet, type StallForCheck } from "@/lib/payment-provider";
import { supabaseAdmin } from "@/lib/supabase-admin";

// Hard rule: nothing diagnoses or acts on a stall without first passing it
// through reverifyStall(). Diagnosis and action code takes a VerifiedStall,
// which only this module can produce. The database enforces the same rule
// independently (see assert_stall_actionable in 0002_poller.sql): diagnoses
// and action execution are refused unless verified_at is under 10 minutes old.
//
// The check itself is the stall's own provider's (PaymentProvider.verify):
// a stall is only ever re-verified against the provider it came from.

declare const verifiedBrand: unique symbol;

export type VerifiedStall = {
  readonly [verifiedBrand]: true;
  readonly id: string;
  readonly provider: ProviderId;
  readonly reference: string;
  // The payment's status at the provider at verification time.
  readonly providerStatus: string;
  // The provider's raw failure reason at verification time (Paystack:
  // gateway_response), verbatim.
  readonly rawFailureReason: string | null;
  readonly verifiedAt: Date;
};

export type ReverifyResult =
  | { outcome: "open"; stall: VerifiedStall }
  | { outcome: "resolved"; stallId: string; paidReference: string };

// Re-checks a stall against its provider right now, and resolves it if the
// customer has paid (on this reference or, per the provider, on a later one).
// Throws on any provider or database error, and if `providers` has no
// provider for this stall. Callers must treat a throw as "do not proceed".
// The providers are built once by the entrypoint, from keys it obtained
// itself (see paystackKeyFor in paystack.ts).
export async function reverifyStall(stallId: string, providers: ProviderSet): Promise<ReverifyResult> {
  const db = supabaseAdmin();

  const { data: stall, error } = await db
    .from("stalls")
    .select("id, provider, provider_reference, status, amount, currency, stalled_at, resolved_reference")
    .eq("id", stallId)
    .single<StallForCheck>();
  if (error) throw new Error(`reverify load ${stallId}: ${error.message}`);

  if (stall.status === "resolved") {
    return { outcome: "resolved", stallId, paidReference: stall.resolved_reference ?? stall.provider_reference };
  }

  const provider = providerFor(providers, stall);
  const check = await provider.verify(stall);
  const currentStatus = check.status;
  const paidReference = check.paidReference;
  const verifiedAt = new Date();

  if (paidReference) {
    const { error: updateError } = await db
      .from("stalls")
      .update({
        status: "resolved",
        resolved_at: verifiedAt.toISOString(),
        resolved_reference: paidReference,
        verified_at: verifiedAt.toISOString(),
        verified_status: currentStatus,
      })
      .eq("id", stallId)
      .neq("status", "resolved");
    if (updateError) throw new Error(`reverify resolve ${stallId}: ${updateError.message}`);
    return { outcome: "resolved", stallId, paidReference };
  }

  const { error: updateError } = await db
    .from("stalls")
    .update({ verified_at: verifiedAt.toISOString(), verified_status: currentStatus })
    .eq("id", stallId);
  if (updateError) throw new Error(`reverify record ${stallId}: ${updateError.message}`);

  return {
    outcome: "open",
    stall: {
      id: stall.id,
      provider: provider.id,
      reference: stall.provider_reference,
      providerStatus: currentStatus,
      rawFailureReason: check.rawFailureReason,
      verifiedAt,
    } as VerifiedStall,
  };
}
