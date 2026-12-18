import Link from "next/link";
import { CustomerLogos } from "./_site/customers";
import { KemiFilm } from "./_site/kemi-film";
import { SiteFooter } from "./_site/footer";
import { SiteNav } from "./_site/nav";

// The public homepage. Every promise here must match docs/brief.md and what
// the code does: read-only keys, dry-run first, re-check before every message,
// the per-buyer cap, quiet hours and opt-outs.

const START = "/console/sign-in";

const display = "font-[family-name:var(--font-display)] font-semibold tracking-[-0.04em]";
const sheet = "rounded-[22px] border border-line bg-white shadow-[0_1px_0_#e3e6eb,0_24px_48px_-24px_rgba(15,27,45,0.28)]";
const cta = "inline-block rounded-full bg-green px-5 py-4 text-[17px] font-semibold text-white hover:bg-green-deep";

function Tick({ ok }: { ok: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`grid size-[22px] flex-none place-items-center rounded-full text-[13px] font-bold ${ok ? "bg-green-soft text-green-deep" : "bg-mist text-muted"}`}
    >
      {ok ? "✓" : "✕"}
    </span>
  );
}

function Mark({ label, color }: { label: string; color: string }) {
  return (
    <span aria-hidden="true" className="grid size-[34px] flex-none place-items-center rounded-[10px] text-[15px] font-bold text-white" style={{ background: color }}>
      {label}
    </span>
  );
}

const PROVIDERS = [
  { name: "Paystack", mark: "ps", color: "#0677A8" },
  { name: "Stripe", mark: "S", color: "#635BFF" },
  { name: "Bachs", mark: "B", color: "#C2410C" },
];

const FEED = [
  { time: "19:42", title: "Card declined at the bank", body: "Still unpaid. Sent one email with a link to try another card or pay by transfer.", tag: "Followed up", tone: "bg-green-soft text-green-deep" },
  { time: "19:10", title: "Checkout closed at ₦7,000", body: "Paid 40 minutes later on their own.", tag: "Left alone", tone: "bg-mist text-body" },
  { time: "18:30", title: "Signed up, never started", body: "Joined 3 hours ago. Sent the first free step.", tag: "Followed up", tone: "bg-green-soft text-green-deep" },
  { time: "17:05", title: "Ran out of credits mid-task", body: "Giving them an hour to top up on their own.", tag: "Waiting", tone: "bg-amber-soft text-amber-ink" },
];

const CAN = [
  "Read your payments and why they failed",
  "Email a customer as you, once you switch that message on",
  "Send you a weekly summary of what she did",
];
const CANT = [
  "Move money, refund or change your account",
  "Contact anyone between 8pm and 8am, or after they opt out",
  "Show your customers' names or emails to the AI",
];

const JOURNEYS = [
  {
    where: "At checkout",
    title: "Payments that didn't finish",
    body: "Declined cards, transfers that never landed, checkouts closed halfway. Kemi works out why from your provider and sends the right next step.",
    needs: "Needs: one read-only key. No developer.",
  },
  {
    where: "After sign-up",
    title: "People who never started",
    body: "Someone joined and went quiet. Kemi sends them the first free step, at most twice, and stops the moment they start.",
    needs: "Needs: your app's hourly sign-up report. We help your developer add it.",
  },
  {
    where: "Mid-task",
    title: "Credits that ran out",
    body: "A customer hit the limit in the middle of something. Kemi waits an hour in case they top up, then sends one note.",
    needs: "Needs: the same hourly report from your app.",
  },
];

