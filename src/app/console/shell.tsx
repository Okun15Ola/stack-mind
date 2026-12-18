import Link from "next/link";
import type { ReactNode } from "react";

// The console's frame, in the public site's look: white sheet on mist,
// navy ink, Nigerian green for the one action on each screen.
export function Shell({ title, intro, children }: { title: string; intro?: ReactNode; children: ReactNode }) {
  return (
    <div className="min-h-full flex-1 bg-mist text-ink">
      <header className="border-b border-line bg-white">
        <div className="mx-auto flex w-full max-w-3xl items-center justify-between px-5 py-4">
          <Link href="/" className="font-[family-name:var(--font-display)] text-[22px] font-extrabold tracking-[-0.035em]">paywaken</Link>
        </div>
      </header>
      <main className="mx-auto w-full max-w-xl px-5 py-10 sm:py-14">
        <div className="rounded-[22px] border border-line bg-white p-6 shadow-[0_24px_48px_-24px_rgba(15,27,45,0.22)] sm:p-8">
          <h1 className="font-[family-name:var(--font-display)] text-[30px] font-extrabold leading-tight tracking-[-0.03em]">{title}</h1>
          {intro ? <p className="mt-2 text-[15px] leading-normal text-body">{intro}</p> : null}
          <div className="mt-6 space-y-6">{children}</div>
        </div>
      </main>
    </div>
  );
}

export const input =
  "mt-2 w-full rounded-xl border-[1.5px] border-[#cbd1d9] bg-white px-4 py-3.5 text-base text-ink focus:border-green focus:outline-none";
export const button =
  "w-full rounded-full bg-green px-6 py-4 text-base font-semibold text-white hover:bg-green-deep disabled:opacity-60";
export const note = "text-sm leading-normal text-muted";

export function Banner({ kind, children }: { kind: "ok" | "error"; children: ReactNode }) {
  const cls = kind === "ok" ? "bg-green-soft text-[#0b4f31]" : "bg-red-50 text-red-900";
  return <p role={kind === "error" ? "alert" : "status"} className={`rounded-xl px-4 py-3.5 text-sm leading-normal ${cls}`}>{children}</p>;
}
