import type { Reason, RuleClassification } from "@/lib/reasons";

export const STRIPE_RULES_MODEL_ID = "rules:stripe-decline@1";

// Deterministic classification of Stripe's failure code: the issuer's
// decline_code, or Stripe's own error code when there is none
// (stripeFailureCode in src/lib/stripe.ts). Codes, not text: Stripe documents
// each one, so only exact matches count.
//
// Only codes that name ONE reason are listed. Everything else goes to the
// model, and is then never first-hand evidence (src/lib/first-hand.ts):
//   - generic_decline, card_declined, do_not_honor, call_issuer,
//     no_action_taken, not_permitted, transaction_not_allowed: the issuer
//     declined without saying why. Could be funds, fraud rules or the card.
//   - fraudulent, merchant_blacklist: Stripe's or the merchant's own block,
//     not a statement about the card or the buyer's funds.
//   - try_again_later, reenter_transaction: may or may not be an outage.
//   - authentication_required, approve_with_id: a step the buyer didn't
//     finish, which says nothing about why.
//
// This is NOT a port of the Paystack gateway rules: no assumption here that
// Paystack's mislabelling (declines stored as abandoned) happens on Stripe.
// Status is never an input.
const RULES: { reason: Reason; confidence: number; label: string; codes: readonly string[] }[] = [
  {
    reason: "NO_FUNDS_NOW",
    confidence: 0.95,
    label: "insufficient funds",
    codes: ["insufficient_funds"],
  },
  {
    reason: "NO_FUNDS_NOW",
    confidence: 0.85,
    label: "spending or withdrawal limit",
    codes: ["card_velocity_exceeded", "withdrawal_count_limit_exceeded"],
  },
  {
    reason: "PROVIDER_DOWN",
    confidence: 0.9,
    label: "processing error or issuer unavailable",
    codes: ["processing_error", "issuer_not_available"],
  },
  {
    reason: "CARD_FAILING",
    confidence: 0.95,
    label: "specific card problem",
    codes: [
      "expired_card",
      "incorrect_cvc",
      "invalid_cvc",
      "incorrect_number",
      "invalid_number",
      "invalid_expiry_month",
      "invalid_expiry_year",
      "lost_card",
      "stolen_card",
      "pickup_card",
      "restricted_card",
      "card_not_supported",
      "currency_not_supported",
      "incorrect_pin",
      "invalid_pin",
      "pin_try_exceeded",
    ],
  },
];

export const STRIPE_RULE_CODES: readonly string[] = RULES.flatMap((r) => r.codes);

// A classification for a known code, or null when the code is missing or
// doesn't name one reason.
export function classifyStripeFailure(code: string | null | undefined): RuleClassification | null {
  if (!code) return null;
  const c = code.trim().toLowerCase();
  for (const rule of RULES) {
    if (rule.codes.includes(c)) {
      return {
        reason: rule.reason,
        confidence: rule.confidence,
        rationale: `Stripe failure code "${c}" matches the ${rule.label} rule.`,
      };
    }
  }
  return null;
}
