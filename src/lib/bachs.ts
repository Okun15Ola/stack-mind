import type { PaymentProvider, ProviderVerification, StallForCheck, StallRow } from "@/lib/payment-provider";
import { storedCredential, type ConnectCheck } from "@/lib/credentials";
import { BACHS_MERCHANT_FLAG } from "@/lib/merchant";

// --- Which key, for which entrypoint -----------------------------------------
//
// Bachs (finalyear.ng) is read with a SCOPED secret key created in the Bachs
// Developer Portal with one permission only: Payments → Read. Bachs gives a
// scoped key the same sk_live_ / sk_sandbox_ prefix as a full one, so Opada
// cannot tell them apart from the key itself. Three things keep this
// read-only anyway:
//   1. Bachs refuses (403) anything the key's scopes don't cover;
//   2. every call is a GET, and only to the allowlist below;
//   3. tests/guards.ts fails on any other Bachs call, or on the key being read
//      outside this file.
//
// A live key is accepted under the same conditions as a live Paystack or
// Stripe key:
//   1. BACHS_LIVE_READ_ONLY=true is set explicitly (Okunola's statement that
//      the key carries Payments → Read and nothing else);
//   2. for the read-only entrypoints, OPADA_DRY_RUN=true is set explicitly;
//   3. "act" may read with it without OPADA_DRY_RUN: whether it sends is the
//      Mandate's decision (live_approved_at) and OPADA_ACT_LIVE's.
// There is no Bachs webhook entrypoint. Opada polls; finalyear.ng's own
// webhook endpoint at Bachs is never touched.

export const BACHS_KEY_VAR = "BACHS_FINALYEAR_SECRET_KEY";
export const BACHS_LIVE_KEY_FLAG = "BACHS_LIVE_READ_ONLY";
const DRY_RUN_FLAG = "OPADA_DRY_RUN";

export const BACHS_READ_ENTRYPOINTS = ["bachs-poller", "audit"] as const;
export const BACHS_ACT_ENTRYPOINT = "act" as const;
export type BachsEntrypoint = (typeof BACHS_READ_ENTRYPOINTS)[number] | typeof BACHS_ACT_ENTRYPOINT;

// Never carries the key.
export class BachsKeyRefusedError extends Error {
  constructor(entrypoint: string, why: string) {
    super(`Bachs key refused for ${entrypoint}: ${why}`);
    this.name = "BachsKeyRefusedError";
  }
}

export function bachsConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(env[BACHS_KEY_VAR]?.trim());
}

export type BachsKey = { key: string; host: string };

export function bachsKeyFor(
  entrypoint: BachsEntrypoint,
  env: Record<string, string | undefined> = process.env,
  log: (line: string) => void = (line) => console.warn(line),
): BachsKey {
  const key = env[BACHS_KEY_VAR]?.trim();
  if (!key) throw new BachsKeyRefusedError(entrypoint, `${BACHS_KEY_VAR} is not set`);
  if (key.startsWith("sk_sandbox_")) return { key, host: BACHS_SANDBOX_HOST };
  if (!key.startsWith("sk_live_")) throw new BachsKeyRefusedError(entrypoint, "not a Bachs secret key");

  if (env[BACHS_LIVE_KEY_FLAG] !== "true") {
    throw new BachsKeyRefusedError(entrypoint, `a live key needs ${BACHS_LIVE_KEY_FLAG}=true set explicitly`);
  }
  if (entrypoint === BACHS_ACT_ENTRYPOINT) {
    log(`[bachs] LIVE scoped key in use by act (reads only; sending is gated by the Mandate)`);
    return { key, host: BACHS_LIVE_HOST };
  }
  if (!(BACHS_READ_ENTRYPOINTS as readonly string[]).includes(entrypoint)) {
    throw new BachsKeyRefusedError(entrypoint, `not a Bachs entrypoint`);
  }
  if (env[DRY_RUN_FLAG] !== "true") {
    throw new BachsKeyRefusedError(entrypoint, `refusing to start: live key present and ${DRY_RUN_FLAG} is not explicitly true`);
  }
  log(`[bachs] LIVE scoped key in use by ${entrypoint} (reads only)`);
  return { key, host: BACHS_LIVE_HOST };
}

