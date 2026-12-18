import type { PaymentProvider, ProviderVerification, StallForCheck, StallRow } from "@/lib/payment-provider";
import { storedCredential, type ConnectCheck } from "@/lib/credentials";
import { STRIPE_MERCHANT_FLAG } from "@/lib/merchant";

// --- Which key, for which entrypoint -----------------------------------------
//
// Opada reads Stripe with a RESTRICTED key only (rk_test_ / rk_live_), created
// in the Stripe dashboard with read access to Checkout Sessions and
// PaymentIntents and nothing else. A standard secret key (sk_) can refund,
// cancel and charge, so it is refused outright, whatever else is set: Stripe
// itself then enforces read-only, and the GET allowlist in stripeRequest
// enforces it again on our side.
//
// A live restricted key is accepted under the same conditions as a live
// Paystack key (src/lib/paystack.ts):
//   1. STRIPE_LIVE_READ_ONLY=true is set explicitly;
//   2. for the read-only entrypoints, OPADA_DRY_RUN=true is set explicitly;
//   3. "act" may read with it without OPADA_DRY_RUN: whether it sends is the
//      Mandate's decision (live_approved_at) and OPADA_ACT_LIVE's.
// There is no Stripe webhook entrypoint: Opada polls (no webhook without
// Okunola's sign-off).
//
// Each entrypoint asks for the key once, at startup, under its own name, and
// passes it down. This is the only place the key is read from the
// environment (tests/guards.ts).

export const STRIPE_KEY_VAR = "STRIPE_RESTRICTED_KEY";
export const STRIPE_LIVE_KEY_FLAG = "STRIPE_LIVE_READ_ONLY";
const DRY_RUN_FLAG = "OPADA_DRY_RUN";

export const STRIPE_READ_ENTRYPOINTS = ["stripe-poller", "audit"] as const;
export const STRIPE_ACT_ENTRYPOINT = "act" as const;
export type StripeEntrypoint = (typeof STRIPE_READ_ENTRYPOINTS)[number] | typeof STRIPE_ACT_ENTRYPOINT;

// Never carries the key.
export class StripeKeyRefusedError extends Error {
  constructor(entrypoint: string, why: string) {
    super(`Stripe key refused for ${entrypoint}: ${why}`);
    this.name = "StripeKeyRefusedError";
  }
}

// Whether a Stripe key is configured at all. The act stage runs Stripe only
// when it is; a Stripe stall with no provider configured is never acted on.
export function stripeConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(env[STRIPE_KEY_VAR]?.trim());
}

export function stripeKeyFor(
  entrypoint: StripeEntrypoint,
  env: Record<string, string | undefined> = process.env,
  log: (line: string) => void = (line) => console.warn(line),
): string {
  const key = env[STRIPE_KEY_VAR]?.trim();
  if (!key) throw new StripeKeyRefusedError(entrypoint, `${STRIPE_KEY_VAR} is not set`);
  if (/^sk_/.test(key)) {
    throw new StripeKeyRefusedError(entrypoint, "a standard secret key can move money; use a restricted read-only key (rk_)");
  }
  if (key.startsWith("rk_test_")) return key;
  if (!key.startsWith("rk_live_")) throw new StripeKeyRefusedError(entrypoint, "not a Stripe restricted key");

  if (env[STRIPE_LIVE_KEY_FLAG] !== "true") {
    throw new StripeKeyRefusedError(entrypoint, `a live key needs ${STRIPE_LIVE_KEY_FLAG}=true set explicitly`);
  }
  if (entrypoint === STRIPE_ACT_ENTRYPOINT) {
    log(`[stripe] LIVE restricted key in use by act (reads only; sending is gated by the Mandate)`);
    return key;
  }
  if (!(STRIPE_READ_ENTRYPOINTS as readonly string[]).includes(entrypoint)) {
    throw new StripeKeyRefusedError(entrypoint, `not a Stripe entrypoint`);
  }
  if (env[DRY_RUN_FLAG] !== "true") {
    throw new StripeKeyRefusedError(entrypoint, `refusing to start: live key present and ${DRY_RUN_FLAG} is not explicitly true`);
  }
  log(`[stripe] LIVE restricted key in use by ${entrypoint} (reads only)`);
  return key;
}

