import { ModelRefusedError, ModelUnparseableError, getDiagnosisModel, type DiagnosisModel, type ModelRefusal } from "@/lib/diagnosis-model";
import { RULES_MODEL_ID, classifyGatewayResponse } from "@/lib/gateway-rules";
import { STRIPE_RULES_MODEL_ID, classifyStripeFailure } from "@/lib/stripe-rules";
import { BACHS_RULES_MODEL_ID, classifyBachsFailure } from "@/lib/bachs-rules";
import { JOIN_TAIL_MS, selectTrailEvents, trailRefsFromTransaction, trailSources, type TrailSources, type StoredEvent, type TrailRefs, type TrailSelection } from "@/lib/behaviour/trail";
import { evidenceGaps, type EvidenceGap } from "@/lib/evidence";
import { firstHandEvidence, type FirstHandType } from "@/lib/first-hand";
import type { ProviderId } from "@/lib/payment-provider";
import { isOutcome, type Classification, type RuleClassification } from "@/lib/reasons";
import { PiiLeakError, assertNoPii, buildModelInput, knownIdentifiers, scrubText, transactionFromPayload, type StallForModel } from "@/lib/redact";
import type { VerifiedStall } from "@/lib/reverify";
import { supabaseAdmin } from "@/lib/supabase-admin";

// The database refuses a diagnosis once verification is 10 minutes old.
// Stop a minute short so a slow model call fails here, with a clear message.
const MAX_VERIFICATION_AGE_MS = 9 * 60_000;
const MAX_RATIONALE_CHARS = 1000;

export type DiagnosisResult = Classification & {
  // See DiagnosisRow.evidence_gaps.
  evidenceGaps: EvidenceGap[];
  // See DiagnosisRow.trail_sources and first_hand_evidence.
  trailSources: TrailSources;
  firstHandEvidence: FirstHandType[];
  stallId: string;
  // The model that actually produced the diagnosis; after a refusal fallback,
  // the fallback model.
  model: string;
  source: "rules" | "model";
  // Models that refused before `model` answered. Each one is also logged.
  refusals: ModelRefusal[];
};

// Log lines carry the stall id, model ids and refusal category only: no input,
// no output, no customer data.
function logRefusals(log: (line: string) => void, stallId: string, refusals: ModelRefusal[], answeredBy: string | null) {
  for (const r of refusals) {
    log(
      `[diagnose] stall ${stallId}: ${r.model} refused (${r.category ?? "no category"}); ` +
        (answeredBy ? `answered by ${answeredBy}` : "no model answered, stall left undiagnosed"),
    );
  }
}

export type StallForDiagnosis = StallForModel & {
  id: string;
  // Whose stall this is. The behaviour trail joins only this merchant's events.
  merchant_id: string;
  status: string;
  customer_identifier: string | null;
  // Stripe's or Bachs's failure code at ingest (null for Paystack, which has none).
  error_code?: string | null;
  // When the transaction was created. Needed to join the behaviour trail.
  stalled_at?: string | null;
};

export type DiagnosisRow = {
  stall_id: string;
  reason: string;
  confidence: number;
  rationale: string;
  model: string;
  // Sections of the model input that were unavailable, computed by code.
  // Empty for rule diagnoses (no model input is built). For an
  // INSUFFICIENT_EVIDENCE diagnosis, this is what would have been needed.
  evidence_gaps: EvidenceGap[];
  // How many joined behaviour events came from each source, computed by code
  // when the input was built. What the decision rested on, for the owner and
  // for measuring later how often browser-only evidence was right.
  trail_sources: TrailSources;
  // First-hand evidence present FOR this reason (src/lib/first-hand.ts),
  // computed by code. The Mandate's Ask-once gate reads this.
  first_hand_evidence: FirstHandType[];
};

