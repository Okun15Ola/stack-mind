import { createHash, createHmac, timingSafeEqual } from "node:crypto";

// Buyer contact helpers. Opada never stores or logs a buyer's address for
// these: suppressions and the contact cap work on a sha256 of the
// lower-cased, trimmed email.

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export function emailOrNull(identifier: string | null | undefined): string | null {
  const v = identifier?.trim().toLowerCase();
  return v && EMAIL.test(v) ? v : null;
}

export function emailHash(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

// The contact cap. A code constant on purpose: no Mandate rule, permission or
// env var can raise it (docs/brief.md, "Every customer has a cap").
export const CONTACT_CAP = { messages: 1, windowDays: 3 } as const;

// --- Unsubscribe links -------------------------------------------------------
// The token carries the email HASH and an HMAC over it, so the link reveals no
// address and can't be forged for another buyer.

const MIN_SECRET = 32;

function secret(env: Record<string, string | undefined>): string {
  const s = env.OPADA_UNSUBSCRIBE_SECRET;
  if (!s || s.length < MIN_SECRET) throw new Error(`OPADA_UNSUBSCRIBE_SECRET must be set (at least ${MIN_SECRET} characters)`);
  return s;
}

function mac(hash: string, key: string): string {
  return createHmac("sha256", key).update(`unsubscribe.${hash}`).digest("base64url");
}

export function unsubscribeToken(hash: string, env: Record<string, string | undefined> = process.env): string {
  return `${hash}.${mac(hash, secret(env))}`;
}

// The hash, if the token is genuine; null otherwise. Never throws on bad input.
export function verifyUnsubscribeToken(token: string | null, env: Record<string, string | undefined> = process.env): string | null {
  if (!token) return null;
  const m = token.match(/^([0-9a-f]{64})\.([A-Za-z0-9_-]{43})$/);
  if (!m) return null;
  const expected = Buffer.from(mac(m[1], secret(env)));
  const given = Buffer.from(m[2]);
  return expected.length === given.length && timingSafeEqual(expected, given) ? m[1] : null;
}

// `merchantBase`: the merchant's own https origin, when its site forwards
// /api/v1/unsubscribe to Opada (merchant_profile.unsubscribe_base_url), so
// the buyer only ever sees the merchant's domain.
export function unsubscribeUrl(
  hash: string,
  env: Record<string, string | undefined> = process.env,
  merchantBase: string | null = null,
): string {
  const base = (merchantBase || env.OPADA_PUBLIC_URL)?.replace(/\/+$/, "");
  if (!base || !base.startsWith("https://")) throw new Error("OPADA_PUBLIC_URL (or the merchant's unsubscribe_base_url) must be an https address");
  return `${base}/api/v1/unsubscribe?t=${encodeURIComponent(unsubscribeToken(hash, env))}`;
}

// --- Quiet hours -------------------------------------------------------------

export function localHour(now: Date, timezone: string): number {
  const h = new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone: timezone }).format(now);
  return Number(h);
}

// True when a Standing email may go out now.
export function withinSendingHours(now: Date, p: { quiet_end_hour: number; quiet_start_hour: number; timezone: string }): boolean {
  const h = localHour(now, p.timezone);
  return h >= p.quiet_end_hour && h < p.quiet_start_hour;
}