// stripe-http:begin
// Every Stripe API call goes through stripeRequest, and only to an endpoint
// on this allowlist. GET only: anything else is refused before a request is
// sent. tests/guards.ts fails on any other Stripe call, on a non-GET entry,
// or on the key being read outside this file.
//
// The API version is pinned per request, so a change to the account's default
// version can't silently change the shapes read here. 2024-06-20 still
// carries PaymentIntent.invoice, which the double-contact rule needs.
const STRIPE_HOST = "api.stripe.com";
export const STRIPE_API_VERSION = "2024-06-20";

export const STRIPE_ALLOWLIST: readonly { method: "GET"; path: RegExp; name: string }[] = [
  { method: "GET", path: /^\/v1\/checkout\/sessions$/, name: "list checkout sessions" },
  { method: "GET", path: /^\/v1\/checkout\/sessions\/cs_[A-Za-z0-9_]+$/, name: "retrieve checkout session" },
  { method: "GET", path: /^\/v1\/payment_intents$/, name: "list payment intents" },
  { method: "GET", path: /^\/v1\/payment_intents\/pi_[A-Za-z0-9_]+$/, name: "retrieve payment intent" },
];

// Names the method and the shape of the path only: ids become ":param", and
// the query string, the key and any customer data never appear.
export class StripeEndpointBlockedError extends Error {
  constructor(
    readonly method: string,
    readonly endpoint: string,
  ) {
    super(`Stripe call blocked: ${method} ${endpoint} is not on the endpoint allowlist (src/lib/stripe.ts)`);
    this.name = "StripeEndpointBlockedError";
  }
}

export class StripeHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "StripeHttpError";
  }
}

export function stripeEndpointShape(path: string): string {
  return (
    path
      .split("?")[0]
      .split("/")
      .map((seg, i) => (i === 0 || /^(v1|[a-z_]+)$/.test(seg) ? seg : ":param"))
      .join("/") || "/"
  );
}

function allowed(method: string, path: string): boolean {
  return STRIPE_ALLOWLIST.some((e) => e.method === method && e.path.test(path));
}

export async function stripeRequest<T>(
  key: string,
  method: string,
  path: string,
  params: Record<string, string> = {},
): Promise<T> {
  const verb = String(method).toUpperCase();
  if (typeof path !== "string" || !path.startsWith("/") || path.includes("..") || path.includes("?") || path.includes("#")) {
    throw new StripeEndpointBlockedError(verb, stripeEndpointShape(String(path)));
  }
  if (!allowed(verb, path)) throw new StripeEndpointBlockedError(verb, stripeEndpointShape(path));

  const url = new URL(path, `https://${STRIPE_HOST}`);
  if (url.host !== STRIPE_HOST || url.protocol !== "https:") {
    throw new StripeEndpointBlockedError(verb, stripeEndpointShape(path));
  }
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);

  const res = await fetch(url, {
    method: verb,
    headers: { Authorization: `Bearer ${key}`, "Stripe-Version": STRIPE_API_VERSION },
    signal: AbortSignal.timeout(30_000),
    cache: "no-store",
    // A redirect could land on an endpoint that isn't on the allowlist.
    redirect: "error",
  });
  const body = (await res.json().catch(() => null)) as (T & { error?: { type?: string } }) | null;
  if (!res.ok || body === null || typeof body !== "object") {
    // Stripe's error message can echo request parameters (an email in a
    // filter), so only the status and error type are kept.
    throw new StripeHttpError(res.status, `Stripe ${verb} ${stripeEndpointShape(path)}: HTTP ${res.status} ${body?.error?.type ?? "unexpected response"}`);
  }
  return body;
}
// stripe-http:end