// bachs-http:begin
// Every Bachs API call goes through bachsRequest, and only to an endpoint on
// this allowlist. GET only: anything else is refused before a request is
// sent. tests/guards.ts fails on any other Bachs call, on a non-GET entry, or
// on the key being read outside this file.
const BACHS_LIVE_HOST = "api.bachs.io";
const BACHS_SANDBOX_HOST = "sandbox-api.bachs.io";
const BACHS_HOSTS: readonly string[] = [BACHS_LIVE_HOST, BACHS_SANDBOX_HOST];

export const BACHS_ALLOWLIST: readonly { method: "GET"; path: RegExp; name: string }[] = [
  { method: "GET", path: /^\/v1\/payments$/, name: "list payments" },
];

export class BachsEndpointBlockedError extends Error {
  constructor(
    readonly method: string,
    readonly endpoint: string,
  ) {
    super(`Bachs call blocked: ${method} ${endpoint} is not on the endpoint allowlist (src/lib/bachs.ts)`);
    this.name = "BachsEndpointBlockedError";
  }
}

export class BachsHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "BachsHttpError";
  }
}

export function bachsEndpointShape(path: string): string {
  return (
    path
      .split("?")[0]
      .split("/")
      .map((seg, i) => (i === 0 || /^(v1|[a-z_-]+)$/.test(seg) ? seg : ":param"))
      .join("/") || "/"
  );
}

function allowed(method: string, path: string): boolean {
  return BACHS_ALLOWLIST.some((e) => e.method === method && e.path.test(path));
}

export async function bachsRequest<T>(
  auth: BachsKey,
  method: string,
  path: string,
  params: Record<string, string> = {},
): Promise<T> {
  const verb = String(method).toUpperCase();
  if (typeof path !== "string" || !path.startsWith("/") || path.includes("..") || path.includes("?") || path.includes("#")) {
    throw new BachsEndpointBlockedError(verb, bachsEndpointShape(String(path)));
  }
  if (!allowed(verb, path)) throw new BachsEndpointBlockedError(verb, bachsEndpointShape(path));
  if (!BACHS_HOSTS.includes(auth.host)) throw new BachsEndpointBlockedError(verb, bachsEndpointShape(path));

  const url = new URL(path, `https://${auth.host}`);
  if (url.host !== auth.host || url.protocol !== "https:") {
    throw new BachsEndpointBlockedError(verb, bachsEndpointShape(path));
  }
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);

  const res = await fetch(url, {
    method: verb,
    headers: { Authorization: `Bearer ${auth.key}`, Accept: "application/json" },
    signal: AbortSignal.timeout(30_000),
    cache: "no-store",
    // A redirect could land on an endpoint that isn't on the allowlist.
    redirect: "error",
  });
  const body = (await res.json().catch(() => null)) as (T & { error_code?: string }) | null;
  if (!res.ok || body === null || typeof body !== "object") {
    // Bachs's `detail` can echo request data, so only the status and code are kept.
    throw new BachsHttpError(res.status, `Bachs ${verb} ${bachsEndpointShape(path)}: HTTP ${res.status} ${body?.error_code ?? "unexpected response"}`);
  }
  return body;
}
// bachs-http:end

// --- Shapes read, only the fields used ----------------------------------------
//
// Bachs's docs name payment statuses two ways: the list reference uses
// failed / expired / cancelled / succeeded / underpaid ..., the statuses guide
// uses open / incomplete (substatus abandoned, expired) / failed (substatus
// declined, insufficient_funds, timed_out). Both are read. Anything not
// recognised is neither a stall nor paid: verify throws on it rather than
// guess, and the poller logs it (status words only, never buyer data).

export type BachsPayment = {
  id?: string;
  reference?: string | null;
  status?: string | null;
  substatus?: string | null;
  amount?: string | number | null;
  currency?: string | null;
  customer_email?: string | null;
  customer_name?: string | null;
  meta?: Record<string, unknown> | null;
  metadata?: Record<string, unknown> | null;
  created_at?: string | null;
  transaction_date?: string | null;
  [key: string]: unknown;
};

type BachsList = {
  items?: BachsPayment[];
  data?: BachsPayment[];
  pagination?: { next_cursor?: string | null; has_more?: boolean } | null;
  next_cursor?: string | null;
  has_more?: boolean;
};

