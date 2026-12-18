import Link from "next/link";

// The public homepage. Every promise here must match docs/brief.md and what
// the code does: read-only keys, dry-run first, re-check before every message,
// the per-buyer cap, quiet hours and opt-outs.

const START = "/console/sign-in";

const display = "font-[family-name:var(--font-display)] font-extrabold tracking-[-0.035em]";
const sheet = "rounded-[22px] border border-line bg-white shadow-[0_1px_0_#e3e6eb,0_24px_48px_-24px_rgba(15,27,45,0.28)]";
const cta = "inline-block rounded-full bg-green px-6 py-4 text-[17px] font-semibold text-white hover:bg-green-deep";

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

export default function Home() {
  return (
    <div className="bg-white text-ink">
      <header className="mx-auto flex w-full max-w-[1200px] flex-wrap items-center justify-between gap-4 px-6 py-6 sm:px-8">
        <span className={`${display} text-[25px]`}>paywaken</span>
        <nav aria-label="Main" className="flex flex-wrap items-center gap-6 text-[15px] font-medium">
          <a href="#how" className="hover:text-green-deep">How it works</a>
          <a href="#access" className="hover:text-green-deep">What Kemi can see</a>
          <a href="#pricing" className="hover:text-green-deep">Pricing</a>
          <Link href={START} className="hover:text-green-deep">Sign in</Link>
        </nav>
      </header>

      <main>
        <section className="mx-auto flex w-full max-w-[1200px] flex-wrap items-center gap-16 px-6 pb-24 pt-10 sm:px-8">
          <div className="min-w-0 flex-[1_1_480px]">
            <h1 className={`${display} text-[clamp(44px,5.6vw,76px)] leading-[0.98]`}>
              Connect your payments. Kemi follows up with everyone who stopped.
            </h1>
            <p className="mt-7 max-w-[520px] text-xl leading-normal text-body">
              Pick Paystack, Stripe or Bachs, paste one read-only key, and Kemi shows you what your last 30 days of unfinished payments were worth. Nothing is sent until you switch it on.
            </p>
            <div className="mt-9 flex flex-wrap items-center gap-4">
              <Link href={START} className={cta}>Connect and see your 30 days</Link>
              <span className="text-[15px] text-muted">Free. About 2 minutes.</span>
            </div>
          </div>

          <div className="min-w-[280px] flex-[0_1_420px]" aria-label="Example: connecting Paystack" role="img">
            <div className={`${sheet} p-7`}>
              <p className="text-sm text-muted">Step 2 of 3</p>
              <div className="mt-4 flex items-center gap-2.5">
                <Mark label="P" color="#0F1B2D" />
                <span aria-hidden="true" className="text-muted">⇄</span>
                <Mark label="ps" color="#0677A8" />
              </div>
              <p className={`${display} mt-4 text-[26px] leading-tight tracking-[-0.02em]`}>Paywaken wants to read your Paystack payments</p>
              <ul className="mt-5 space-y-3 text-[15px]">
                <li className="flex gap-3"><Tick ok />See payments and whether they finished</li>
                <li className="flex gap-3"><Tick ok />See why a payment failed, by code</li>
                <li className="flex gap-3 text-muted"><Tick ok={false} />Move money, refund or change anything</li>
                <li className="flex gap-3 text-muted"><Tick ok={false} />Message anyone without your say-so</li>
              </ul>
              <p className="mt-6 text-sm font-semibold">Restricted key from your Paystack dashboard</p>
              <p className="mt-2 rounded-xl border-[1.5px] border-green px-4 py-3.5 text-[15px] tracking-wide text-body">rk_live_••••••••••••••••4f2a</p>
              <p className="mt-5 rounded-full bg-green py-4 text-center font-semibold text-white">Connect Paystack</p>
              <p className="mt-3.5 text-center text-[13px] text-muted">Keys that can move money are refused.</p>
            </div>
          </div>
        </section>

        <section className="border-y border-line">
          <div className="mx-auto flex w-full max-w-[1200px] flex-wrap items-center gap-x-9 gap-y-3 px-6 py-5 text-base text-body sm:px-8">
            <span>Works with</span>
            {PROVIDERS.map((p) => (
              <span key={p.name} className="font-semibold text-ink">{p.name}</span>
            ))}
            <span className="sm:ml-auto">Already following up for PassMate and finalyear.ng</span>
          </div>
        </section>

        <section id="how" className="mx-auto w-full max-w-[1200px] px-6 pt-28 sm:px-8">
          <h2 className={`${display} max-w-[760px] text-[clamp(36px,4.4vw,56px)] leading-none`}>Three taps from key to your first audit.</h2>
          <ol className="mt-14 grid grid-cols-[repeat(auto-fit,minmax(280px,1fr))] items-start gap-7">
            <li>
              <div className={`${sheet} min-h-[300px] p-5`}>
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
              <div className={`${sheet} min-h-[300px] p-5`}>
                <p className="text-[17px] font-semibold">Paste a read-only key</p>
                <p className="mt-2 text-sm leading-normal text-muted">In Paystack: Settings, API keys, create a restricted key with Read on Transactions.</p>
                <p className="mt-4 rounded-xl border-[1.5px] border-line px-4 py-3.5 text-[15px] text-muted">rk_live_…</p>
                <p className="mt-3.5 flex items-center gap-2.5 text-sm text-green-deep"><Tick ok />Read-only. Can&apos;t move money.</p>
              </div>
              <h3 className="mt-5 text-[19px] font-semibold">2. Paste one key</h3>
              <p className="mt-1.5 text-[15px] leading-relaxed text-body">We check it once and refuse any key that could change your account.</p>
            </li>
            <li>
              <div className={`${sheet} min-h-[300px] p-5`}>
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

        <section className="mx-auto flex w-full max-w-[1200px] flex-wrap items-center gap-16 px-6 pt-32 sm:px-8">
          <div className="min-w-0 flex-[1_1_420px]">
            <h2 className={`${display} text-[clamp(36px,4.4vw,56px)] leading-none`}>She checks before she writes.</h2>
            <p className="mt-6 max-w-[480px] text-lg leading-relaxed text-body">
              Before every message Kemi asks your provider again. If the customer paid, started or topped up since, she stays quiet. If she can&apos;t tell why they stopped, she sends a plain reminder instead of guessing.
            </p>
            <p className="mt-4 max-w-[480px] text-lg leading-relaxed text-body">
              Connect your app too and she follows up on sign-ups that never started and credits that ran out.
            </p>
          </div>
          <ul className="flex min-w-0 flex-[1_1_460px] flex-col gap-3 rounded-[28px] bg-mist p-5 sm:p-7" aria-label="Example of what Kemi did today">
            {FEED.map((f) => (
              <li key={f.time} className="flex items-start gap-3.5 rounded-2xl bg-white px-4 py-4">
                <span className="min-w-[44px] text-sm tabular-nums text-muted">{f.time}</span>
                <div className="min-w-0 flex-1">
                  <p className="font-semibold">{f.title}</p>
                  <p className="mt-1 text-sm leading-normal text-body">{f.body}</p>
                </div>
                <span className={`whitespace-nowrap rounded-full px-2.5 py-1 text-[13px] font-semibold ${f.tone}`}>{f.tag}</span>
              </li>
            ))}
          </ul>
        </section>

        <section id="access" className="mx-auto w-full max-w-[1200px] px-6 pt-32 sm:px-8">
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

        <section id="pricing" className="mx-auto w-full max-w-[1200px] px-6 pt-32 sm:px-8">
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

        <section className="mx-auto w-full max-w-[1200px] px-6 py-32 sm:px-8">
          <div className="flex flex-wrap items-center justify-between gap-7 rounded-[28px] bg-green-soft p-8 sm:p-14">
            <h2 className={`${display} max-w-[640px] text-[clamp(32px,4vw,52px)] leading-none`}>See what your last 30 days were worth.</h2>
            <Link href={START} className="inline-block rounded-full bg-ink px-6 py-4 text-[17px] font-semibold text-white hover:bg-black">Connect your payments</Link>
          </div>
        </section>
      </main>

      <footer className="border-t border-line">
        <div className="mx-auto flex w-full max-w-[1200px] flex-wrap justify-between gap-4 px-6 py-8 text-sm text-muted sm:px-8">
          <span className={`${display} text-xl text-ink`}>paywaken</span>
          <span>Kemi starts in dry-run. Every message carries a one-tap opt-out.</span>
        </div>
      </footer>
    </div>
  );
}