const FAQ = [
  {
    q: "Will Kemi message someone who already paid?",
    a: "No. She checks your payment provider again just before every message. If the customer paid, started or topped up in the meantime, she stops, and anything she had planned for them is cancelled.",
  },
  {
    q: "Can Paywaken take money from my account?",
    a: "No. Paystack and Stripe connect with a restricted, read-only key, and we refuse secret keys because they can move money. For Bachs you confirm the key is set to read payments only. Even then, Kemi can only reach a short list of read endpoints.",
  },
  {
    q: "What does my customer receive?",
    a: "One short email written as your business, with a link back to your checkout and a one-tap opt-out. Replies come straight to you.",
  },
  {
    q: "How often can she contact someone?",
    a: "Never more than three times about one payment, never between 8pm and 8am in their time zone, and never again after they opt out.",
  },
  {
    q: "Do I need a developer?",
    a: "Not for payments: paste a key and you're done. Sign-up and credits follow-ups need your app to send Kemi one signed report an hour, and we help your developer set it up.",
  },
  {
    q: "What does the AI see about my customers?",
    a: "Amounts, failure codes and what happened at checkout. Never names, emails or phone numbers.",
  },
  {
    q: "What happens after the free audit?",
    a: "Nothing, until you choose. You see what Kemi would have sent, then switch messages on one type at a time.",
  },
];