// --- Shapes read (API version 2024-06-20), only the fields used ---------------

export type StripeLastPaymentError = {
  code?: string | null;
  decline_code?: string | null;
  type?: string | null;
  payment_method?: { billing_details?: { email?: string | null } | null } | null;
};

export type StripeCheckoutSession = {
  id: string;
  object?: string;
  status: "open" | "complete" | "expired" | null;
  payment_status?: string | null;
  mode?: string | null;
  amount_total?: number | null;
  currency?: string | null;
  created: number;
  customer?: string | null;
  customer_email?: string | null;
  customer_details?: { email?: string | null } | null;
  payment_intent?: string | null;
  metadata?: Record<string, string> | null;
  [key: string]: unknown;
};

export type StripePaymentIntent = {
  id: string;
  object?: string;
  status: string;
  amount?: number | null;
  currency?: string | null;
  created: number;
  customer?: string | null;
  receipt_email?: string | null;
  invoice?: string | null;
  last_payment_error?: StripeLastPaymentError | null;
  metadata?: Record<string, string> | null;
  [key: string]: unknown;
};

type StripeList<T> = { object: "list"; data: T[]; has_more: boolean };

const PER_PAGE = 100;
const MAX_PAGES = 50;

// Every item matching `params`. Throws rather than return a partial list.
async function listAll<T extends { id: string }>(key: string, path: string, params: Record<string, string>): Promise<T[]> {
  const all: T[] = [];
  let after: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const query: Record<string, string> = { ...params, limit: String(PER_PAGE) };
    if (after) query.starting_after = after;
    const body = await stripeRequest<StripeList<T>>(key, "GET", path, query);
    if (!body || !Array.isArray(body.data)) throw new Error(`Stripe ${stripeEndpointShape(path)}: data is not an array`);
    all.push(...body.data);
    if (!body.has_more || body.data.length === 0) return all;
    after = body.data[body.data.length - 1].id;
  }
  throw new Error(`Stripe ${stripeEndpointShape(path)}: more than ${MAX_PAGES * PER_PAGE} results`);
}

const unix = (d: Date) => String(Math.floor(d.getTime() / 1000));
const iso = (seconds: number) => new Date(seconds * 1000).toISOString();
const upper = (c: string | null | undefined) => (typeof c === "string" && c ? c.toUpperCase() : null);

