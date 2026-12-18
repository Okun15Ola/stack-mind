import { cookies } from "next/headers";
import { connection } from "next/server";
import { Suspense } from "react";
import { redirect } from "next/navigation";
import { readSession, SESSION_COOKIE } from "@/lib/console-auth";
import { supabaseAuditStore, type AuditSummary } from "@/lib/audit";
import { connectedKeys } from "@/lib/credentials";
import { formatAmount } from "@/lib/remedies";
import { merchantsForUser } from "@/lib/onboarding";
import { Banner, button, input, note, Shell } from "./shell";

export const metadata = { title: "Console · Paywaken" };

const PROVIDER_NAMES = { paystack: "Paystack", stripe: "Stripe", bachs: "Bachs" } as const;
const PROVIDER_CHOICES = [
  { id: "paystack", mark: "ps", color: "#0677A8" },
  { id: "stripe", mark: "S", color: "#635BFF" },
  { id: "bachs", mark: "B", color: "#C2410C" },
] as const;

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
      <Shell title="Set up your business" intro="Two minutes. Then connect your payments.">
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

  const [keys, audits] = await Promise.all([connectedKeys(merchantId), supabaseAuditStore().latest(merchantId)]);
  const auditStarted = q.audit === "started";
  return (
    <Shell title="Connect your payments" intro="Kemi only needs the provider you already use.">
      {error ? <Banner kind="error">{error}</Banner> : null}
      {connected ? <Banner kind="ok">{PROVIDER_NAMES[connected as keyof typeof PROVIDER_NAMES] ?? "Provider"} connected. Kemi starts reading on her next run.</Banner> : null}

      {keys.length > 0 ? (
        <ul className="divide-y divide-line rounded-xl border border-line text-sm">
          {keys.map((k) => (
            <li key={k.provider} className="flex justify-between px-4 py-3">
              <span>{PROVIDER_NAMES[k.provider]}</span>
              <span className="text-muted">key ending …{k.key_hint}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className={note}>Nothing connected yet.</p>
      )}

      {auditStarted ? <Banner kind="ok">Audit started. It takes up to a minute: refresh this page to see it.</Banner> : null}
      {keys.length > 0 ? (
        <section className="space-y-3">
          <h2 className="font-[family-name:var(--font-display)] text-xl font-extrabold tracking-[-0.02em]">Your 30-day audit</h2>
          <p className={note}>Kemi reads your last 30 days and shows what she would have done. Nobody is contacted.</p>
          <div className="flex flex-wrap gap-2">
            {keys.map((k) => (
              <form key={k.provider} method="post" action="/api/console/audit">
                <input type="hidden" name="merchantId" value={merchantId} />
                <input type="hidden" name="provider" value={k.provider} />
                <button className={button} type="submit">Run audit ({PROVIDER_NAMES[k.provider]})</button>
              </form>
            ))}
          </div>
          {audits.slice(0, 3).map((a) => (
            <AuditCard key={a.id} provider={a.provider} status={a.status} startedAt={a.started_at} summary={a.summary} />
          ))}
        </section>
      ) : null}

      <form method="post" action="/api/console/connect" className="space-y-4" autoComplete="off">
        <input type="hidden" name="merchantId" value={merchantId} />
        <fieldset>
          <legend className="text-sm font-semibold">Where do you take payments?</legend>
          <div className="mt-2 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            {PROVIDER_CHOICES.map((p) => (
              <label key={p.id} className="flex cursor-pointer items-center gap-3 rounded-[14px] border-[1.5px] border-line px-4 py-3.5 font-medium has-[:checked]:border-green has-[:checked]:bg-green-soft/50 has-[:focus-visible]:outline has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-green">
                <input type="radio" name="provider" value={p.id} required className="sr-only" />
                <span aria-hidden="true" className="grid size-[34px] flex-none place-items-center rounded-[10px] text-[15px] font-bold text-white" style={{ background: p.color }}>{p.mark}</span>
                {PROVIDER_NAMES[p.id]}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="rounded-2xl bg-mist p-5 text-[15px]">
          <p className="font-semibold">Paywaken will be able to</p>
          <ul className="mt-3 grid gap-x-5 gap-y-2.5 sm:grid-cols-2">
            <li className="flex gap-2.5"><span aria-hidden="true" className="text-green-deep">✓</span>See payments and whether they finished</li>
            <li className="flex gap-2.5 text-muted"><span aria-hidden="true">✕</span><span><span className="sr-only">Not: </span>Move money or refund</span></li>
            <li className="flex gap-2.5"><span aria-hidden="true" className="text-green-deep">✓</span>See why a payment failed</li>
            <li className="flex gap-2.5 text-muted"><span aria-hidden="true">✕</span><span><span className="sr-only">Not: </span>Message anyone without your say-so</span></li>
          </ul>
        </div>
        <label className="block text-sm font-medium">
          Read-only key
          <input className={`${input} tracking-wide`} name="key" type="password" required autoComplete="off" spellCheck={false} />
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="readOnlyConfirmed" className="mt-1" />
          <span>For Bachs: I set this key to Payments → Read and nothing else.</span>
        </label>
        <p className={note}>We check it with one read, store it encrypted and only ever show its last 4 characters.</p>
        <button className={button} type="submit">Check and connect</button>
      </form>

      <details className={note}>
        <summary className="cursor-pointer font-semibold text-ink">How to make a read-only key</summary>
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
      <button type="submit" className="text-sm text-muted underline hover:text-ink">Sign out</button>
    </form>
  );
}

const money = (m: Record<string, number>) =>
  Object.entries(m)
    .map(([c, v]) => formatAmount(v, c))
    .filter(Boolean)
    .join(" + ") || "₦0";

const REASON_NAMES: Record<string, string> = {
  CARD_FAILING: "Card declined",
  NO_FUNDS_NOW: "Not enough money at the time",
  FORGOT: "Left before finishing",
  NO_TRUST: "Unsure about paying",
  UNANSWERED_QUESTION: "Had a question",
  PROVIDER_DOWN: "Payment provider problem",
  UNCLEAR: "Not clear from the payment alone",
};

function AuditCard({ provider, status, startedAt, summary }: { provider: string; status: string; startedAt: string; summary: AuditSummary | null }) {
  const when = new Date(startedAt).toLocaleString("en-NG", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Lagos" });
  if (status === "running") return <p className={note}>Audit from {when}: still running…</p>;
  if (status === "failed" || !summary) return <p className={note}>Audit from {when} didn&apos;t finish. Try running it again.</p>;
  const s = summary;
  const rows: [string, string][] = [
    ["Unfinished payments", `${s.unfinished.count} · ${money(s.unfinished.amount)}`],
    ["Paid later on their own (Kemi stays quiet)", `${s.paid_on_their_own.count} · ${money(s.paid_on_their_own.amount)}`],
    ["Kemi would have messaged", `${s.would_message.count} · ${money(s.would_message.amount)}`],
    ["Outside your reference prefix (ignored)", String(s.out_of_scope)],
  ];
  return (
    <div className="rounded-2xl border border-line p-5 text-sm">
      <p className="text-sm text-muted">{PROVIDER_NAMES[provider as keyof typeof PROVIDER_NAMES] ?? provider}, last {s.days} days, run {when}</p>
      <dl className="mt-3 divide-y divide-line">
        {rows.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-4 py-1.5">
            <dt>{k}</dt>
            <dd className="tabular-nums">{v}</dd>
          </div>
        ))}
      </dl>
      {Object.keys(s.by_reason).length > 0 ? (
        <p className="mt-3">
          Why they stopped:{" "}
          {Object.entries(s.by_reason)
            .sort((a, b) => b[1] - a[1])
            .map(([r, n]) => `${REASON_NAMES[r] ?? r} (${n})`)
            .join(", ")}
        </p>
      ) : null}
      {s.prefixes.length > 0 ? (
        <p className={`${note} mt-2`}>References seen: {s.prefixes.map((p) => `${p.prefix} (${p.count})`).join(", ")}</p>
      ) : null}
      <p className={`${note} mt-2`}>
        An estimate: reasons come from the payment details alone, and sending limits aren&apos;t applied.
        {s.not_rechecked > 0 ? ` ${s.not_rechecked} payments weren't re-checked for a later payment.` : ""}
      </p>
    </div>
  );
}
