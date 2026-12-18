// The source-scanning guards, as plain functions over (path, text) pairs, so
// they can be run both on the real tree and on negative fixtures
// (tests/guard-fixtures.test.ts). A guard with no test proving it bites is
// not a guard.
//
// The guards scan RAW source text. They deliberately do not strip comments:
// an earlier comment-stripper treated the "//" in "https://" as a comment and
// hid the rest of the line, so a direct Paystack call slipped through. With no
// stripper there is nothing to get wrong; a comment that trips a guard should
// just be reworded.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

export type SourceFile = { path: string; text: string };

export function readTree(...dirs: string[]): SourceFile[] {
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return walk(path);
      return /\.(ts|tsx|mts|js|mjs)$/.test(name) ? [path] : [];
    });
  return dirs.flatMap(walk).map((path) => ({ path, text: readFileSync(path, "utf8") }));
}

// Removes the text between `// <name>:begin` and `// <name>:end`. Returns null
// if the markers are missing or out of order, which is itself a violation.
function withoutBlock(text: string, name: string): string | null {
  const begin = text.indexOf(`// ${name}:begin`);
  const end = text.indexOf(`// ${name}:end`);
  if (begin < 0 || end <= begin) return null;
  return text.slice(0, begin) + text.slice(end);
}

function linesMatching(file: SourceFile, text: string, re: RegExp): string[] {
  return text.split("\n").flatMap((line, i) => (re.test(line) ? [`${file.path}:${i + 1}: ${line.trim()}`] : []));
}

// --- Paystack: every call goes through paystackRequest() -----------------------

export const PAYSTACK_FILE = join("src", "lib", "paystack.ts");

