import type { Reason, RuleClassification } from "@/lib/reasons";

export const BACHS_RULES_MODEL_ID = "rules:bachs-substatus@1";

// Deterministic classification of Bachs's failure code: the payment's
// substatus (bachsFailureCode in src/lib/bachs.ts). Codes, not text: only
// exact matches count.
//
// Only codes that name ONE reason are listed. Everything else goes to the
// model, and is then never first-hand evidence (src/lib/first-hand.ts):
//   - declined, last_attempt_failed: the issuer or Bachs declined without
//     saying why. Could be funds, fraud rules or the card.
//   - timed_out, awaiting_approval: a step the buyer didn't finish (3DS, OTP,
//     a transfer that never arrived), which says nothing about why.
//   - abandoned, expired, cancelled: the checkout ended unpaid. Not evidence
//     of a decline: the buyer may never have tried to pay.
//
// This is NOT a port of the Paystack gateway rules or the Stripe rules: no
// assumption that another provider's codes or mislabelling apply to Bachs.
// Status is never an input.
const RULES: { reason: Reason; confidence: number; label: string; codes: readonly string[] }[] = [
  {
    reason: "NO_FUNDS_NOW",
    confidence: 0.95,
    label: "insufficient funds",
    codes: ["insufficient_funds"],
  },
];

export const BACHS_RULE_CODES: readonly string[] = RULES.flatMap((r) => r.codes);

export function classifyBachsFailure(code: string | null | undefined): RuleClassification | null {
  if (!code) return null;
  const c = code.trim().toLowerCase();
  for (const rule of RULES) {
    if (rule.codes.includes(c)) {
      return {
        reason: rule.reason,
        confidence: rule.confidence,
        rationale: `Bachs failure code "${c}" matches the ${rule.label} rule.`,
      };
    }
  }
  return null;
}