const PER_PAGE = 100;
const MAX_PAGES = 30;

// Every payment on the account, newest pages first as Bachs returns them.
// /v1/payments has no date filter, so the window is applied here. Throws
// rather than return a partial list.
async function listPayments(auth: BachsKey): Promise<BachsPayment[]> {
  const all: BachsPayment[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const query: Record<string, string> = { limit: String(PER_PAGE) };
    if (cursor) query.cursor = cursor;
    const body: BachsList = await bachsRequest<BachsList>(auth, "GET", "/v1/payments", query);
    const items = Array.isArray(body.items) ? body.items : Array.isArray(body.data) ? body.data : null;
    if (!items) throw new Error("Bachs /v1/payments: no items array");
    all.push(...items);
    const next = body.pagination?.next_cursor ?? body.next_cursor ?? null;
    const more = body.pagination?.has_more ?? body.has_more ?? false;
    if (!more || !next || items.length === 0) return all;
    cursor = next;
  }
  throw new Error(`Bachs /v1/payments: more than ${MAX_PAGES * PER_PAGE} payments`);
}

const lower = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().toLowerCase() : null);
const upper = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().toUpperCase() : null);

// Bachs amounts are decimal strings at the currency's precision ("42.00").
// Opada stores minor units, like Paystack.
export function bachsAmountMinor(v: unknown): number | null {
  const s = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim() : "";
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const [whole, frac = ""] = s.split(".");
  return Number(whole) * 100 + Number(frac.padEnd(2, "0"));
}

// The merchant's own reference: the one finalyear.ng passed when it opened
// the checkout (words_<uuid>). Bachs may keep it on the payment itself or in
// its metadata; its own ids (ref_, chk_) are not it.
export function merchantReference(p: BachsPayment): string | null {
  const meta = (p.metadata ?? p.meta ?? {}) as Record<string, unknown>;
  const candidates = [meta.reference, p.reference, p.merchant_reference];
  for (const c of candidates) {
    if (typeof c === "string" && c.trim() && !/^(ref|chk|pay)_/.test(c.trim())) return c.trim();
  }
  return null;
}

export function bachsCreatedAt(p: BachsPayment): Date | null {
  const raw = p.created_at ?? p.transaction_date ?? null;
  const t = typeof raw === "string" ? Date.parse(raw) : NaN;
  return Number.isFinite(t) ? new Date(t) : null;
}

const PAID = new Set(["succeeded", "accepted", "overpaid", "paid", "completed", "complete", "processing"]);
// Not a stall and not to be chased: the money is in, or a person is already
// handling it (finalyear.ng flags underpaid top-ups for manual review).
const SETTLED_OTHERWISE = new Set(["underpaid", "refunded", "partially_refunded", "auto_refunded", "disputed"]);
const UNPAID_FINAL = new Set(["failed", "expired", "cancelled", "canceled", "incomplete", "abandoned"]);
const STILL_OPEN = new Set(["open", "created", "pending"]);

export type BachsState = "paid" | "settled_otherwise" | "unpaid_final" | "open" | "unknown";

export function bachsState(p: BachsPayment): BachsState {
  const s = lower(p.status);
  if (!s) return "unknown";
  if (PAID.has(s)) return "paid";
  if (SETTLED_OTHERWISE.has(s)) return "settled_otherwise";
  if (UNPAID_FINAL.has(s)) return "unpaid_final";
  if (STILL_OPEN.has(s)) return "open";
  return "unknown";
}

// Bachs's reason for the failure. The payments list leaves `substatus` empty
// and puts the reason in `failure_message`, a fixed sentence per reason
// (seen live 17 Dec 2026: "The payment was declined. Try again or use another
// payment method."). Known sentences become codes, matched on their opening
// words; an unknown one is kept verbatim (trimmed), never guessed at.
const FAILURE_MESSAGES: readonly [RegExp, string][] = [
  [/^the payment was declined\b/i, "declined"],
  [/^insufficient funds\b|\binsufficient funds\b/i, "insufficient_funds"],
];