export function paystackGuardViolations(files: SourceFile[]): string[] {
  const out: string[] = [];
  for (const file of files) {
    const isClient = file.path === PAYSTACK_FILE;
    let scanned = file.text;
    if (isClient) {
      const outside = withoutBlock(file.text, "paystack-http");
      if (outside === null) {
        out.push(`${file.path}: paystack-http:begin/end markers missing`);
        continue;
      }
      scanned = outside;
      const fetches = (file.text.match(/\bfetch\s*\(/g) ?? []).length;
      if (fetches !== 1) out.push(`${file.path}: expected exactly one fetch(, found ${fetches}`);
      out.push(...linesMatching(file, outside, /\bfetch\s*\(/).map((l) => `fetch outside paystackRequest(): ${l}`));
    }
    out.push(...linesMatching(file, scanned, /paystack\.co\b/).map((l) => `Paystack API host outside paystackRequest(): ${l}`));
    if (!isClient) {
      out.push(
        ...linesMatching(file, file.text, /process\.env(\.PAYSTACK_SECRET_KEY\b|\[\s*["'`]PAYSTACK_SECRET_KEY)/).map(
          (l) => `PAYSTACK_SECRET_KEY read outside paystack.ts: ${l}`,
        ),
      );
    }
  }
  return out;
}

export const EXPECTED_ALLOWLIST = ["GET list transactions", "GET verify transaction"];

export function allowlistViolations(
  entries: readonly { method: string; name: string }[],
  expected: readonly string[] = EXPECTED_ALLOWLIST,
): string[] {
  const out: string[] = [];
  const got = entries.map((e) => `${e.method} ${e.name}`);
  if (JSON.stringify(got) !== JSON.stringify(expected)) {
    out.push(`allowlist changed: expected ${JSON.stringify(expected)}, got ${JSON.stringify(got)}`);
  }
  for (const e of entries) if (e.method !== "GET") out.push(`non-GET allowlist entry: ${e.method} ${e.name}`);
  return out;
}

// --- Stripe: every call goes through stripeRequest(), GET only ------------------
// A Stripe secret key can refund and charge. Opada uses a restricted
// read-only key, and on top of that: one fetch, inside stripe-http in
// src/lib/stripe.ts; stripeRequest() only from that file and only with a
// literal "GET"; no Stripe SDK (it would bypass the allowlist); the key's
// variable named nowhere else.

export const STRIPE_FILE = join("src", "lib", "stripe.ts");
const STRIPE_KEY_NAMES = /\bSTRIPE_(?:RESTRICTED|SECRET|API)_KEY\b/;

export function stripeGuardViolations(files: SourceFile[]): string[] {
  const out: string[] = [];
  for (const file of files) {
    const isClient = file.path === STRIPE_FILE;
    let scanned = file.text;
    if (isClient) {
      const outside = withoutBlock(file.text, "stripe-http");
      if (outside === null) {
        out.push(`${file.path}: stripe-http:begin/end markers missing`);
        continue;
      }
      scanned = outside;
      const fetches = (file.text.match(/\bfetch\s*\(/g) ?? []).length;
      if (fetches !== 1) out.push(`${file.path}: expected exactly one fetch(, found ${fetches}`);
      out.push(...linesMatching(file, outside, /\bfetch\s*\(/).map((l) => `fetch outside stripeRequest(): ${l}`));
      // Every call names its method as the literal "GET".
      const calls = file.text
        .split("\n")
        .map((line, i) => ({ line, n: i + 1 }))
        .filter(({ line }) => /\bstripeRequest\s*(?:<[^()]*>)?\s*\(/.test(line) && !/function\s+stripeRequest\b/.test(line));
      for (const { line, n } of calls) {
        const m = line.match(/\bstripeRequest\s*(?:<[^()]*>)?\s*\(\s*\w+\s*,\s*["'`]([A-Za-z]+)["'`]/);
        if (!m) out.push(`${file.path}:${n}: stripeRequest() must be called with the method as a literal on the same line`);
        else if (m[1] !== "GET") out.push(`${file.path}:${n}: non-GET Stripe call (${m[1]})`);
      }
    } else {
      out.push(...linesMatching(file, file.text, /\bstripeRequest\b/).map((l) => `stripeRequest() used outside stripe.ts: ${l}`));
      out.push(...linesMatching(file, file.text, STRIPE_KEY_NAMES).map((l) => `Stripe key read outside stripe.ts: ${l}`));
    }
    out.push(...linesMatching(file, scanned, /api\.stripe\.com|stripe\.com\/v1/).map((l) => `Stripe API host outside stripeRequest(): ${l}`));
    out.push(
      ...linesMatching(file, file.text, /from\s+["'`]stripe(?:\/[^"'`]*)?["'`]|require\(\s*["'`]stripe["'`]\s*\)|import\(\s*["'`]stripe["'`]\s*\)/).map(
        (l) => `Stripe SDK imported (bypasses the allowlist): ${l}`,
      ),
    );
  }
  return out;
}

export const EXPECTED_STRIPE_ALLOWLIST = [
  "GET list checkout sessions",
  "GET retrieve checkout session",
  "GET list payment intents",
  "GET retrieve payment intent",
];

// Which Stripe entrypoint each file is. Only these may call stripeKeyFor(),
// each only with its own name, as a string literal.
export const STRIPE_ENTRYPOINT_FILES: Record<string, string> = {
  [join("src", "app", "api", "cron", "poll-stripe", "route.ts")]: "stripe-poller",
  [join("src", "app", "api", "cron", "act", "route.ts")]: "act",
  [join("src", "app", "api", "console", "audit", "route.ts")]: "audit",
};

export function stripeEntrypointViolations(files: SourceFile[]): string[] {
  const out: string[] = [];
  for (const file of files) {
    const own = STRIPE_ENTRYPOINT_FILES[file.path];
    const calls = file.text
      .split("\n")
      .map((line, i) => ({ line, n: i + 1 }))
      .filter(({ line }) => /\bstripeKeyFor\s*\(/.test(line) && !/function\s+stripeKeyFor\s*\(/.test(line));
    for (const { line, n } of calls) {
      const m = line.match(/\bstripeKeyFor\s*\(\s*["'`]([a-z-]+)["'`]\s*[,)]/);
      if (!own) out.push(`${file.path}:${n}: stripeKeyFor() called outside a named Stripe entrypoint`);
      else if (!m) out.push(`${file.path}:${n}: stripeKeyFor() must be called with a string literal`);
      else if (m[1] !== own) out.push(`${file.path}:${n}: ${file.path} is "${own}" but asks for the Stripe key as "${m[1]}"`);
    }
    if (own && calls.length === 0) out.push(`${file.path}: entrypoint "${own}" never calls stripeKeyFor("${own}")`);
  }
  return out;
}

// --- Bachs: every call goes through bachsRequest(), GET only ------------------
// A Bachs secret key can charge and pay out. Opada uses a key scoped to
// Payments → Read, and on top of that: one fetch, inside bachs-http in
// src/lib/bachs.ts; bachsRequest() only from that file and only with a
// literal "GET"; no Bachs SDK (it would bypass the allowlist); the key's
// variable named nowhere else.

export const BACHS_FILE = join("src", "lib", "bachs.ts");
const BACHS_KEY_NAMES = /\bBACHS_[A-Z_]*(?:SECRET|API)_KEY\b/;

export function bachsGuardViolations(files: SourceFile[]): string[] {
  const out: string[] = [];
  for (const file of files) {
    const isClient = file.path === BACHS_FILE;
    let scanned = file.text;
    if (isClient) {
      const outside = withoutBlock(file.text, "bachs-http");
      if (outside === null) {
        out.push(`${file.path}: bachs-http:begin/end markers missing`);
        continue;
      }
      scanned = outside;
      const fetches = (file.text.match(/\bfetch\s*\(/g) ?? []).length;
      if (fetches !== 1) out.push(`${file.path}: expected exactly one fetch(, found ${fetches}`);
      out.push(...linesMatching(file, outside, /\bfetch\s*\(/).map((l) => `fetch outside bachsRequest(): ${l}`));
      // Every call names its method as the literal "GET".
      const calls = file.text
        .split("\n")
        .map((line, i) => ({ line, n: i + 1 }))
        .filter(({ line }) => /\bbachsRequest\s*(?:<[^()]*>)?\s*\(/.test(line) && !/function\s+bachsRequest\b/.test(line));
      for (const { line, n } of calls) {
        const m = line.match(/\bbachsRequest\s*(?:<[^()]*>)?\s*\(\s*\w+\s*,\s*["'`]([A-Za-z]+)["'`]/);
        if (!m) out.push(`${file.path}:${n}: bachsRequest() must be called with the method as a literal on the same line`);
        else if (m[1] !== "GET") out.push(`${file.path}:${n}: non-GET Bachs call (${m[1]})`);
      }
    } else {
      out.push(...linesMatching(file, file.text, /\bbachsRequest\b/).map((l) => `bachsRequest() used outside bachs.ts: ${l}`));
      out.push(...linesMatching(file, file.text, BACHS_KEY_NAMES).map((l) => `Bachs key read outside bachs.ts: ${l}`));
    }
    out.push(...linesMatching(file, scanned, /api\.bachs\.io/).map((l) => `Bachs API host outside bachsRequest(): ${l}`));
    out.push(
      ...linesMatching(file, file.text, /from\s+["'`]bachs(?:\/[^"'`]*)?["'`]|require\(\s*["'`]bachs["'`]\s*\)|import\(\s*["'`]bachs["'`]\s*\)/).map(
        (l) => `Bachs SDK imported (bypasses the allowlist): ${l}`,
      ),
    );
  }
  return out;
}

export const EXPECTED_BACHS_ALLOWLIST = [
  "GET list payments",
];

// Which Bachs entrypoint each file is. Only these may call bachsKeyFor(),
// each only with its own name, as a string literal.
export const BACHS_ENTRYPOINT_FILES: Record<string, string> = {
  [join("src", "app", "api", "cron", "poll-bachs", "route.ts")]: "bachs-poller",
  [join("src", "app", "api", "cron", "act", "route.ts")]: "act",
  [join("src", "app", "api", "console", "audit", "route.ts")]: "audit",
};

export function bachsEntrypointViolations(files: SourceFile[]): string[] {
  const out: string[] = [];
  for (const file of files) {
    const own = BACHS_ENTRYPOINT_FILES[file.path];
    const calls = file.text
      .split("\n")
      .map((line, i) => ({ line, n: i + 1 }))
      .filter(({ line }) => /\bbachsKeyFor\s*\(/.test(line) && !/function\s+bachsKeyFor\s*\(/.test(line));
    for (const { line, n } of calls) {
      const m = line.match(/\bbachsKeyFor\s*\(\s*["'`]([a-z-]+)["'`]\s*[,)]/);
      if (!own) out.push(`${file.path}:${n}: bachsKeyFor() called outside a named Bachs entrypoint`);
      else if (!m) out.push(`${file.path}:${n}: bachsKeyFor() must be called with a string literal`);
      else if (m[1] !== own) out.push(`${file.path}:${n}: ${file.path} is "${own}" but asks for the Bachs key as "${m[1]}"`);
    }
    if (own && calls.length === 0) out.push(`${file.path}: entrypoint "${own}" never calls bachsKeyFor("${own}")`);
  }
  return out;
}

// --- Section availability: decided only in section() ---------------------------

export const REDACT_FILE = join("src", "lib", "redact.ts");

export function availabilityGuardViolations(files: SourceFile[]): string[] {
  const out: string[] = [];
  for (const file of files) {
    let scanned = file.text;
    if (file.path === REDACT_FILE) {
      const outside = withoutBlock(file.text, "availability");
      if (outside === null) {
        out.push(`${file.path}: availability:begin/end markers missing`);
        continue;
      }
      scanned = outside;
    }
    out.push(...linesMatching(file, scanned, /\bavailable\s*:\s*(true|false)\b/).map((l) => `availability decided outside section(): ${l}`));
  }
  return out;
}

// Every object-valued field of a built model input must carry `available`.
export function sectionsMissingAvailability(input: Record<string, unknown>): string[] {
  return Object.entries(input)
    .filter(([, v]) => v !== null && typeof v === "object" && !Array.isArray(v) && !("available" in (v as object)))
    .map(([k]) => `section "${k}" was built without section()`);
}

// --- Live Paystack key: only the named read-only entrypoints -------------------

export const EXPECTED_LIVE_ENTRYPOINTS = ["poller", "diagnose-stall", "compare-models", "export-test-set", "audit"];

export function liveEntrypointViolations(list: readonly string[]): string[] {
  const out: string[] = [];
  if (JSON.stringify([...list]) !== JSON.stringify(EXPECTED_LIVE_ENTRYPOINTS)) {
    out.push(`live-key entrypoints changed: expected ${JSON.stringify(EXPECTED_LIVE_ENTRYPOINTS)}, got ${JSON.stringify(list)}`);
  }
  if (list.includes("webhook")) out.push("the webhook handler must never accept a live key");
  return out;
}

// Which entrypoint each file is. Only these files may call paystackKeyFor(),
// each only with its own name, as a string literal.
export const ENTRYPOINT_FILES: Record<string, string> = {
  [join("src", "app", "api", "cron", "poll-paystack", "route.ts")]: "poller",
  [join("src", "app", "api", "webhooks", "paystack", "route.ts")]: "webhook",
  [join("scripts", "poll.ts")]: "poller",
  [join("scripts", "diagnose-stall.ts")]: "diagnose-stall",
  [join("scripts", "compare-models.ts")]: "compare-models",
  [join("scripts", "export-test-set.mts")]: "export-test-set",
  [join("src", "app", "api", "cron", "act", "route.ts")]: "act",
  [join("src", "app", "api", "console", "audit", "route.ts")]: "audit",
};

export function entrypointNamingViolations(files: SourceFile[]): string[] {
  const out: string[] = [];
  for (const file of files) {
    const own = ENTRYPOINT_FILES[file.path];
    const calls = file.text
      .split("\n")
      .map((line, i) => ({ line, n: i + 1 }))
      .filter(({ line }) => /\bpaystackKeyFor\s*\(/.test(line) && !/function\s+paystackKeyFor\s*\(/.test(line));
    for (const { line, n } of calls) {
      const m = line.match(/\bpaystackKeyFor\s*\(\s*["'`]([a-z-]+)["'`]\s*[,)]/);
      if (!own) out.push(`${file.path}:${n}: paystackKeyFor() called outside a named entrypoint`);
      else if (!m) out.push(`${file.path}:${n}: paystackKeyFor() must be called with a string literal`);
      else if (m[1] !== own) out.push(`${file.path}:${n}: ${file.path} is "${own}" but asks for the key as "${m[1]}"`);
    }
    if (own && calls.length === 0) out.push(`${file.path}: entrypoint "${own}" never calls paystackKeyFor("${own}")`);
  }
  return out;
}

// --- Retention: the purge runs in pg_cron, never from app code -----------------
// Retention must not ride on the cron poller (or any app path). App code may
// only CHECK the purge (behaviour_retention_status), never run it.

export function purgeCallViolations(files: SourceFile[]): string[] {
  return files.flatMap((f) =>
    f.text
      .split("\n")
      .flatMap((line, i) => (/purge_behaviour_events/.test(line) ? [`${f.path}:${i + 1}: purge called from app code: ${line.trim()}`] : [])),
  );
}

// --- Merchant scope: the trail join and the act stage filter by merchant ------
// Migration 0009 lifted the single-merchant gate. What replaces it: every
// query that reads one merchant's data filters by that merchant's id in the
// query itself. Without the filter, one merchant's behaviour trail would feed
// another merchant's diagnosis, and one merchant's rules or contact cap would
// apply to another merchant's buyers.

export const DIAGNOSE_FILE = join("src", "lib", "diagnose.ts");
export const ACT_FILE = join("src", "lib", "act.ts");

// What each file must filter, and how: method name -> the parameter holding
// the merchant id.
const MERCHANT_SCOPED: Record<string, Record<string, string>> = {
  [DIAGNOSE_FILE]: { loadBehaviourEvents: "merchantId" },
  [ACT_FILE]: { loadRules: "merchantId", candidateStalls: "merchantId", recentContacts: "merchantId" },
};

// The body of `async name(...)` up to the next method in the same object, or
// the end of the object.
function methodBody(text: string, name: string): string | null {
  const start = text.indexOf(`async ${name}(`);
  if (start < 0) return null;
  const rest = text.slice(start + 1);
  const ends = [rest.indexOf("\n    async "), rest.indexOf("\n  };")].filter((i) => i >= 0);
  return rest.slice(0, ends.length ? Math.min(...ends) : undefined);
}

export function merchantScopeViolations(files: SourceFile[]): string[] {
  const out: string[] = [];
  for (const [path, methods] of Object.entries(MERCHANT_SCOPED)) {
    const file = files.find((f) => f.path === path);
    if (!file) {
      out.push(`${path} not found`);
      continue;
    }
    for (const [name, param] of Object.entries(methods)) {
      const body = methodBody(file.text, name);
      if (body === null) {
        out.push(`${path}: ${name}() implementation not found`);
        continue;
      }
      if (!body.startsWith(`sync ${name}(${param}`)) out.push(`${path}: ${name}() must take the merchant id (${param}) first`);
      if (!body.includes(`.eq("merchant_id", ${param})`)) out.push(`${path}: ${name}() queries without .eq("merchant_id", ${param})`);
    }
  }
  // The join passes the STALL's merchant, not anything else.
  const diag = files.find((f) => f.path === DIAGNOSE_FILE);
  if (diag) {
    const fnStart = diag.text.indexOf("async function loadTrail(");
    if (fnStart < 0) out.push(`${DIAGNOSE_FILE}: loadTrail() not found`);
    else if (!diag.text.slice(fnStart).includes(".loadBehaviourEvents(row.merchant_id,")) {
      out.push(`${DIAGNOSE_FILE}: loadTrail() must load events for the stall's merchant (row.merchant_id)`);
    }
  }
  return out;
}

// --- First-hand table: browser-originated evidence never qualifies -------------
// FIRST_HAND_FOR_REASON (src/lib/first-hand.ts) may list only Paystack fields
// Opada fetched and server_observed events that bear on a reason. Never
// server_relayed, client or the provider-relayed checkout log; never
// payment_started or checkout_started, which say nothing about why.

const NEVER_FIRST_HAND = /relayed|client|checkout_log|paystack:log|stripe:log|bachs:log|server_observed:(payment_started|checkout_started)|browser/;

export function firstHandTableViolations(types: readonly string[], table: Record<string, readonly string[]>): string[] {
  const out: string[] = [];
  for (const t of types) {
    if (!/^(paystack|stripe|bachs|server_observed):[a-z_]+$/.test(t)) out.push(`first-hand type "${t}" is neither a provider field nor a server_observed event`);
    if (NEVER_FIRST_HAND.test(t)) out.push(`"${t}" can never be first-hand evidence`);
  }
  for (const [reason, list] of Object.entries(table)) {
    for (const t of list) {
      if (!types.includes(t)) out.push(`${reason} lists "${t}", which isn't a declared first-hand type`);
      if (NEVER_FIRST_HAND.test(t)) out.push(`${reason} lists "${t}", which can never be first-hand evidence`);
    }
  }
  if ((table.INSUFFICIENT_EVIDENCE ?? []).length) out.push("INSUFFICIENT_EVIDENCE must list no first-hand evidence: it maps to no action");
  return out;
}

// The diagnosis layer decides WHY; the Mandate decides what may be done.
// Provenance restricts action only in src/lib/first-hand.ts (Ask-once). A
// model instruction that turns weak provenance into INSUFFICIENT_EVIDENCE
// would make the behaviour trail unable to establish NO_TRUST,
// UNANSWERED_QUESTION or FORGOT at all, and would freeze #10's metric.
const PROVENANCE_VETO = [
  /never establish/i,
  /only (?:browser|relayed|client)[^.]*\bINSUFFICIENT_EVIDENCE/i,
  /(?:browser|relayed|client)[^.]*(?:cannot|can ?not|can't|must not|may not)[^.]*(?:establish|support|reach|conclude)/i,
  /INSUFFICIENT_EVIDENCE[^.]*(?:if|when|unless)[^.]*(?:server_observed|first-hand|browser assertion)/i,
];

export function provenanceVetoViolations(texts: Record<string, string>): string[] {
  const out: string[] = [];
  for (const [name, text] of Object.entries(texts))
    for (const re of PROVENANCE_VETO) if (re.test(text)) out.push(`${name}: provenance used as a diagnosis veto (${re})`);
  return out;
}

// --- Email: one sender, and the Mandate is read-only to app code ---------------

export const MAILER_FILE = join("src", "lib", "mailer.ts");

// Only src/lib/mailer.ts may load an email transport.
export function mailerImportViolations(files: SourceFile[]): string[] {
  return files
    .filter((f) => f.path !== MAILER_FILE)
    .flatMap((f) => linesMatching(f, f.text, /["'`](nodemailer|resend|@sendgrid\/mail|mailgun\.js|postmark)["'`]/));
}

// The owner writes the Mandate; Kemi never does. Any write to mandate_rules or
// merchant_profile from app code is a violation: a chain that names the table
// and then calls a write method within the next few lines, or raw SQL writing
// to it.
export function mandateWriteViolations(files: SourceFile[]): string[] {
  const out: string[] = [];
  for (const f of files) {
    const lines = f.text.split("\n");
    lines.forEach((line, i) => {
      if (/(insert\s+into|update|delete\s+from)\s+(public\.)?(mandate_rules|merchant_profile)\b/i.test(line)) {
        out.push(`${f.path}:${i + 1}: SQL write to the Mandate: ${line.trim()}`);
      }
      if (/from\(\s*["'`](mandate_rules|merchant_profile)["'`]\s*\)/.test(line)) {
        const chain = lines.slice(i, i + 6).join("\n").split(";")[0];
        if (/\.(insert|update|upsert|delete)\s*\(/.test(chain)) out.push(`${f.path}:${i + 1}: app code writes to the Mandate: ${line.trim()}`);
      }
    });
  }
  return out;
}

// --- WhatsApp: one sender -------------------------------------------------------

export const WHATSAPP_FILE = join("src", "lib", "whatsapp.ts");

// Only src/lib/whatsapp.ts may reach Meta's Graph API (graph.facebook.com),
// however the host is written.
export function whatsAppGraphViolations(files: SourceFile[]): string[] {
  return files
    .filter((f) => f.path !== WHATSAPP_FILE)
    .flatMap((f) => linesMatching(f, f.text, /graph\s*\.\s*facebook\s*\.\s*com|["'`]graph["'`]\s*\+\s*["'`]\.facebook/i));
}

// --- Stored merchant keys (src/lib/credentials.ts, migration 0024) ---------------

export const CREDENTIALS_FILE = join("src", "lib", "credentials.ts");
export const STORE_KEY_SCRIPT = join("scripts", "store-key.ts");
export const CONNECT_ROUTE = join("src", "app", "api", "console", "connect", "route.ts");
const PROVIDER_FILES = [PAYSTACK_FILE, STRIPE_FILE, BACHS_FILE];

// Only the provider files may ask for a decrypted key, and they pass it
// straight into their own key checks. Only credentials.ts decrypts, names the
// table or the master-key variable. Only the operator's store-key script saves.
export function credentialViolations(files: SourceFile[]): string[] {
  const rules: { re: RegExp; allowed: string[]; what: string }[] = [
    { re: /\bstoredCredential\s*\(/, allowed: [CREDENTIALS_FILE, ...PROVIDER_FILES], what: "storedCredential() outside the provider files" },
    { re: /\bdecryptCredential\s*\(/, allowed: [CREDENTIALS_FILE], what: "decryptCredential() outside credentials.ts" },
    { re: /\bsaveCredential\s*\(/, allowed: [CREDENTIALS_FILE, STORE_KEY_SCRIPT, CONNECT_ROUTE], what: "saveCredential() outside the store-key script and the console's Connect route" },
    { re: /merchant_credentials/, allowed: [CREDENTIALS_FILE], what: "merchant_credentials named outside credentials.ts" },
    { re: /OPADA_CREDENTIALS_KEY/, allowed: [CREDENTIALS_FILE], what: "OPADA_CREDENTIALS_KEY named outside credentials.ts" },
  ];
  const out: string[] = [];
  for (const file of files) {
    file.text.split("\n").forEach((line, i) => {
      for (const r of rules) {
        if (r.allowed.includes(file.path)) continue;
        if (r.re.test(line) && !/\bfunction\s+(storedCredential|decryptCredential|saveCredential)\s*\(/.test(line)) {
          out.push(`${file.path}:${i + 1}: ${r.what}`);
        }
      }
    });
  }
  return out;
}
