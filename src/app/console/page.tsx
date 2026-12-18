import { cookies } from "next/headers";
import { connection } from "next/server";
import { Suspense } from "react";
import { redirect } from "next/navigation";
import { readSession, SESSION_COOKIE } from "@/lib/console-auth";
import { connectedKeys } from "@/lib/credentials";
import { merchantsForUser } from "@/lib/onboarding";
import { Banner, button, input, note, Shell } from "./shell";

export const metadata = { title: "Console · Paywaken" };

const PROVIDER_NAMES = { paystack: "Paystack", stripe: "Stripe", bachs: "Bachs" } as const;

// Request-time reads (cookie, query) sit inside Suspense, as Cache Components
// requires; the shell prerenders.
export default function Console({ searchParams }: PageProps<"/console">) {
  return (
    <Suspense fallback={<Shell title="Paywaken"><p>Loading…</p></Shell>}>
      <ConsoleBody searchParams={searchParams} />
    </Suspense>
  );
}

async function ConsoleBody({ searchParams }: Pick<PageProps<"/console">, "searchParams">) {
  await connection();
  const userId = readSession((await cookies()).get(SESSION_COOKIE)?.value, new Date());
  if (!userId) redirect("/console/sign-in");
  const q = await searchParams;
  const error = typeof q.error === "string" ? q.error : null;
  const connected = typeof q.connected === "string" ? q.connected : null;
  const [merchantId] = await merchantsForUser(userId);

  if (!merchantId) {
    return (
      <Shell title="Set up your business">
        {error ? <Banner kind="error">{error}</Banner> : null}
        <p className={note}>
          Kemi starts in <strong>dry-run</strong>: she works out what she would send, and nothing reaches a customer until you switch a rule on yourself.
        </p>
        <form method="post" action="/api/console/onboard" className="space-y-4">
          <label className="block text-sm font-medium">
            Business name (what your customers know you as)
            <input className={input} name="displayName" required minLength={2} maxLength={60} />
          </label>
          <label className="block text-sm font-medium">
            Checkout or pricing page (where a customer goes to pay again)
            <input className={input} name="retryUrl" type="url" required placeholder="https://" />
          </label>
          <label className="block text-sm font-medium">
            Payment reference prefix
            <input className={input} name="referencePrefix" required pattern="[A-Za-z0-9_-]{2,32}" placeholder="e.g. order_" />
            <span className={`${note} mt-1 block`}>The start of the references your site gives payments. Kemi only acts on those.</span>
          </label>
          <input type="hidden" name="timezone" value="Africa/Lagos" />
          <button className={button} type="submit">Create my account</button>
        </form>
        <SignOut />
      </Shell>
    );
  }

  const keys = await connectedKeys(merchantId);
  return (
    <Shell title="Connect your payments">
      {error ? <Banner kind="error">{error}</Banner> : null}
      {connected ? <Banner kind="ok">{PROVIDER_NAMES[connected as keyof typeof PROVIDER_NAMES] ?? "Provider"} connected. Kemi starts reading on her next run.</Banner> : null}

      {keys.length > 0 ? (
        <ul className="divide-y divide-zinc-200 rounded-md border border-zinc-200 font-mono text-sm">
          {keys.map((k) => (
            <li key={k.provider} className="flex justify-between px-3 py-2">
              <span>{PROVIDER_NAMES[k.provider]}</span>
              <span className="text-zinc-500">key ending …{k.key_hint}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className={note}>Nothing connected yet.</p>
      )}

      <form method="post" action="/api/console/connect" className="space-y-4" autoComplete="off">
        <input type="hidden" name="merchantId" value={merchantId} />
        <label className="block text-sm font-medium">
          Payment provider
          <select className={input} name="provider" required defaultValue="">
            <option value="" disabled>Choose…</option>
            <option value="paystack">Paystack (restricted key, rk_…)</option>
            <option value="stripe">Stripe (restricted key, rk_…)</option>
            <option value="bachs">Bachs (Payments → Read key)</option>
          </select>
        </label>
        <label className="block text-sm font-medium">
          Read-only key
          <input className={`${input} font-mono`} name="key" type="password" required autoComplete="off" spellCheck={false} />
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="readOnlyConfirmed" className="mt-1" />
          <span>For Bachs: I set this key to Payments → Read and nothing else.</span>
        </label>
        <button className={button} type="submit">Check and connect</button>
      </form>

      <details className={note}>
        <summary className="cursor-pointer font-medium text-zinc-800">How to make a read-only key</summary>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>Paystack: Settings → API Keys → create a restricted key with Read on Transactions only. Paywaken never accepts a secret key (sk_), because it can move money.</li>
          <li>Stripe: Developers → API keys → Create restricted key, with Read on Checkout Sessions and PaymentIntents only.</li>
          <li>Bachs: Developer Portal → API keys → new key with Payments → Read only.</li>
        </ul>
        <p className="mt-2">Kemi only ever reads. Your key is checked, then stored encrypted; only its last 4 characters are shown here.</p>
      </details>
      <SignOut />
    </Shell>
  );
}

function SignOut() {
  return (
    <form method="post" action="/api/console/sign-out">
      <button type="submit" className="text-sm text-zinc-500 underline">Sign out</button>
    </form>
  );
}