// The failure code Stripe gave: the issuer's decline_code when there is one,
// else Stripe's own error code (expired_card, incorrect_cvc, ...). Verbatim.
export function stripeFailureCode(err: StripeLastPaymentError | null | undefined): string | null {
  const v = err?.decline_code || err?.code || null;
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

// --- What is a stall ---------------------------------------------------------
//
// 1. A Checkout Session that EXPIRED unpaid. Stripe sessions live at most 24
//    hours, so the poller looks only at sessions created more than
//    SESSION_SETTLE_MS ago: by then each is complete or expired for good.
// 2. A PaymentIntent in requires_payment_method with a last_payment_error,
//    EXCEPT (double-contact rule):
//      - one with an invoice: a subscription charge. Stripe's own Smart
//        Retries and failed-payment emails already chase it, and Opada can't
//        see what they sent;
//      - one created by a Checkout Session: the session is the stall (it
//        expires and is caught by rule 1), so it is never counted twice.
// Status is never a diagnosis input; it only decides what is a stall.

export const SESSION_SETTLE_MS = 24 * 60 * 60_000 + 5 * 60_000;

export function stallFromSession(s: StripeCheckoutSession): StallRow | null {
  if (!s.id?.startsWith("cs_") || s.status !== "expired" || s.payment_status === "paid") return null;
  if (typeof s.created !== "number") return null;
  return {
    provider: "stripe",
    provider_reference: s.id,
    event_type: "checkout.session.expired",
    source: "poll",
    provider_status: "expired",
    // Stripe's expiry, not an abandonment call of ours. abandoned_by's values
    // name Paystack and Opada only, so it stays null for Stripe.
    abandoned_by: null,
    amount: typeof s.amount_total === "number" ? s.amount_total : null,
    currency: upper(s.currency),
    customer_identifier: s.customer_details?.email ?? s.customer_email ?? null,
    gateway_response: null,
    error_code: null,
    stalled_at: iso(s.created),
    payload: s,
  };
}

export function stallFromPaymentIntent(pi: StripePaymentIntent, cutoff: Date): StallRow | null {
  if (!pi.id?.startsWith("pi_") || pi.status !== "requires_payment_method" || !pi.last_payment_error) return null;
  if (pi.invoice) return null;
  if (typeof pi.created !== "number" || pi.created * 1000 > cutoff.getTime()) return null;
  return {
    provider: "stripe",
    provider_reference: pi.id,
    event_type: "payment_intent.payment_failed",
    source: "poll",
    provider_status: pi.status,
    abandoned_by: null,
    amount: typeof pi.amount === "number" ? pi.amount : null,
    currency: upper(pi.currency),
    customer_identifier: pi.receipt_email ?? pi.last_payment_error.payment_method?.billing_details?.email ?? null,
    gateway_response: null,
    error_code: stripeFailureCode(pi.last_payment_error),
    stalled_at: iso(pi.created),
    payload: pi,
  };
}

const PAID_PI_STATUSES = new Set(["succeeded", "processing", "requires_capture"]);

// --- Stripe behind the PaymentProvider seam ----------------------------------
export function stripeProvider(key: string): PaymentProvider {
  return {
    id: "stripe",
    pollerId: "stripe_payments",
    settleDelayMs: SESSION_SETTLE_MS,

    async listStalls({ from, to }) {
      if (!(from < to)) return { fetched: 0, stalls: [] };
      const created = { "created[gte]": unix(from), "created[lte]": unix(to) };
      const sessions = await listAll<StripeCheckoutSession>(key, "/v1/checkout/sessions", { ...created, status: "expired" });
      const intents = await listAll<StripePaymentIntent>(key, "/v1/payment_intents", created);

      const stalls: StallRow[] = [];
      for (const s of sessions) {
        const row = stallFromSession(s);
        if (row) stalls.push(row);
      }
      for (const pi of intents) {
        const row = stallFromPaymentIntent(pi, to);
        if (!row) continue;
        // Created by a Checkout Session: the session is the stall.
        const owner = await stripeRequest<StripeList<StripeCheckoutSession>>(key, "GET", "/v1/checkout/sessions", {
          payment_intent: pi.id,
          limit: "1",
        });
        if (!Array.isArray(owner?.data)) throw new Error("Stripe sessions by payment intent: data is not an array");
        if (owner.data.length === 0) stalls.push(row);
      }
      return { fetched: sessions.length + intents.length, stalls };
    },

    async verify(stall: StallForCheck): Promise<ProviderVerification> {
      const ref = stall.provider_reference;
      const since = unix(new Date(stall.stalled_at));

      if (ref.startsWith("cs_")) {
        const s = await stripeRequest<StripeCheckoutSession>(key, "GET", `/v1/checkout/sessions/${ref}`);
        const status = s.status ?? "unknown";
        if (status === "complete" || s.payment_status === "paid") return { status, paidReference: ref, rawFailureReason: null };
        // The buyer may have come back and finished on a new session.
        const email = s.customer_details?.email ?? s.customer_email ?? null;
        const filter: Record<string, string> | null = s.customer
          ? { customer: s.customer }
          : email
            ? { "customer_details[email]": email }
            : null;
        if (!filter) {
          throw new Error(`reverify ${stall.id}: session has no customer or email; cannot check for other payments`);
        }
        const done = await listAll<StripeCheckoutSession>(key, "/v1/checkout/sessions", {
          ...filter,
          status: "complete",
          "created[gte]": since,
        });
        const match = done.find((d) => d.id !== ref && d.status === "complete" && (!s.mode || d.mode === s.mode));
        return { status, paidReference: match?.id ?? null, rawFailureReason: null };
      }

      if (ref.startsWith("pi_")) {
        const pi = await stripeRequest<StripePaymentIntent>(key, "GET", `/v1/payment_intents/${ref}`);
        const status = pi.status ?? "unknown";
        const rawFailureReason = stripeFailureCode(pi.last_payment_error);
        if (PAID_PI_STATUSES.has(status)) return { status, paidReference: ref, rawFailureReason };
        const amount = stall.amount ?? pi.amount ?? null;
        const currency = (stall.currency ?? upper(pi.currency))?.toUpperCase() ?? null;
        if (!pi.customer || amount === null || !currency) {
          throw new Error(`reverify ${stall.id}: missing customer, amount or currency; cannot check for other payments`);
        }
        const later = await listAll<StripePaymentIntent>(key, "/v1/payment_intents", { customer: pi.customer, "created[gte]": since });
        const match = later.find(
          (p) => p.id !== ref && PAID_PI_STATUSES.has(p.status) && p.amount === amount && upper(p.currency) === currency,
        );
        return { status, paidReference: match?.id ?? null, rawFailureReason };
      }

      throw new Error(`reverify ${stall.id}: not a Checkout Session or PaymentIntent reference`);
    },

    rawFailureReason(row) {
      return row.error_code;
    },
  };
}

// The env stripeKeyFor reads, with this merchant's stored key (the encrypted key table,
// src/lib/credentials.ts) in place of the env var when one is stored. Every
// check in stripeKeyFor applies to it exactly as to an env key. Nothing stored, or
// storage off (no master key set): the env key, but only for the merchant
// its merchant-id flag names. A stored key that
// fails to decrypt throws, so the entrypoint refuses to start.
export async function stripeEnvFor(
  merchantId: string,
  env: Record<string, string | undefined> = process.env,
  load: typeof storedCredential = storedCredential,
): Promise<Record<string, string | undefined>> {
  const stored = await load("stripe", merchantId, { env });
  if (stored) return { ...env, [STRIPE_KEY_VAR]: stored };
  // The env key belongs only to the merchant its flag names. Any other
  // merchant with nothing stored has no key: never borrow another's.
  if (env[STRIPE_MERCHANT_FLAG]?.trim() === merchantId) return env;
  return { ...env, [STRIPE_KEY_VAR]: undefined };
}

// Connect (Phase 3b): restricted keys only, as stripeKeyFor requires. One
// allowlisted GET proves it can read Checkout Sessions.
export async function checkStripeConnectKey(key: string): Promise<ConnectCheck> {
  const k = key.trim();
  if (/^sk_/.test(k)) return { ok: false, why: "That's a secret key, which can move money. Create a restricted key with Read on Checkout Sessions and PaymentIntents." };
  if (!/^rk_(test|live)_[A-Za-z0-9]+$/.test(k)) return { ok: false, why: "That doesn't look like a Stripe restricted key (it starts with rk_test_ or rk_live_)." };
  try {
    await stripeRequest(k, "GET", "/v1/checkout/sessions", { limit: "1" });
    await stripeRequest(k, "GET", "/v1/payment_intents", { limit: "1" });
    return { ok: true, live: k.startsWith("rk_live_") };
  } catch (err) {
    const status = err instanceof StripeHttpError ? err.status : 0;
    return { ok: false, why: status === 401 || status === 403 ? "Stripe didn't accept that key, or it lacks Read on Checkout Sessions and PaymentIntents." : "Couldn't reach Stripe to check the key. Try again." };
  }
}
