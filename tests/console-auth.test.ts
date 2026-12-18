// Console sign-in: hashed single-use links, rate limit, signed session cookie.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createSignInToken,
  hashToken,
  normaliseEmail,
  readSession,
  redeemSignInToken,
  sessionCookieValue,
  SESSION_TTL_MS,
  type SignInStore,
} from "@/lib/console-auth";
import { sameOrigin } from "@/lib/console-http";

const ENV = { OPADA_CONSOLE_SECRET: "x".repeat(40) };
const USER = "3f2a9c1e-5b7d-4e8a-9c21-7d4e5f6a8b90";
const NOW = new Date("2026-12-18T08:00:00Z");

function memoryStore() {
  const tokens = new Map<string, { email: string; expires_at: string; used_at: string | null; created_at: Date }>();
  const users = new Map<string, string>();
  const store: SignInStore = {
    async recentLinks(email, since) {
      return [...tokens.values()].filter((t) => t.email === email && t.created_at >= since).length;
    },
    async saveToken(row) {
      tokens.set(row.token_hash, { email: row.email, expires_at: row.expires_at, used_at: null, created_at: NOW });
    },
    async spendToken(h, now) {
      const t = tokens.get(h);
      if (!t || t.used_at || new Date(t.expires_at) <= now) return null;
      t.used_at = now.toISOString();
      return t.email;
    },
    async upsertUser(email) {
      if (!users.has(email)) users.set(email, USER);
      return users.get(email)!;
    },
    async userEmail() {
      return null;
    },
  };
  return { store, tokens };
}

describe("sign-in links", () => {
  it("stores only the hash, works once, and expires after 15 minutes", async () => {
    const { store, tokens } = memoryStore();
    const token = (await createSignInToken("a@b.ng", NOW, store))!;
    assert.ok(!tokens.has(token));
    assert.ok(tokens.has(hashToken(token)));
    assert.equal(await redeemSignInToken(token, NOW, store), USER);
    assert.equal(await redeemSignInToken(token, NOW, store), null);
    const late = (await createSignInToken("c@d.ng", NOW, store))!;
    assert.equal(await redeemSignInToken(late, new Date(NOW.getTime() + 16 * 60_000), store), null);
  });
  it("at most 3 links per address per 15 minutes", async () => {
    const { store } = memoryStore();
    for (let i = 0; i < 3; i++) assert.ok(await createSignInToken("a@b.ng", NOW, store));
    assert.equal(await createSignInToken("a@b.ng", NOW, store), null);
  });
  it("garbage tokens are refused without a lookup", async () => {
    const { store } = memoryStore();
    assert.equal(await redeemSignInToken("short", NOW, store), null);
    assert.equal(await redeemSignInToken("", NOW, store), null);
  });
  it("normalises emails", () => {
    assert.equal(normaliseEmail("  Ade@Example.COM "), "ade@example.com");
    assert.equal(normaliseEmail("nope"), null);
  });
});

describe("session cookie", () => {
  it("round-trips, and expires", () => {
    const v = sessionCookieValue(USER, NOW, ENV);
    assert.equal(readSession(v, NOW, ENV), USER);
    assert.equal(readSession(v, new Date(NOW.getTime() + SESSION_TTL_MS + 1), ENV), null);
  });
  it("a changed user id, a different secret or garbage is refused", () => {
    const v = sessionCookieValue(USER, NOW, ENV);
    const forged = v.replace(USER, "00000000-0000-0000-0000-000000000000");
    assert.equal(readSession(forged, NOW, ENV), null);
    assert.equal(readSession(v, NOW, { OPADA_CONSOLE_SECRET: "y".repeat(40) }), null);
    assert.equal(readSession("a.b.c", NOW, ENV), null);
    assert.equal(readSession(undefined, NOW, ENV), null);
  });
  it("no secret set: nobody is signed in", () => {
    assert.equal(readSession(sessionCookieValue(USER, NOW, ENV), NOW, {}), null);
  });
});

describe("same-origin forms", () => {
  const req = (origin: string | null) => new Request("https://paywaken.com/api/console/connect", { method: "POST", headers: origin ? { origin } : {} });
  it("only the site's own pages may post", () => {
    assert.equal(sameOrigin(req("https://paywaken.com")), true);
    assert.equal(sameOrigin(req("https://evil.example")), false);
    assert.equal(sameOrigin(req(null)), false);
  });
});