export interface DiagnosisStore {
  loadStall(id: string): Promise<StallForDiagnosis>;
  // Also clears any earlier block flag on the stall.
  saveDiagnosis(row: DiagnosisRow): Promise<void>;
  // Stored behaviour events of THIS merchant for these refs, at or before
  // `until`. Filtered by merchant in the query: refs are random per emitter,
  // but the merchant filter is what keeps one merchant's trail out of
  // another's diagnosis (tests/guards.ts, merchantJoinViolations). The join
  // itself (selectTrailEvents) is pure and runs on what this returns.
  loadBehaviourEvents(merchantId: string, refs: TrailRefs, until: Date): Promise<StoredEvent[]>;
  // Marks the stall as blocked from diagnosis. Never changes its status: the
  // stall stays undiagnosed and is never marked resolved. `reason` carries the
  // kind of block and model ids or field paths only, never customer data.
  flagBlocked(stallId: string, reason: string): Promise<void>;
}

export class StaleVerificationError extends Error {}

export function supabaseDiagnosisStore(): DiagnosisStore {
  return {
    async loadStall(id) {
      const { data, error } = await supabaseAdmin()
        .from("stalls")
        .select("id, merchant_id, status, gateway_response, error_code, amount, currency, event_type, customer_identifier, stalled_at, payload")
        .eq("id", id)
        .single<StallForDiagnosis>();
      if (error) throw new Error(`diagnose load ${id}: ${error.message}`);
      return data;
    },

    async saveDiagnosis(row) {
      const db = supabaseAdmin();
      // The insert is where the database enforces the re-verify rule; its
      // refusal surfaces here as an error, never as a silent skip.
      const { error } = await db.from("diagnoses").insert(row);
      if (error) {
        if (error.code === "23505") throw new Error(`stall ${row.stall_id} already has a diagnosis`);
        throw new Error(`diagnose save ${row.stall_id}: ${error.message}`);
      }
      const { error: statusError } = await db
        .from("stalls")
        .update({ status: "diagnosed", diagnosis_blocked: null, diagnosis_blocked_at: null })
        .eq("id", row.stall_id)
        .in("status", ["new", "diagnosing"]);
      if (statusError) throw new Error(`diagnose status ${row.stall_id}: ${statusError.message}`);
    },

    async loadBehaviourEvents(merchantId, refs, until) {
      const db = supabaseAdmin();
      const results: StoredEvent[] = [];
      for (const [column, value] of [
        ["session_ref", refs.sessionRef],
        ["buyer_ref", refs.buyerRef],
      ] as const) {
        if (!value) continue;
        const { data, error } = await db
          .from("behaviour_events")
          .select("event_id, type, occurred_at, buyer_ref, session_ref, device, properties, source")
          .eq("merchant_id", merchantId)
          .eq(column, value)
          .lte("occurred_at", until.toISOString())
          .order("occurred_at", { ascending: true })
          .limit(500);
        if (error) throw new Error(`behaviour events load: ${error.message}`);
        results.push(...((data ?? []) as StoredEvent[]));
      }
      const seen = new Set<string>();
      return results.filter((e) => (seen.has(e.event_id) ? false : (seen.add(e.event_id), true)));
    },

    async flagBlocked(stallId, reason) {
      const { error } = await supabaseAdmin()
        .from("stalls")
        .update({ diagnosis_blocked: reason.slice(0, MAX_BLOCK_REASON_CHARS), diagnosis_blocked_at: new Date().toISOString() })
        .eq("id", stallId);
      if (error) throw new Error(`diagnose flag ${stallId}: ${error.message}`);
    },
  };
}

const MAX_BLOCK_REASON_CHARS = 500;

// Why diagnosis was blocked, for the stall's flag. Model ids, categories,
// leak kind and field path only.
function blockReason(err: unknown): string | null {
  if (err instanceof ModelRefusedError) {
    return `model_refused: ${err.refusals.map((r) => `${r.model} (${r.category ?? "no category"})`).join("; ")}`;
  }
  if (err instanceof ModelUnparseableError) return `model_unparseable: ${err.model} (${err.attempts} attempts)`;
  if (err instanceof PiiLeakError) return `pii_gate: ${err.kind} at ${err.path}`;
  return null;
}

