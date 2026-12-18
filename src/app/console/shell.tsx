import type { ReactNode } from "react";

// The console's frame. Plain and calm on purpose; the public site's design
// comes in Phase 4.
export function Shell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="mx-auto w-full max-w-xl px-5 py-12 font-sans text-zinc-900">
      <p className="font-mono text-xs uppercase tracking-widest text-zinc-500">Paywaken</p>
      <h1 className="mt-2 text-2xl font-semibold">{title}</h1>
      <div className="mt-6 space-y-6">{children}</div>
    </main>
  );
}

export const input = "mt-1 w-full rounded-md border border-zinc-300 px-3 py-2 text-base focus:border-zinc-900 focus:outline-none";
export const button = "rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-700";
export const note = "text-sm text-zinc-600";

export function Banner({ kind, children }: { kind: "ok" | "error"; children: ReactNode }) {
  const cls = kind === "ok" ? "border-emerald-300 bg-emerald-50 text-emerald-900" : "border-red-300 bg-red-50 text-red-900";
  return <p className={`rounded-md border px-3 py-2 text-sm ${cls}`}>{children}</p>;
}