export default function Home() {
  return (
    <div className="bg-white text-ink [&_[id]]:scroll-mt-28">
      <SiteNav />

      <main>
        <section className="mx-auto grid w-full max-w-[1200px] items-center gap-14 px-5 pb-20 pt-8 sm:px-8 sm:pt-12 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)] lg:gap-12 lg:pb-28 lg:pt-16">
          <div className="min-w-0">
            <Link href="#watch" className="inline-flex items-center gap-2 rounded-full border border-line py-1.5 pl-1.5 pr-4 text-sm text-body hover:border-green">
              <span className="rounded-full bg-green-soft px-2.5 py-0.5 font-semibold text-green-deep">Live</span>
              Following up for PassMate and finalyear.ng
            </Link>
            <h1 className={`${display} mt-6 text-[clamp(40px,4.6vw,62px)] leading-[1.04]`}>
              Get back the customers who stopped halfway.
            </h1>
            <p className="mt-6 max-w-[520px] text-lg leading-relaxed text-body sm:text-xl">
              Connect Paystack, Stripe or Bachs with one read-only key. Kemi re-checks every unfinished payment and follows up as you, only if it&apos;s still unpaid.
            </p>
            <div className="mt-9 flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-4">
              <Link href={START} className={`${cta} text-center`}>Get your free 30-day audit</Link>
              <a href="#watch" className="inline-flex items-center justify-center gap-2.5 rounded-full border border-line px-6 py-4 text-[17px] font-semibold hover:border-ink">
                <span aria-hidden="true" className="grid size-6 place-items-center rounded-full bg-ink text-white">
                  <svg width="10" height="10" viewBox="0 0 16 16"><path d="M4 2.5v11a.8.8 0 0 0 1.2.7l9-5.5a.8.8 0 0 0 0-1.4l-9-5.5A.8.8 0 0 0 4 2.5Z" fill="currentColor" /></svg>
                </span>
                Watch Kemi work
              </a>
            </div>
            <ul className="mt-8 flex flex-wrap gap-x-6 gap-y-2 text-[15px] text-body">
              {["Read-only key", "Nothing sent until you say so", "Set up in 2 minutes"].map((t) => (
                <li key={t} className="flex items-center gap-2"><Tick ok />{t}</li>
              ))}
            </ul>
          </div>

          <div className="relative mx-auto w-full max-w-[520px] min-w-0 lg:mr-0" aria-label="Example: connecting Paystack, then a recovered payment" role="img">
            <div className="rounded-[32px] bg-mist p-5 sm:p-8">
              <div className={`${sheet} p-6 sm:p-7`}>
                <div className="flex items-center justify-between">
                  <p className="text-sm text-muted">Step 2 of 3</p>
                  <div className="flex items-center gap-2">
                    <Mark label="P" color="#008751" />
                    <span aria-hidden="true" className="text-muted">⇄</span>
                    <Mark label="ps" color="#0677A8" />
                  </div>
                </div>
                <p className={`${display} mt-5 text-[24px] leading-tight tracking-[-0.03em]`}>Paywaken wants to read your Paystack payments</p>
                <ul className="mt-5 space-y-3 text-[15px]">
                  <li className="flex gap-3"><Tick ok />See payments and whether they finished</li>
                  <li className="flex gap-3"><Tick ok />See why a payment failed, by code</li>
                  <li className="flex gap-3 text-muted"><Tick ok={false} />Move money, refund or change anything</li>
                </ul>
                <p className="mt-6 rounded-xl border-[1.5px] border-green px-4 py-3.5 text-[15px] tracking-wide text-body">rk_live_••••••••••••••••4f2a</p>
                <p className="mt-4 rounded-full bg-green py-3.5 text-center font-semibold text-white">Connect Paystack</p>
              </div>
            </div>
            <div className="absolute -bottom-6 left-2 flex items-center gap-3 rounded-2xl border border-line bg-white px-4 py-3 shadow-[0_18px_40px_-18px_rgba(15,27,45,0.35)] sm:-left-6">
              <span aria-hidden="true" className="grid size-9 place-items-center rounded-full bg-green-soft text-green-deep">✓</span>
              <div>
                <p className="text-[15px] font-semibold">₦15,999 paid</p>
                <p className="text-[13px] text-muted">2 hours after Kemi&apos;s email</p>
              </div>
            </div>
          </div>
        </section>

        <section id="watch" className="mx-auto w-full max-w-[1200px] px-5 pb-20 sm:px-8 lg:pb-28">
          <div className="mb-8 flex flex-col gap-3 md:flex-row md:items-end md:justify-between md:gap-10">
            <h2 className={`${display} max-w-[640px] text-[clamp(32px,4vw,48px)] leading-none`}>Watch Kemi work.</h2>
            <p className="max-w-[440px] text-base leading-relaxed text-body">Everything happens behind your checkout. Your customer only ever sees one helpful email, or nothing at all.</p>
          </div>
          <KemiFilm />
        </section>

        <CustomerLogos />

        <section id="how" className="mx-auto w-full max-w-[1200px] px-5 pt-20 sm:px-8 lg:pt-28">
          <h2 className={`${display} max-w-[760px] text-[clamp(36px,4.4vw,56px)] leading-none`}>Three taps from key to your first audit.</h2>
          <ol className="mt-14 grid items-start gap-7 md:grid-cols-3 md:gap-5 lg:gap-7">
            <li>
              <div className={`${sheet} p-5 sm:min-h-[300px]`}>
                <p className="text-[17px] font-semibold">Where do you take payments?</p>
                <div className="mt-4 space-y-2.5">
                  {PROVIDERS.map((p, i) => (
                    <div key={p.name} className={`flex items-center gap-3.5 rounded-[14px] border px-4 py-3.5 font-medium ${i === 0 ? "border-green bg-green-soft/50" : "border-line"}`}>
                      <Mark label={p.mark} color={p.color} />
                      {p.name}
                      {i === 0 ? <span className="ml-auto"><Tick ok /></span> : null}
                    </div>
                  ))}
                </div>
              </div>
              <h3 className="mt-5 text-[19px] font-semibold">1. Pick your provider</h3>
              <p className="mt-1.5 text-[15px] leading-relaxed text-body">Kemi only needs the one you already use.</p>
            </li>
            <li>
              <div className={`${sheet} p-5 sm:min-h-[300px]`}>
                <p className="text-[17px] font-semibold">Paste a read-only key</p>
                <p className="mt-2 text-sm leading-normal text-muted">In Paystack: Settings, API keys, create a restricted key with Read on Transactions.</p>
                <p className="mt-4 rounded-xl border-[1.5px] border-line px-4 py-3.5 text-[15px] text-muted">rk_live_…</p>
                <p className="mt-3.5 flex items-center gap-2.5 text-sm text-green-deep"><Tick ok />Read-only. Can&apos;t move money.</p>
              </div>
              <h3 className="mt-5 text-[19px] font-semibold">2. Paste one key</h3>
              <p className="mt-1.5 text-[15px] leading-relaxed text-body">We check it once and refuse any key that could change your account.</p>
            </li>
            <li>
              <div className={`${sheet} p-5 sm:min-h-[300px]`}>
                <p className="text-[17px] font-semibold">Your last 30 days <span className="font-normal text-muted">(example)</span></p>
                <p className={`${display} mt-3.5 text-[44px] leading-none`}>₦412,500</p>
                <p className="mt-2 text-sm text-body">27 customers Kemi would have followed up with</p>
                <dl className="mt-4 space-y-2 text-sm">
                  <div className="flex justify-between"><dt className="text-muted">Paid later on their own</dt><dd>27, left alone</dd></div>
                  <div className="flex justify-between"><dt className="text-muted">Left before finishing</dt><dd>10</dd></div>
                  <div className="flex justify-between"><dt className="text-muted">Card declined</dt><dd>7</dd></div>
                </dl>
              </div>
              <h3 className="mt-5 text-[19px] font-semibold">3. See what stalled</h3>
              <p className="mt-1.5 text-[15px] leading-relaxed text-body">Then switch Kemi on, one message type at a time.</p>
            </li>
          </ol>
        </section>

        <section id="journeys" className="mx-auto w-full max-w-[1200px] px-5 pt-20 sm:px-8 lg:pt-32">
          <h2 className={`${display} max-w-[820px] text-[clamp(36px,4.4vw,56px)] leading-none`}>Customers stop in three places. Kemi follows up in all three.</h2>
          <div className="mt-12 grid gap-px overflow-hidden rounded-[28px] border border-line bg-line lg:grid-cols-3">
            {JOURNEYS.map((j) => (
              <div key={j.title} className="flex flex-col bg-white p-7 sm:p-8">
                <p className="text-sm font-semibold text-green-deep">{j.where}</p>
                <h3 className={`${display} mt-3 text-[28px] leading-tight tracking-[-0.025em]`}>{j.title}</h3>
                <p className="mb-6 mt-3 text-base leading-relaxed text-body">{j.body}</p>
                <p className="mt-6 border-t border-line pt-5 text-sm leading-normal text-muted lg:mt-auto">{j.needs}</p>
              </div>
            ))}
          </div>
        </section>

        <section className="mx-auto grid w-full max-w-[1200px] items-center gap-10 px-5 pt-20 sm:px-8 lg:grid-cols-2 lg:gap-16 lg:pt-32">
          <div className="min-w-0">
            <h2 className={`${display} text-[clamp(36px,4.4vw,56px)] leading-none`}>She checks before she writes.</h2>
            <p className="mt-6 max-w-[480px] text-lg leading-relaxed text-body">
              Before every message Kemi asks your provider again. If the customer paid, started or topped up since, she stays quiet. If she can&apos;t tell why they stopped, she sends a plain reminder instead of guessing.
            </p>
            <p className="mt-4 max-w-[480px] text-lg leading-relaxed text-body">
              Connect your app too and she follows up on sign-ups that never started and credits that ran out.
            </p>
          </div>
          <ul className="flex min-w-0 flex-col gap-3 rounded-[28px] bg-mist p-5 sm:p-7" aria-label="Example of what Kemi did today">
            {FEED.map((f) => (
              <li key={f.time} className="flex items-start gap-3.5 rounded-2xl bg-white px-4 py-4">
                <span className="min-w-[44px] text-sm tabular-nums text-muted">{f.time}</span>
                <div className="min-w-0 flex-1">
                  <p className="font-semibold">{f.title}</p>
                  <span className={`mt-1.5 inline-block rounded-full px-2.5 py-0.5 text-[13px] font-semibold sm:hidden ${f.tone}`}>{f.tag}</span>
                  <p className="mt-1 text-sm leading-normal text-body">{f.body}</p>
                </div>
                <span className={`hidden whitespace-nowrap rounded-full sm:inline px-2.5 py-1 text-[13px] font-semibold ${f.tone}`}>{f.tag}</span>
              </li>
            ))}
          </ul>
        </section>

        <section id="security" className="mx-auto w-full max-w-[1200px] px-5 pt-20 sm:px-8 lg:pt-32">
          <div className="flex flex-wrap gap-12 rounded-[28px] bg-ink p-8 text-white sm:p-14">
            <div className="min-w-0 flex-[1_1_340px]">
              <h2 className={`${display} text-[clamp(34px,3.6vw,44px)] leading-[1.02]`}>What Kemi can and can&apos;t do with your account</h2>
              <p className="mt-4 text-base leading-relaxed text-night-text">Every message and every decision not to send is logged, so you can see what went out in your name.</p>
            </div>
            <div className="min-w-0 flex-[1_1_280px]">
              <h3 className="mb-3.5 font-semibold text-[#7DD3A8]">Can</h3>
              <ul className="space-y-3 text-base leading-normal">{CAN.map((c) => <li key={c}>{c}</li>)}</ul>
            </div>
            <div className="min-w-0 flex-[1_1_280px]">
              <h3 className="mb-3.5 font-semibold text-night-text">Can&apos;t</h3>
              <ul className="space-y-3 text-base leading-normal text-night-text">{CANT.map((c) => <li key={c}>{c}</li>)}</ul>
            </div>
          </div>
        </section>

        <section id="pricing" className="mx-auto w-full max-w-[1200px] px-5 pt-20 sm:px-8 lg:pt-32">
          <h2 className={`${display} text-[clamp(36px,4.4vw,56px)] leading-none`}>Pricing</h2>
          <div className="mt-10 flex flex-wrap gap-6">
            <div className="min-w-0 flex-[1_1_340px] rounded-[22px] border border-line p-8">
              <h3 className="text-xl font-semibold">30-day audit</h3>
              <p className={`${display} mt-3 text-5xl`}>Free</p>
              <p className="mt-3 text-base leading-relaxed text-body">Connect a key and see what stalled, what paid on its own and what Kemi would have sent.</p>
            </div>
            <div className="min-w-0 flex-[1_1_340px] rounded-[22px] border-2 border-green p-8">
              <h3 className="text-xl font-semibold">Kemi, switched on</h3>
              <p className={`${display} mt-3 text-5xl`}>Early access</p>
              <p className="mt-3 text-base leading-relaxed text-body">We&apos;re setting prices with our first merchants. Start with the free audit and we&apos;ll talk before anything is charged.</p>
            </div>
          </div>
        </section>

        <section id="faq" className="mx-auto grid w-full max-w-[1200px] gap-10 px-5 pt-20 sm:px-8 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] lg:gap-16 lg:pt-32">
          <div>
            <h2 className={`${display} text-[clamp(36px,4.4vw,56px)] leading-none`}>Questions owners ask first</h2>
            <p className="mt-5 max-w-[380px] text-base leading-relaxed text-body">Anything else, ask us after your audit. We read every reply.</p>
          </div>
          <div className="divide-y divide-line border-y border-line">
            {FAQ.map((f) => (
              <details key={f.q} className="group py-5">
                <summary className="flex cursor-pointer list-none items-start justify-between gap-6 text-lg font-semibold [&::-webkit-details-marker]:hidden">
                  {f.q}
                  <span aria-hidden="true" className="mt-0.5 grid size-7 flex-none place-items-center rounded-full bg-mist text-lg leading-none transition-transform group-open:rotate-45">+</span>
                </summary>
                <p className="mt-3 max-w-[640px] text-base leading-relaxed text-body">{f.a}</p>
              </details>
            ))}
          </div>
        </section>

        <section className="mx-auto w-full max-w-[1200px] px-5 py-20 sm:px-8 lg:py-32">
          <div className="flex flex-wrap items-center justify-between gap-7 rounded-[28px] bg-green-soft p-8 sm:p-14">
            <h2 className={`${display} max-w-[640px] text-[clamp(32px,4vw,52px)] leading-none`}>See what your last 30 days were worth.</h2>
            <Link href={START} className="inline-block rounded-full bg-ink px-5 py-4 text-[17px] font-semibold text-white hover:bg-black">Connect your payments</Link>
          </div>
        </section>
      </main>

      <SiteFooter />
    </div>
  );
}