// The behaviour trail for a stall: refs from the transaction's metadata, then
// the join rules in selectTrailEvents. A stall created before the trail, or
// with no recorded creation time, has no trail.
async function loadTrail(store: DiagnosisStore, row: StallForDiagnosis): Promise<TrailSelection> {
  const refs = trailRefsFromTransaction(transactionFromPayload(row.payload));
  if (!refs.buyerRef && !refs.sessionRef) return { kind: "no_ref" };
  const createdAt = row.stalled_at ? new Date(row.stalled_at) : null;
  if (!createdAt || Number.isNaN(createdAt.getTime())) return { kind: "no_events" };
  // Only this stall's merchant's events. A stall without a merchant never
  // joins: a missing filter must fail, never widen to every merchant.
  if (!row.merchant_id) throw new Error(`stall ${row.id} has no merchant id; refusing to join the behaviour trail`);
  const candidates = await store.loadBehaviourEvents(row.merchant_id, refs, new Date(createdAt.getTime() + JOIN_TAIL_MS));
  return selectTrailEvents(refs, createdAt, candidates);
}

// Checks a provider's raw output. Anything off-schema throws rather than being
// coerced into a plausible-looking diagnosis.
export function validateClassification(output: unknown): Classification {
  const o = output && typeof output === "object" ? (output as Record<string, unknown>) : null;
  if (!o) throw new Error("model output is not an object");
  if (!isOutcome(o.reason)) throw new Error("model output has an invalid reason");
  const confidence = o.confidence;
  if (typeof confidence !== "number" || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
    throw new Error("model output confidence is not a number between 0 and 1");
  }
  const rationale = typeof o.rationale === "string" ? scrubText(o.rationale.trim()) : "";
  if (!rationale) throw new Error("model output has no rationale");
  return {
    reason: o.reason,
    confidence: Math.round(confidence * 1000) / 1000,
    rationale: rationale.slice(0, MAX_RATIONALE_CHARS),
  };
}

// The deterministic rules for each provider's raw failure reason. Each
// provider has its own: Paystack's gateway_response strings, and what they
// mean, say nothing about any other provider's. A rules match is also what
// makes the provider's reason first-hand evidence (src/lib/first-hand.ts).
export const RULES_FOR: Record<
  ProviderId,
  {
    modelId: string;
    classify: (raw: string | null) => RuleClassification | null;
    fact: "gatewayRulesReason" | "stripeRulesReason" | "bachsRulesReason";
    // The raw failure reason as stored at ingest, for when re-verification
    // returned none (PaymentProvider.rawFailureReason, without a key).
    stored: (row: StallForDiagnosis) => string | null;
  }
> = {
  paystack: { modelId: RULES_MODEL_ID, classify: classifyGatewayResponse, fact: "gatewayRulesReason", stored: (r) => r.gateway_response },
  stripe: { modelId: STRIPE_RULES_MODEL_ID, classify: classifyStripeFailure, fact: "stripeRulesReason", stored: (r) => r.error_code ?? null },
  bachs: { modelId: BACHS_RULES_MODEL_ID, classify: classifyBachsFailure, fact: "bachsRulesReason", stored: (r) => r.error_code ?? null },
};

function assertFresh(stall: VerifiedStall, now: Date): void {
  const age = now.getTime() - stall.verifiedAt.getTime();
  if (age > MAX_VERIFICATION_AGE_MS) {
    throw new StaleVerificationError(
      `stall ${stall.id} was verified ${Math.round(age / 1000)}s ago; re-verify before diagnosing`,
    );
  }
}