export function bachsFailureCode(p: BachsPayment): string | null {
  for (const v of [p.substatus, p.failure_reason, p.status_reason, p.decline_reason]) {
    if (typeof v === "string" && v.trim()) return v.trim().toLowerCase();
  }
  const msg = typeof p.failure_message === "string" ? p.failure_message.trim() : "";
  if (!msg) return null;
  for (const [re, code] of FAILURE_MESSAGES) if (re.test(msg)) return code;
  return msg.slice(0, 200);
}

// How the buyer tried to pay: ngn_card, ngn_bank_transfer, usd_card.
export function bachsPaymentMethod(p: BachsPayment): string | null {
  const pm = p.payment_method;
  if (typeof pm === "string") return pm.trim().toLowerCase() || null;
  if (pm && typeof pm === "object" && typeof (pm as Record<string, unknown>).type === "string") {
    return ((pm as Record<string, unknown>).type as string).trim().toLowerCase() || null;
  }
  return null;
}

export function bachsEmail(p: BachsPayment): string | null {
  const details = (p.customer_details ?? p.customer) as Record<string, unknown> | null | undefined;
  const v = p.customer_email ?? (details && typeof details === "object" ? details.email : null);
  return typeof v === "string" && v.includes("@") ? v.trim() : null;
}

// --- What is a stall ---------------------------------------------------------
//
// A payment that ENDED unpaid: failed (no attempt left), or expired /
// incomplete (the checkout closed without payment). An open payment with a
// failed attempt is not yet a stall: the buyer can still pay in the same
// checkout, and it is caught once it ends.
//
// Bachs doesn't document how long a checkout stays open, and /v1/payments has
// no date filter, so each poll looks back LATE_FINAL_MS before its window:
// a payment that ended late is still picked up. The poller stores each stall
// once (ignoreDuplicates).
export const LATE_FINAL_MS = 24 * 60 * 60_000;

export function stallFromBachsPayment(p: BachsPayment, from: Date, to: Date): StallRow | null {
  if (bachsState(p) !== "unpaid_final") return null;
  const reference = merchantReference(p);
  const created = bachsCreatedAt(p);
  if (!reference || !created) return null;
  if (created.getTime() < from.getTime() - LATE_FINAL_MS || created.getTime() > to.getTime()) return null;
  return {
    provider: "bachs",
    provider_reference: reference,
    event_type: `payment.${lower(p.status)}`,
    source: "poll",
    provider_status: lower(p.status),
    abandoned_by: null,
    amount: bachsAmountMinor(p.amount),
    currency: upper(p.currency),
    customer_identifier: bachsEmail(p),
    gateway_response: null,
    error_code: bachsFailureCode(p),
    stalled_at: created.toISOString(),
    payload: p,
  };
}

// What Bachs returned, as status words and field names only: never values
// that could identify a buyer. For the first live runs, to confirm the shape.
export function bachsShape(payments: BachsPayment[]): { statuses: Record<string, number>; fields: string[]; withReference: number } {
  const statuses: Record<string, number> = {};
  const fields = new Set<string>();
  let withReference = 0;
  for (const p of payments) {
    const key = `${lower(p.status) ?? "none"}/${lower(p.substatus) ?? "-"}`;
    statuses[key] = (statuses[key] ?? 0) + 1;
    for (const f of Object.keys(p)) fields.add(f);
    if (merchantReference(p)) withReference++;
  }
  return { statuses, fields: [...fields].sort(), withReference };
}

