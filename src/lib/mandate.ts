import { askOnceAllowed } from "@/lib/first-hand";
import { isOutcome, type Outcome, type Reason } from "@/lib/reasons";

// The Mandate: what Kemi may do about a diagnosed stall.
//
// Choosing what happens next is not a judgement. It is a lookup against the
// rules the owner wrote (public.mandate_rules). The model never sees this
// file's output and never influences it beyond the diagnosis itself: a model
// that invents a wrong reason still cannot take an action the owner has not
// authorised.
//
// App code only READS the Mandate. tests/guards.ts fails if anything in src/
// writes to mandate_rules or merchant_profile.

export const REMEDY_TYPES = ["email_retry_link", "email_transfer_option"] as const;
export type RemedyType = (typeof REMEDY_TYPES)[number];

export const BANDS = ["standing", "ask_once", "never"] as const;
export type Band = (typeof BANDS)[number];

export type MandateRule = {
  id: string;
  reason: Reason;
  remedy_type: RemedyType;
  band: Band;
  min_confidence: number;
  enabled: boolean;
  live_approved_at: string | null;
};

export type DiagnosisForMandate = {
  id: string;
  reason: string;
  confidence: number;
  first_hand_evidence: readonly string[];
};

// The merchant's fallback for diagnoses that couldn't name a reason
// (migration 0015). Owner-set on the merchant profile; only the neutral
// "finish your payment" remedy is allowed, because it is the one message
// that fits every reason. Decided by Okunola, 16 December 2026.
export const FALLBACK_REMEDIES = ["email_retry_link"] as const satisfies readonly RemedyType[];
export type Fallback = { remedy_type: RemedyType; live_approved_at: string | null };

export function validFallback(profile: { fallback_remedy?: unknown; fallback_live_approved_at?: unknown }): Fallback | null {
  const r = profile.fallback_remedy;
  if (typeof r !== "string" || !(FALLBACK_REMEDIES as readonly string[]).includes(r)) return null;
  return {
    remedy_type: r as RemedyType,
    live_approved_at: typeof profile.fallback_live_approved_at === "string" ? profile.fallback_live_approved_at : null,
  };
}

export type MandateDecision =
  | { kind: "act"; rule: MandateRule; fallback?: false }
  | { kind: "act"; rule: Pick<MandateRule, "id" | "remedy_type" | "live_approved_at">; fallback: true }
  | { kind: "none"; why: NoActionReason };

export type NoActionReason =
  | "insufficient_evidence"
  | "unknown_outcome"
  | "no_rule"
  | "band_never"
  | "ask_once_needs_first_hand"
  | "ask_once_needs_owner"
  | "below_confidence_floor";

function isRemedy(v: unknown): v is RemedyType {
  return typeof v === "string" && (REMEDY_TYPES as readonly string[]).includes(v);
}
function isBand(v: unknown): v is Band {
  return typeof v === "string" && (BANDS as readonly string[]).includes(v);
}

// Rules from the database are checked again here: a malformed row is dropped,
// never guessed at.
export function validRules(rows: readonly unknown[]): MandateRule[] {
  const out: MandateRule[] = [];
  for (const r of rows) {
    if (!r || typeof r !== "object") continue;
    const row = r as Record<string, unknown>;
    const conf = typeof row.min_confidence === "string" ? Number(row.min_confidence) : row.min_confidence;
    if (
      typeof row.id === "string" &&
      isOutcome(row.reason) &&
      row.reason !== "INSUFFICIENT_EVIDENCE" &&
      isRemedy(row.remedy_type) &&
      isBand(row.band) &&
      typeof conf === "number" &&
      conf > 0 &&
      conf <= 1 &&
      row.enabled === true
    ) {
      out.push({
        id: row.id,
        reason: row.reason as Reason,
        remedy_type: row.remedy_type,
        band: row.band,
        min_confidence: conf,
        enabled: true,
        live_approved_at: typeof row.live_approved_at === "string" ? row.live_approved_at : null,
      });
    }
  }
  return out;
}

const BAND_ORDER: Record<Band, number> = { never: 0, standing: 1, ask_once: 2 };

// The lookup. Deterministic: same diagnosis and rules, same answer.
export function decide(d: DiagnosisForMandate, rules: readonly MandateRule[], fallback: Fallback | null = null): MandateDecision {
  if (d.reason === "INSUFFICIENT_EVIDENCE") {
    // Only the owner's neutral fallback, and no confidence floor: an
    // INSUFFICIENT_EVIDENCE confidence is never compared with anything.
    if (fallback && (FALLBACK_REMEDIES as readonly string[]).includes(fallback.remedy_type)) {
      return { kind: "act", fallback: true, rule: { id: "fallback", remedy_type: fallback.remedy_type, live_approved_at: fallback.live_approved_at } };
    }
    return { kind: "none", why: "insufficient_evidence" };
  }
  if (!isOutcome(d.reason)) return { kind: "none", why: "unknown_outcome" };
  const reason = d.reason as Outcome;

  const matching = rules
    .filter((r) => r.enabled && r.reason === reason)
    .sort((a, b) => BAND_ORDER[a.band] - BAND_ORDER[b.band] || REMEDY_TYPES.indexOf(a.remedy_type) - REMEDY_TYPES.indexOf(b.remedy_type));
  if (matching.length === 0) return { kind: "none", why: "no_rule" };

  // A Never rule for this reason forbids every remedy for it.
  if (matching.some((r) => r.band === "never")) return { kind: "none", why: "band_never" };

  const rule = matching[0];
  // The floor compares confidence in a REASON only. INSUFFICIENT_EVIDENCE
  // returned above, so it can never reach this comparison.
  if (!(d.confidence >= rule.min_confidence)) return { kind: "none", why: "below_confidence_floor" };

  if (rule.band === "ask_once") {
    if (!askOnceAllowed({ reason, first_hand_evidence: d.first_hand_evidence })) {
      return { kind: "none", why: "ask_once_needs_first_hand" };
    }
    // Asking the owner is not built yet. Until it is, Ask-once never acts.
    return { kind: "none", why: "ask_once_needs_owner" };
  }
  return { kind: "act", rule };
}