// Diagnoses one stall and records it. Takes a VerifiedStall, so the caller has
// already re-checked the provider and the customer has not paid.
//
// Classification rests on the provider's raw failure reason (Paystack:
// gateway_response): strings that provider's rules know are classified with no
// external call; anything else goes to the configured model as an
// allowlisted, redacted view of the stall. With no model configured, an
// unrecognised stall throws and stays undiagnosed.
export async function diagnoseStall(
  stall: VerifiedStall,
  deps: {
    store?: DiagnosisStore;
    model?: DiagnosisModel | null;
    now?: () => Date;
    log?: (line: string) => void;
  } = {},
): Promise<DiagnosisResult> {
  const store = deps.store ?? supabaseDiagnosisStore();
  const log = deps.log ?? ((line: string) => console.warn(line));
  const now = deps.now ?? (() => new Date());
  assertFresh(stall, now());

  const row = await store.loadStall(stall.id);
  if (row.status === "resolved") throw new Error(`stall ${stall.id} is resolved; refusing to diagnose`);

  const rules = RULES_FOR[stall.provider];
  if (!rules) throw new Error(`stall ${stall.id}: no rules for provider "${String(stall.provider)}"`);
  const gatewayResponse = stall.rawFailureReason ?? rules.stored(row);
  let result: DiagnosisResult;

  const ruled = rules.classify(gatewayResponse);
  if (ruled) {
    result = {
      ...ruled,
      stallId: stall.id,
      model: rules.modelId,
      source: "rules",
      refusals: [],
      evidenceGaps: [],
      // The rules read gateway_response only; no trail is joined.
      trailSources: trailSources([]),
      firstHandEvidence: firstHandEvidence(ruled.reason, { gatewayRulesReason: null, [rules.fact]: ruled.reason, trailEvents: [] }),
    };
  } else {
    const model = deps.model === undefined ? getDiagnosisModel() : deps.model;
    if (!model) {
      throw new Error(
        `stall ${stall.id}: gateway_response not recognised by rules and no DIAGNOSIS_MODEL_PROVIDER is set`,
      );
    }
    const trail = await loadTrail(store, row);
    let classified;
    let gaps: EvidenceGap[] = [];
    try {
      const input = buildModelInput(row, gatewayResponse, trail, stall.provider);
      gaps = evidenceGaps(input);
      assertNoPii(input, knownIdentifiers(row));
      classified = await model.classify(input);
    } catch (err) {
      if (err instanceof ModelRefusedError) logRefusals(log, stall.id, err.refusals, null);
      const reason = blockReason(err);
      if (reason) {
        // Flag the stall so the block is visible in the table, then rethrow:
        // the caller still sees the original error and nothing is saved.
        try {
          await store.flagBlocked(stall.id, reason);
          log(`[diagnose] stall ${stall.id}: diagnosis blocked (${reason}); flagged, left undiagnosed`);
        } catch (flagErr) {
          log(
            `[diagnose] stall ${stall.id}: diagnosis blocked (${reason}); FAILED to flag the stall: ` +
              (flagErr instanceof Error ? flagErr.message : "unknown error"),
          );
        }
      }
      throw err;
    }
    const { output, model: modelId, refusals } = classified;
    if (typeof modelId !== "string" || !modelId.trim()) throw new Error(`stall ${stall.id}: provider did not name the model that answered`);
    if (!Array.isArray(refusals)) throw new Error(`stall ${stall.id}: provider did not report refusals`);
    logRefusals(log, stall.id, refusals, modelId);
    const classification = validateClassification(output);
    const joined = trail.kind === "events" ? trail.events : [];
    result = {
      ...classification,
      stallId: stall.id,
      model: modelId,
      source: "model",
      refusals,
      evidenceGaps: gaps,
      trailSources: trailSources(joined),
      // The model path runs only when the gateway rules matched nothing, so
      // gateway_response is never first-hand here (see src/lib/first-hand.ts).
      firstHandEvidence: firstHandEvidence(classification.reason, { gatewayRulesReason: null, trailEvents: joined }),
    };
    assertFresh(stall, now());
  }

  await store.saveDiagnosis({
    stall_id: result.stallId,
    reason: result.reason,
    confidence: result.confidence,
    rationale: result.rationale,
    model: result.model,
    evidence_gaps: result.evidenceGaps,
    trail_sources: result.trailSources,
    first_hand_evidence: result.firstHandEvidence,
  });
  return result;
}
