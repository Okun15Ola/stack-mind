import Anthropic from "@anthropic-ai/sdk";
import Groq from "groq-sdk";
import { OUTCOMES } from "@/lib/reasons";
import type { ModelInput } from "@/lib/redact";

// A model that declined to answer. Recorded so a refusal is never silent.
export type ModelRefusal = { model: string; category: string | null };

export type ModelClassification = {
  output: unknown;
  // The model that actually produced `output`: after a refusal fallback, the
  // fallback model, never the one originally requested.
  model: string;
  // Every model that refused before `model` answered, in order. Empty when the
  // first model answered.
  refusals: ModelRefusal[];
};

// Thrown when every model in the chain refused. Carries the refusals (model ids
// and categories only, no input) so the caller can record them.
export class ModelRefusedError extends Error {
  constructor(readonly refusals: ModelRefusal[]) {
    super(`model refused (${refusals.map((r) => `${r.model}: ${r.category ?? "no category"}`).join("; ")})`);
    this.name = "ModelRefusedError";
  }
}

// Thrown when a model's reply could not be read as an answer and the provider
// gave no signal why. This is deliberately NOT a refusal: the provider didn't
// say the model declined, so recording one would assert something we don't
// know. Carries model ids and attempt count only, never the reply.
export class ModelUnparseableError extends Error {
  constructor(
    readonly model: string,
    readonly attempts: number,
  ) {
    super(`model reply could not be parsed as a diagnosis (${model}, ${attempts} attempt${attempts === 1 ? "" : "s"})`);
    this.name = "ModelUnparseableError";
  }
}

// The one seam between the classifier and any LLM provider. A provider receives
// input that has already passed the PII gate, and returns its raw output, the
// id of the model that produced it, and any refusals on the way. Validation
// happens in the classifier, so a provider cannot write an unchecked reason to
// the database.
export interface DiagnosisModel {
  classify(input: ModelInput): Promise<ModelClassification>;
}

export const OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    reason: { type: "string", enum: [...OUTCOMES] },
    confidence: { type: "number", description: "Probability from 0 to 1 that the reason is correct." },
    rationale: { type: "string", description: "One to three sentences citing the facts used." },
  },
  required: ["reason", "confidence", "rationale"],
  additionalProperties: false,
};

export const SYSTEM_PROMPT = `You diagnose why a Paystack payment did not complete. You receive redacted transaction facts only, with no customer identity.

Choose exactly one outcome:
- NO_FUNDS_NOW: the payment method works but lacks funds, or hit a spending limit, right now.
- CARD_FAILING: the issuer or Paystack declined the card or account, or the card itself has a problem (declined, do not honor, expired, restricted, wrong PIN, fraud block).
- PROVIDER_DOWN: the bank, issuer, switch or Paystack failed technically (inoperative, malfunction, unavailable).
- NO_TRUST: the customer reached the payment step and backed out without any technical error, for example stopping at card entry or OTP.
- UNANSWERED_QUESTION: signs the customer paused to find information (price, delivery, terms) and left without attempting payment, such as a long dwell with no attempt.
- FORGOT: the checkout was opened but never really attempted, and nothing points to a decline, an outage or hesitation.

gateway_response is the primary signal. If it describes a decline, the reason is CARD_FAILING even when there is no checkout activity. Use checkout activity, when it is available, only to separate NO_TRUST, UNANSWERED_QUESTION and FORGOT when gateway_response shows no decline, funds problem or outage.

Some sections are marked "available": false, with a "why". Those are gaps in what we could collect, not facts about the buyer. Never treat missing or unavailable data as evidence: no checkout log does not mean the buyer never attempted payment, and no behaviour trail does not mean the buyer did nothing.

behaviour_trail, when available, lists what the buyer did on the merchant's site during this checkout, in order, with seconds from the first event. Each event has a "provenance" saying who observed it. "server_observed": the merchant's own server saw it happen during its own work; treat it as a fact about what happened at the merchant. "server_relayed": the buyer's browser reported it and the merchant's server passed it on; the merchant vouches that it sent it, not that it happened, and anyone able to call the merchant's endpoint could have faked it. "client": sent straight from a browser with a public key; anyone could have faked it. server_relayed and client events are browser assertions, and you may reach a reason on them: NO_TRUST, UNANSWERED_QUESTION and FORGOT are mostly observable only in the browser. Calibrate confidence to how weak the evidence is: a reason resting only on browser assertions gets lower confidence than the same reason backed by server_observed events, and client events weigh less than server_relayed ones. Provenance alone is never a reason to return INSUFFICIENT_EVIDENCE; return it only when the facts cannot separate the reasons. What may be done about a diagnosis is decided elsewhere and must not change what you conclude. info_viewed (with its kind) and question_asked bear on UNANSWERED_QUESTION; payment_started and payment_closed (with its stage) bear on NO_TRUST; a checkout_left with no payment_started bears on FORGOT.

The checkout section, when available, is Paystack's checkout log. It was recorded by Paystack's checkout script in the buyer's browser and relayed by Paystack ("provenance": "provider_relayed"), so it is also a browser record, not something Paystack's servers observed.

If the facts you have cannot separate the candidate reasons, return INSUFFICIENT_EVIDENCE instead of guessing. Do not pick a reason you cannot support. Never return INSUFFICIENT_EVIDENCE when gateway_response describes a decline, a funds problem or an outage: those are classified from gateway_response alone. Do not list what evidence is missing; that is worked out separately.

confidence is your probability that the reason is right; for INSUFFICIENT_EVIDENCE, your probability that the facts really cannot separate the reasons. Go below 0.5 when the evidence is thin, which it often is for the last three reasons. The rationale cites the facts you used and never speculates about who the customer is.`;

