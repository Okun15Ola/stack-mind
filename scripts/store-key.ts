// Stores a merchant's payment-provider key in the database, encrypted
// (src/lib/credentials.ts, migration 0024).
//
//   npm run store-key -- --merchant finalyear --provider bachs
//
// Run on the operator's own machine, with the master key (see .env.example),
// SUPABASE_URL and SUPABASE_SECRET_KEY in .env.local. The key is typed at a
// hidden prompt: never pass it as an argument (it would land in shell
// history), and never paste it into a chat. Only its last 4 characters are
// printed. A second run for the same merchant and provider replaces the key.
//
// The prefix is checked here only to catch a wrong paste; the real checks
// (read-only flags, restricted keys, live vs test) run in the provider's own
// key function at every startup, exactly as for an env key.

import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { parseArgs } from "node:util";
import { CREDENTIAL_PROVIDERS, saveCredential, type CredentialProvider } from "@/lib/credentials";
import { MERCHANT_ID_PATTERN } from "@/lib/merchant";

const PREFIXES: Record<CredentialProvider, RegExp> = {
  paystack: /^sk_(test|live)_[A-Za-z0-9]+$/,
  stripe: /^rk_(test|live)_[A-Za-z0-9]+$/,
  bachs: /^sk_(live|sandbox)_[A-Za-z0-9_]+$/,
};

function fail(message: string): never {
  console.error(`store-key: ${message}`);
  process.exit(1);
}

function hiddenPrompt(question: string): Promise<string> {
  let muted = false;
  const output = new Writable({
    write(chunk, _enc, cb) {
      if (!muted) process.stdout.write(chunk);
      cb();
    },
  });
  const rl = createInterface({ input: process.stdin, output, terminal: true });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      process.stdout.write("\n");
      resolve(answer.trim());
    });
    muted = true;
  });
}

async function main() {
  const { values } = parseArgs({ options: { merchant: { type: "string" }, provider: { type: "string" } } });
  const merchant = values.merchant?.trim() ?? "";
  const provider = values.provider?.trim() as CredentialProvider;
  if (!MERCHANT_ID_PATTERN.test(merchant)) fail("--merchant <id> is required (the id in public.merchants)");
  if (!CREDENTIAL_PROVIDERS.includes(provider)) fail(`--provider must be one of ${CREDENTIAL_PROVIDERS.join(", ")}`);

  const secret = await hiddenPrompt(`${provider} key for ${merchant} (hidden): `);
  if (!PREFIXES[provider].test(secret)) {
    fail(
      provider === "stripe"
        ? "that isn't a Stripe restricted key (rk_test_ or rk_live_). Opada refuses standard secret keys."
        : `that doesn't look like a ${provider} secret key`,
    );
  }
  const { hint } = await saveCredential(provider, merchant, secret);
  console.log(`Stored the ${provider} key for ${merchant} (ending …${hint}). It is used from the next run.`);
}

main().catch((err) => fail(err instanceof Error ? err.message : "unknown error"));
