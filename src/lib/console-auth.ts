import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { supabaseAdmin } from "@/lib/supabase-admin";

// Merchant console sign-in by email link (Phase 3b, migration 0027).
//
// - A link carries a random 32-byte token; only its SHA-256 is stored. It is
//   single use and expires after 15 minutes. At most 3 links per email per
//   15 minutes.
// - Opening the link shows a button; the token is spent only on POST, because
//   email scanners open every link (the same reason as /api/v1/feedback).
// - The session is an HttpOnly cookie: "<user id>.<expiry>.<HMAC>" under
//   OPADA_CONSOLE_SECRET. Nothing secret is in it; it can't be forged
//   without the secret. 30 days.
// - Emails never reach logs or error messages.

export const SESSION_COOKIE = "pw_session";
export const TOKEN_TTL_MS = 15 * 60_000;
export const SESSION_TTL_MS = 30 * 86_400_000;
const MAX_LINKS_PER_WINDOW = 3;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export class SignInError extends Error {
  constructor(why: string) {
    super(why);
    this.name = "SignInError";
  }
}

export function normaliseEmail(raw: string): string | null {
  const email = raw?.trim().toLowerCase() ?? "";
  return EMAIL.test(email) && email.length <= 254 ? email : null;
}

export const hashToken = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");

function secret(env: Record<string, string | undefined>): Buffer {
  const raw = env.OPADA_CONSOLE_SECRET?.trim();
  if (!raw || raw.length < 32) throw new SignInError("OPADA_CONSOLE_SECRET must be set (32+ characters)");
  return Buffer.from(raw, "utf8");
}

const sign = (payload: string, env: Record<string, string | undefined>) =>
  createHmac("sha256", secret(env)).update(`session.${payload}`).digest("base64url");

export function sessionCookieValue(userId: string, now: Date, env: Record<string, string | undefined> = process.env): string {
  const payload = `${userId}.${now.getTime() + SESSION_TTL_MS}`;
  return `${payload}.${sign(payload, env)}`;
}

// The signed-in user's id, or null. Never throws on a bad cookie.
export function readSession(value: string | undefined, now: Date, env: Record<string, string | undefined> = process.env): string | null {
  if (!value) return null;
  const parts = value.split(".");
  if (parts.length !== 3) return null;
  const [userId, expiry, mac] = parts;
  if (!/^[0-9a-f-]{36}$/.test(userId) || !/^\d+$/.test(expiry)) return null;
  let expected: string;
  try {
    expected = sign(`${userId}.${expiry}`, env);
  } catch {
    return null;
  }
  const a = Buffer.from(mac);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  if (Number(expiry) < now.getTime()) return null;
  return userId;
}

export interface SignInStore {
  recentLinks(email: string, since: Date): Promise<number>;
  saveToken(row: { token_hash: string; email: string; expires_at: string }): Promise<void>;
  // Marks the token used if it is unused and unexpired; returns its email, or null.
  spendToken(tokenHash: string, now: Date): Promise<string | null>;
  upsertUser(email: string, now: Date): Promise<string>;
  userEmail(userId: string): Promise<string | null>;
}

export function supabaseSignInStore(): SignInStore {
  const db = () => supabaseAdmin();
  return {
    async recentLinks(email, since) {
      const { count, error } = await db().from("sign_in_tokens").select("token_hash", { count: "exact", head: true }).eq("email", email).gte("created_at", since.toISOString());
      if (error) throw new SignInError(`sign-in store (${error.code ?? "db error"})`);
      return count ?? 0;
    },
    async saveToken(row) {
      const { error } = await db().from("sign_in_tokens").insert(row);
      if (error) throw new SignInError(`sign-in store (${error.code ?? "db error"})`);
    },
    async spendToken(tokenHash, now) {
      const { data, error } = await db()
        .from("sign_in_tokens")
        .update({ used_at: now.toISOString() })
        .eq("token_hash", tokenHash)
        .is("used_at", null)
        .gt("expires_at", now.toISOString())
        .select("email");
      if (error) throw new SignInError(`sign-in store (${error.code ?? "db error"})`);
      return ((data ?? []) as { email: string }[])[0]?.email ?? null;
    },
    async upsertUser(email, now) {
      const { data, error } = await db()
        .from("console_users")
        .upsert({ email, last_sign_in_at: now.toISOString() }, { onConflict: "email" })
        .select("id")
        .single();
      if (error || !data) throw new SignInError(`sign-in store (${error?.code ?? "db error"})`);
      return (data as { id: string }).id;
    },
    async userEmail(userId) {
      const { data, error } = await db().from("console_users").select("email").eq("id", userId).maybeSingle();
      if (error) throw new SignInError(`sign-in store (${error.code ?? "db error"})`);
      return (data as { email: string } | null)?.email ?? null;
    },
  };
}

// Makes a link token for this email, or null when too many were asked for
// recently (the caller answers the same either way, so this can't be used to
// learn anything about an address).
export async function createSignInToken(email: string, now: Date, store: SignInStore = supabaseSignInStore()): Promise<string | null> {
  if ((await store.recentLinks(email, new Date(now.getTime() - TOKEN_TTL_MS))) >= MAX_LINKS_PER_WINDOW) return null;
  const token = randomBytes(32).toString("base64url");
  await store.saveToken({ token_hash: hashToken(token), email, expires_at: new Date(now.getTime() + TOKEN_TTL_MS).toISOString() });
  return token;
}

// Spends the token and returns the user id, or null for an unknown, used or expired link.
export async function redeemSignInToken(token: string, now: Date, store: SignInStore = supabaseSignInStore()): Promise<string | null> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token ?? "")) return null;
  const email = await store.spendToken(hashToken(token), now);
  if (!email) return null;
  return store.upsertUser(email, now);
}

export function signInEmail(link: string): { subject: string; text: string; html: string } {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  return {
    subject: "Your Paywaken sign-in link",
    text: `Sign in to Paywaken:\n\n${link}\n\nThe link works once, for 15 minutes. If you didn't ask for it, ignore this email.`,
    html: `<p>Sign in to Paywaken:</p><p><a href="${esc(link)}">Sign in</a></p><p>The link works once, for 15 minutes. If you didn't ask for it, ignore this email.</p>`,
  };
}