// Cheap by default: the model only sees cases the rules can't decide, and
// those are short classification calls. Set DIAGNOSIS_MODEL=claude-opus-5-5
// for the frontier model.
export const DEFAULT_DIAGNOSIS_MODEL = "claude-haiku-5-5";

// Models that support Anthropic's server-side refusal fallback. Haiku does not:
// a declined Haiku request stays declined, so refusals there are retried
// client-side on REFUSAL_FALLBACK_MODEL instead.
const SERVER_FALLBACK_MODELS = new Set(["claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5", "claude-fable-5-1"]);
export const REFUSAL_FALLBACK_MODEL = "claude-sonnet-5-5";

type MessagesClient = Pick<Anthropic, "beta">;

export class AnthropicDiagnosisModel implements DiagnosisModel {
  constructor(
    private readonly model: string = DEFAULT_DIAGNOSIS_MODEL,
    private readonly client: MessagesClient = new Anthropic(),
  ) {}

  async classify(input: ModelInput): Promise<ModelClassification> {
    const refusals: ModelRefusal[] = [];
    let response = await this.request(this.model, input);
    refusals.push(...serverFallbackRefusals(response));

    if (response.stop_reason === "refusal" && !SERVER_FALLBACK_MODELS.has(this.model)) {
      refusals.push({ model: servedBy(response), category: response.stop_details?.category ?? null });
      response = await this.request(REFUSAL_FALLBACK_MODEL, input);
      refusals.push(...serverFallbackRefusals(response));
    }
    if (response.stop_reason === "refusal") {
      refusals.push({ model: servedBy(response), category: response.stop_details?.category ?? null });
      throw new ModelRefusedError(refusals);
    }
    if (response.stop_reason === "max_tokens") {
      throw new Error("model output truncated at max_tokens");
    }

    const text = response.content
      .map((block) => (block.type === "text" ? block.text : ""))
      .join("");
    let output: unknown;
    try {
      output = JSON.parse(text);
    } catch {
      // JSON.parse errors quote the offending text; never surface it.
      throw new Error("model output is not valid JSON");
    }
    return { output, model: `anthropic:${servedBy(response)}`, refusals };
  }