// --- Bachs behind the PaymentProvider seam -----------------------------------
export function bachsProvider(auth: BachsKey, log: (line: string) => void = (l) => console.log(l)): PaymentProvider {
  return {
    id: "bachs",
    pollerId: "bachs_payments",

    async listStalls({ from, to }) {
      if (!(from < to)) return { fetched: 0, stalls: [] };
      const payments = await listPayments(auth);
      log(`[bachs] shape ${JSON.stringify(bachsShape(payments))}`);
      const stalls: StallRow[] = [];
      for (const p of payments) {
        const row = stallFromBachsPayment(p, from, to);
        if (row) stalls.push(row);
      }
      return { fetched: payments.length, stalls };
    },

    async verify(stall: StallForCheck): Promise<ProviderVerification> {
      const payments = await listPayments(auth);
      const mine = payments.filter((p) => merchantReference(p) === stall.provider_reference);
      if (mine.length === 0) throw new Error(`reverify ${stall.id}: payment not found at Bachs; cannot rule out that it was paid`);
      const states = mine.map(bachsState);
      if (states.includes("unknown")) throw new Error(`reverify ${stall.id}: unrecognised Bachs status; not guessing`);
      const latest = mine[0];
      const status = lower(latest.status) ?? "unknown";
      const rawFailureReason = bachsFailureCode(latest);
      if (states.some((s) => s === "paid" || s === "settled_otherwise")) {
        return { status, paidReference: stall.provider_reference, rawFailureReason };
      }
      if (states.includes("open")) {
        // The buyer is back on the same checkout. Never chase someone
        // mid-payment, and don't call it paid either: throw, so this run
        // leaves it alone and the next check sees how it ended.
        throw new Error(`reverify ${stall.id}: a payment on this reference is still open at Bachs`);
      }

      // The buyer may have come back and paid on a new checkout: the same
      // email, the same amount and currency, created after this one.
      const email = bachsEmail(latest)?.toLowerCase() ?? null;
      if (!email) throw new Error(`reverify ${stall.id}: no buyer email at Bachs; cannot check for other payments`);
      const since = new Date(stall.stalled_at).getTime();
      const amount = stall.amount ?? bachsAmountMinor(latest.amount);
      const currency = (stall.currency ?? upper(latest.currency)) ?? null;
      const later = payments.find((p) => {
        const created = bachsCreatedAt(p);
        return (
          merchantReference(p) !== stall.provider_reference &&
          bachsEmail(p)?.toLowerCase() === email &&
          created !== null &&
          created.getTime() >= since &&
          (bachsState(p) === "paid" || bachsState(p) === "open") &&
          bachsAmountMinor(p.amount) === amount &&
          upper(p.currency) === currency
        );
      });
      return { status, paidReference: later ? (merchantReference(later) ?? stall.provider_reference) : null, rawFailureReason };
    },

    rawFailureReason(row) {
      return row.error_code;
    },
  };
}

// The env bachsKeyFor reads, with this merchant's stored key (the encrypted key table,
// src/lib/credentials.ts) in place of the env var when one is stored. Every
// check in bachsKeyFor applies to it exactly as to an env key. Nothing stored, or
// storage off (no master key set): the env key, but only for the merchant
// its merchant-id flag names. A stored key that
// fails to decrypt throws, so the entrypoint refuses to start.
export async function bachsEnvFor(
  merchantId: string,
  env: Record<string, string | undefined> = process.env,
  load: typeof storedCredential = storedCredential,
): Promise<Record<string, string | undefined>> {
  const stored = await load("bachs", merchantId, { env });
  if (stored) return { ...env, [BACHS_KEY_VAR]: stored };
  // The env key belongs only to the merchant its flag names. Any other
  // merchant with nothing stored has no key: never borrow another's.
  if (env[BACHS_MERCHANT_FLAG]?.trim() === merchantId) return env;
  return { ...env, [BACHS_KEY_VAR]: undefined };
}

// Connect (Phase 3b): a Bachs scoped key looks exactly like a full one, so
// the scope can't be checked from outside. The console makes the merchant
// confirm they set Payments → Read only; this checks the format and that the
// key can list payments.
export async function checkBachsConnectKey(key: string): Promise<ConnectCheck> {
  const k = key.trim();
  if (!/^sk_(live|sandbox)_[A-Za-z0-9_]+$/.test(k)) return { ok: false, why: "That doesn't look like a Bachs key (it starts with sk_live_ or sk_sandbox_)." };
  const auth: BachsKey = { key: k, host: k.startsWith("sk_sandbox_") ? BACHS_SANDBOX_HOST : BACHS_LIVE_HOST };
  try {
    await bachsRequest(auth, "GET", "/v1/payments", { limit: "1" });
    return { ok: true, live: k.startsWith("sk_live_") };
  } catch (err) {
    const status = err instanceof BachsHttpError ? err.status : 0;
    return { ok: false, why: status === 401 || status === 403 ? "Bachs didn't accept that key, or it can't read Payments." : "Couldn't reach Bachs to check the key. Try again." };
  }
}
