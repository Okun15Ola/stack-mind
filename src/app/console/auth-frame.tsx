import Link from "next/link";
import type { ReactNode } from "react";

// Sign-in and verify screens: the form on the left, and on wide screens a navy
// panel saying what happens after the link. Phones get the form alone.

const STEPS = [
  { title: "Open the link we email you", body: "No password. The link works once, for 15 minutes." },
  { title: "Connect your payments", body: "Pick Paystack, Stripe or Bachs and paste a read-only key." },
  { title: "See your last 30 days", body: "What stalled, what paid on its own and what Kemi would have sent." },
];

export function AuthFrame({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-h-full flex-1 bg-white text-ink lg:grid-cols-[minmax(0,1fr)_minmax(0,0.9fr)]">
      <div className="flex flex-col px-5 py-6 sm:px-10 lg:px-16">
        <div className="flex items-center justify-between gap-4">
          <Link href="/" className="font-[family-name:var(--font-display)] text-[24px] font-extrabold tracking-[-0.035em]">paywaken</Link>
          <Link href="/" className="rounded-full px-3 py-2 text-[15px] font-medium text-body hover:bg-mist hover:text-ink">Back to site</Link>
        </div>
        <main className="mx-auto flex w-full max-w-[420px] flex-1 flex-col justify-start pb-12 pt-14 sm:pt-20 lg:justify-center lg:py-12">{children}</main>
        <p className="text-center text-sm text-muted lg:text-left">
          Read-only from the start. Nothing reaches your customers until you switch it on.
        </p>
      </div>

      <aside aria-label="What happens next" className="hidden bg-ink px-16 py-16 text-white lg:flex lg:flex-col lg:justify-center">
        <div className="max-w-[440px]">
          <p className="font-[family-name:var(--font-display)] text-[40px] font-extrabold leading-[1.02] tracking-[-0.035em]">
            Two minutes from here to your first audit.
          </p>
          <ol className="mt-10 space-y-7">
            {STEPS.map((s, i) => (
              <li key={s.title} className="flex gap-4">
                <span aria-hidden="true" className="grid size-8 flex-none place-items-center rounded-full bg-white/10 text-sm font-semibold text-[#7DD3A8]">{i + 1}</span>
                <div>
                  <p className="font-semibold">{s.title}</p>
                  <p className="mt-1 text-[15px] leading-normal text-night-text">{s.body}</p>
                </div>
              </li>
            ))}
          </ol>
          <div className="mt-12 rounded-2xl bg-white/5 p-5 text-[15px] leading-relaxed text-night-text">
            Kemi can read payments and why they failed. She can&apos;t move money, and she never messages a customer until you switch that message on.
          </div>
        </div>
      </aside>
    </div>
  );
}

export const authTitle = "font-[family-name:var(--font-display)] text-[34px] font-extrabold leading-[1.05] tracking-[-0.03em] sm:text-[40px]";