  private request(model: string, input: ModelInput) {
    const serverFallback = SERVER_FALLBACK_MODELS.has(model);
    return this.client.beta.messages.create({
      model,
      // Thinking counts toward this; leave room beyond the short JSON answer.
      max_tokens: 4096,
      // Re-runs a safety-classifier refusal on Anthropic's recommended fallback model.
      ...(serverFallback ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
      output_config: {
        effort: model.startsWith("claude-haiku") ? "low" : "medium",
        format: { type: "json_schema", schema: OUTPUT_SCHEMA },
      },
      system: systemPromptFor(input),
      messages: [{ role: "user", content: `Diagnose this stalled payment:\n\n${JSON.stringify(input, null, 2)}` }],
    });
  }
}

type MessagesResponse = Awaited<ReturnType<MessagesClient["beta"]["messages"]["create"]>>;

// The model that produced this response, as the API reports it. With a
// server-side fallback the top-level `model` is the fallback model. Never
// falls back to the requested id: an audit row must not name a model that
// did not answer.
function servedBy(response: MessagesResponse): string {
  const model = "model" in response ? response.model : undefined;
  if (typeof model !== "string" || !model.trim()) throw new Error("model response does not name the model that produced it");
  return model;
}

// Models that declined inside one request before a server-side fallback
// answered. Each switch point is a `fallback` content block.
function serverFallbackRefusals(response: MessagesResponse): ModelRefusal[] {
  if (!("content" in response) || !Array.isArray(response.content)) return [];
  return response.content.flatMap((block) =>
    block.type === "fallback" ? [{ model: block.from.model, category: block.trigger?.category ?? null }] : [],
  );
}

// Groq provider behind the DiagnosisModel seam.
//
// The default is a model Groq documents for strict Structured Outputs
// (constrained decoding to OUTPUT_SCHEMA). It is checked against Groq's live
// model list before first use, so a retired default fails loudly with a
// message saying to set DIAGNOSIS_MODEL, instead of failing on every call.
export const DEFAULT_GROQ_MODEL = "openai/gpt-oss-120b";

type ChatClient = Pick<Groq, "chat" | "models">;

// Groq's API has no refusal signal: no stop reason says a model declined.
// So a reply that isn't an answer in the schema (prose, empty, not a JSON
// object, no choice at all) is recorded as unparseable, never as a refusal.
// Unparseable replies are retried once; only a second one flags the stall.
// An explicit `refusal` field, if Groq ever sends one, is a reported refusal.
const MAX_UNPARSEABLE_ATTEMPTS = 2;

type Attempt =
  | { kind: "answer"; output: object; served: string }
  | { kind: "unparseable"; served: string };

export class GroqDiagnosisModel implements DiagnosisModel {
  private served: Promise<void> | null = null;

  constructor(
    private readonly model: string = DEFAULT_GROQ_MODEL,
    private readonly client: ChatClient = new Groq(),
  ) {}

  // Confirms Groq currently serves the configured model. Cached per instance.
  private ensureServed(): Promise<void> {
    this.served ??= (async () => {
      const list = await this.client.models.list();
      const ids = (list.data ?? []).map((m) => m.id);
      if (!ids.includes(this.model)) {
        throw new Error(`Groq does not currently serve "${this.model}"; set DIAGNOSIS_MODEL to a model it serves`);
      }
    })();
    this.served.catch(() => (this.served = null));
    return this.served;
  }

  async classify(input: ModelInput): Promise<ModelClassification> {
    await this.ensureServed();

    let last: Attempt | null = null;
    for (let attempt = 1; attempt <= MAX_UNPARSEABLE_ATTEMPTS; attempt++) {
      last = await this.attempt(input);
      if (last.kind === "answer") return { output: last.output, model: `groq:${last.served}`, refusals: [] };
    }
    throw new ModelUnparseableError(last!.served, MAX_UNPARSEABLE_ATTEMPTS);
  }

