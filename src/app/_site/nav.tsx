"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

export const NAV_LINKS = [
  { href: "/#how", label: "How it works" },
  { href: "/#journeys", label: "What Kemi follows up" },
  { href: "/#security", label: "Security" },
  { href: "/#pricing", label: "Pricing" },
  { href: "/#faq", label: "FAQ" },
];

const wordmark = "font-[family-name:var(--font-display)] text-[24px] font-extrabold tracking-[-0.035em]";

// Sticky bar: links and both actions on wide screens; a menu sheet on phones.
export function SiteNav() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
    };
  }, [open]);

  return (
    <>
    <header className="sticky top-0 z-40 border-b border-line/70 bg-white/90 backdrop-blur supports-[backdrop-filter]:bg-white/75">
      <div className="mx-auto flex h-16 w-full max-w-[1200px] items-center justify-between gap-6 px-5 sm:px-8">
        <Link href="/" className={wordmark} onClick={() => setOpen(false)}>paywaken</Link>

        <nav aria-label="Main" className="hidden items-center gap-7 text-[15px] font-medium lg:flex">
          {NAV_LINKS.map((l) => (
            <Link key={l.href} href={l.href} className="text-body hover:text-ink">{l.label}</Link>
          ))}
        </nav>

        <div className="hidden items-center gap-5 lg:flex">
          <Link href="/console/sign-in" className="text-[15px] font-medium hover:text-green-deep">Sign in</Link>
          <Link href="/console/sign-in" className="rounded-full bg-ink px-5 py-2.5 text-[15px] font-semibold text-white hover:bg-black">Get your free audit</Link>
        </div>

        <button
          type="button"
          className="-mr-2 grid size-11 place-items-center rounded-full lg:hidden"
          aria-expanded={open}
          aria-controls="site-menu"
          aria-label={open ? "Close menu" : "Open menu"}
          onClick={() => setOpen((o) => !o)}
        >
          <span aria-hidden="true" className="relative block h-3.5 w-5">
            <span className={`absolute left-0 h-0.5 w-5 rounded bg-ink transition-transform ${open ? "top-1.5 rotate-45" : "top-0"}`} />
            <span className={`absolute left-0 top-1.5 h-0.5 w-5 rounded bg-ink ${open ? "opacity-0" : ""}`} />
            <span className={`absolute left-0 h-0.5 w-5 rounded bg-ink transition-transform ${open ? "top-1.5 -rotate-45" : "top-3"}`} />
          </span>
        </button>
      </div>

    </header>
      {open ? (
        <div id="site-menu" className="fixed inset-x-0 bottom-0 top-16 z-50 overflow-y-auto bg-white px-5 pb-10 pt-4 lg:hidden">
          <nav aria-label="Main" className="flex flex-col">
            {NAV_LINKS.map((l) => (
              <Link key={l.href} href={l.href} onClick={() => setOpen(false)} className="border-b border-line py-4 text-xl font-semibold">
                {l.label}
              </Link>
            ))}
          </nav>
          <div className="mt-8 flex flex-col gap-3">
            <Link href="/console/sign-in" onClick={() => setOpen(false)} className="rounded-full bg-green py-4 text-center text-[17px] font-semibold text-white">Get your free audit</Link>
            <Link href="/console/sign-in" onClick={() => setOpen(false)} className="rounded-full border border-line py-4 text-center text-[17px] font-semibold">Sign in</Link>
          </div>
        </div>
      ) : null}
    </>
  );
}