  private async attempt(input: ModelInput): Promise<Attempt> {
    const response = await this.client.chat.completions.create({
      model: this.model,
      max_completion_tokens: 4096,
      reasoning_effort: "medium",
      response_format: {
        type: "json_schema",
        json_schema: { name: "diagnosis", strict: true, schema: OUTPUT_SCHEMA },
      },
      messages: [
        { role: "system", content: systemPromptFor(input) },
        { role: "user", content: `Diagnose this stalled payment:\n\n${JSON.stringify(input, null, 2)}` },
      ],
    });

    const served = typeof response.model === "string" && response.model.trim() ? response.model : null;
    if (!served) throw new Error("model response does not name the model that produced it");

    const choice = response.choices?.[0];
    if (!choice) return { kind: "unparseable", served };
    if (choice.finish_reason === "length") throw new Error("model output truncated at max_completion_tokens");

    const message = choice.message as { content?: string | null; refusal?: unknown };
    if (typeof message.refusal === "string" && message.refusal.trim()) {
      // The provider reported a refusal: that is a refusal, not retried.
      throw new ModelRefusedError([{ model: served, category: "refusal" }]);
    }

    let output: unknown;
    try {
      output = JSON.parse(message.content ?? "");
    } catch {
      // Never quote the reply: JSON.parse errors include the offending text.
      return { kind: "unparseable", served };
    }
    if (!output || typeof output !== "object" || Array.isArray(output)) return { kind: "unparseable", served };
    return { kind: "answer", output, served };
  }
}

// Two variables, read in this order:
//
//   DIAGNOSIS_MODEL_PROVIDER  whether a model is used at all, and whose.
//     unset, "" or "none"  -> no model. Rules only; a stall the rules can't
//                             classify stays undiagnosed. DIAGNOSIS_MODEL is
//                             ignored (with a warning) and no API key is read.
//     "groq"               -> Groq, model chosen by DIAGNOSIS_MODEL.
//     "anthropic"          -> Anthropic, model chosen by DIAGNOSIS_MODEL.
//     anything else        -> throws.
//
//   DIAGNOSIS_MODEL  which model, for the chosen provider.
//     groq:      unset -> DEFAULT_GROQ_MODEL; checked against Groq's live
//                model list before first use. Not a claude-* id.
//     anthropic: unset -> DEFAULT_DIAGNOSIS_MODEL. Must be a claude-* id.
export function createDiagnosisModel(provider: string, model: string): DiagnosisModel {
  if (provider === "anthropic") {
    if (model && !/^claude-[a-z0-9-]+$/.test(model)) {
      throw new Error(`DIAGNOSIS_MODEL "${model}" is not an Anthropic model id`);
    }
    return new AnthropicDiagnosisModel(model || DEFAULT_DIAGNOSIS_MODEL);
  }
  if (provider === "groq") {
    if (model && (!/^[a-z0-9][a-z0-9._/-]*$/i.test(model) || model.startsWith("claude-"))) {
      throw new Error(`DIAGNOSIS_MODEL "${model}" is not a Groq model id`);
    }
    return new GroqDiagnosisModel(model || DEFAULT_GROQ_MODEL);
  }
  throw new Error(`unknown DIAGNOSIS_MODEL_PROVIDER "${provider}"`);
}

export function getDiagnosisModel(): DiagnosisModel | null {
  const provider = (process.env.DIAGNOSIS_MODEL_PROVIDER ?? "").trim().toLowerCase();
  const model = (process.env.DIAGNOSIS_MODEL ?? "").trim();
  if (provider === "" || provider === "none") {
    if (model) console.warn("[diagnosis-model] DIAGNOSIS_MODEL is set but DIAGNOSIS_MODEL_PROVIDER is not; ignoring it, rules only");
    return null;
  }
  return createDiagnosisModel(provider, model);
}

// Stripe stalls get their own prompt. Paystack's is unchanged: an input
// without `provider` is a Paystack input and gets SYSTEM_PROMPT, byte for
// byte. Nothing Paystack-specific (gateway_response, its mislabelling of
// declines as abandoned, its checkout log) is assumed of Stripe.
export const STRIPE_SYSTEM_PROMPT = `You diagnose why a Stripe payment did not complete. You receive redacted payment facts only, with no customer identity.

Choose exactly one outcome:
- NO_FUNDS_NOW: the payment method works but lacks funds, or hit a spending limit, right now.
- CARD_FAILING: the issuer or Stripe declined the card, or the card itself has a problem (declined, expired, incorrect details, lost or stolen, restricted, not supported).
- PROVIDER_DOWN: the issuer, network or Stripe failed technically.
- NO_TRUST: the customer reached the payment step and backed out without any technical error.
- UNANSWERED_QUESTION: signs the customer paused to find information (price, terms, what they get) and left without attempting payment.
- FORGOT: the checkout was opened but never really attempted, and nothing points to a decline, an outage or hesitation.

decline_code, when present, is Stripe's code for the failure (the issuer's decline code, or Stripe's own error code) and is the primary signal. Codes that name one reason are classified before you see them, so a code you receive is one that does not settle the reason on its own (for example generic_decline or do_not_honor): weigh it, but do not treat it as proof of any one reason. A Checkout Session that expired with no decline_code is not evidence of a decline: the buyer may never have submitted a payment.

Some sections are marked "available": false, with a "why". Those are gaps in what we could collect, not facts about the buyer. Never treat missing or unavailable data as evidence: no checkout log does not mean the buyer never attempted payment, and no behaviour trail does not mean the buyer did nothing.

behaviour_trail, when available, lists what the buyer did on the merchant's site during this checkout, in order, with seconds from the first event. Each event has a "provenance" saying who observed it. "server_observed": the merchant's own server saw it happen during its own work; treat it as a fact about what happened at the merchant. "server_relayed": the buyer's browser reported it and the merchant's server passed it on; the merchant vouches that it sent it, not that it happened. "client": sent straight from a browser with a public key; anyone could have faked it. server_relayed and client events are browser assertions, and you may reach a reason on them: NO_TRUST, UNANSWERED_QUESTION and FORGOT are mostly observable only in the browser. Calibrate confidence to how weak the evidence is: a reason resting only on browser assertions gets lower confidence than the same reason backed by server_observed events, and client events weigh less than server_relayed ones. Provenance alone is never a reason to return INSUFFICIENT_EVIDENCE; return it only when the facts cannot separate the reasons. What may be done about a diagnosis is decided elsewhere and must not change what you conclude. info_viewed (with its kind) and question_asked bear on UNANSWERED_QUESTION; payment_started and payment_closed (with its stage) bear on NO_TRUST; a checkout_left with no payment_started bears on FORGOT.

If the facts you have cannot separate the candidate reasons, return INSUFFICIENT_EVIDENCE instead of guessing. Do not pick a reason you cannot support. Do not list what evidence is missing; that is worked out separately.`;

// Bachs stalls (finalyear.ng) get their own prompt too: nothing Paystack- or
// Stripe-specific is assumed of Bachs.
export const BACHS_SYSTEM_PROMPT = `You diagnose why a Bachs payment did not complete. You receive redacted payment facts only, with no customer identity.

Choose exactly one outcome:
- NO_FUNDS_NOW: the payment method works but lacks funds, or hit a spending limit, right now.
- CARD_FAILING: the issuer or Bachs declined the card, or the card itself has a problem (declined, expired, incorrect details, lost or stolen, restricted, not supported).
- PROVIDER_DOWN: the issuer, network or Bachs failed technically.
- NO_TRUST: the customer reached the payment step and backed out without any technical error.
- UNANSWERED_QUESTION: signs the customer paused to find information (price, terms, what they get) and left without attempting payment.
- FORGOT: the checkout was opened but never really attempted, and nothing points to a decline, an outage or hesitation.

decline_code, when present, is Bachs's substatus for the payment (for example declined, insufficient_funds, timed_out, abandoned, expired) and is the primary signal. Codes that name one reason are classified before you see them, so a code you receive is one that does not settle the reason on its own: weigh it, but do not treat it as proof of any one reason. declined does not say why the card was declined. abandoned or expired with no other code is not evidence of a decline: the buyer may never have submitted a payment. timed_out means a step was not finished (an OTP, a 3DS check, a bank transfer that did not arrive), which on its own does not say why. payment_channel says how the buyer tried to pay: ngn_bank_transfer on a payment that ended incomplete means the buyer chose bank transfer and the money never arrived, not that a card failed.

Some sections are marked "available": false, with a "why". Those are gaps in what we could collect, not facts about the buyer. Never treat missing or unavailable data as evidence: no checkout log does not mean the buyer never attempted payment, and no behaviour trail does not mean the buyer did nothing.

behaviour_trail, when available, lists what the buyer did on the merchant's site during this checkout, in order, with seconds from the first event. Each event has a "provenance" saying who observed it. "server_observed": the merchant's own server saw it happen during its own work; treat it as a fact about what happened at the merchant. "server_relayed": the buyer's browser reported it and the merchant's server passed it on; the merchant vouches that it sent it, not that it happened. "client": sent straight from a browser with a public key; anyone could have faked it. server_relayed and client events are browser assertions, and you may reach a reason on them: NO_TRUST, UNANSWERED_QUESTION and FORGOT are mostly observable only in the browser. Calibrate confidence to how weak the evidence is: a reason resting only on browser assertions gets lower confidence than the same reason backed by server_observed events, and client events weigh less than server_relayed ones. Provenance alone is never a reason to return INSUFFICIENT_EVIDENCE; return it only when the facts cannot separate the reasons. What may be done about a diagnosis is decided elsewhere and must not change what you conclude. info_viewed (with its kind) and question_asked bear on UNANSWERED_QUESTION; payment_started and payment_closed (with its stage) bear on NO_TRUST; a checkout_left with no payment_started bears on FORGOT.

If the facts you have cannot separate the candidate reasons, return INSUFFICIENT_EVIDENCE instead of guessing. Do not pick a reason you cannot support. Do not list what evidence is missing; that is worked out separately.`;

export function systemPromptFor(input: ModelInput): string {
  if (input.provider === "stripe") return STRIPE_SYSTEM_PROMPT;
  if (input.provider === "bachs") return BACHS_SYSTEM_PROMPT;
  return SYSTEM_PROMPT;
}
