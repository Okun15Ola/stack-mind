"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Logo } from "./logo";

export const NAV_LINKS = [
  { href: "/#watch", label: "How it works" },
  { href: "/#journeys", label: "What Kemi follows up" },
  { href: "/#security", label: "Security" },
  { href: "/#pricing", label: "Pricing" },
  { href: "/#faq", label: "FAQ" },
];

const START = "/console/sign-in";

// Sticky bar. Desktop: logo, centred links, sign in and the main action.
// Phones and tablets: a full-screen menu. The border shows once scrolled.
export function SiteNav() {
  const [open, setOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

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

  const close = () => setOpen(false);

  return (
    <>
      <header
        className={`sticky top-0 z-40 border-b transition-colors duration-200 ${
          scrolled || open ? "border-line bg-white/90 backdrop-blur supports-[backdrop-filter]:bg-white/80" : "border-transparent bg-white"
        }`}
      >
        <div className="mx-auto grid h-[72px] w-full max-w-[1200px] grid-cols-[auto_1fr_auto] items-center gap-6 px-5 sm:px-8">
          <Logo onClick={close} />

          <nav aria-label="Main" className="hidden justify-center lg:flex">
            <ul className="flex items-center gap-1 text-[15px] font-medium">
              {NAV_LINKS.map((l) => (
                <li key={l.href}>
                  <Link href={l.href} className="rounded-full px-3.5 py-2 text-body hover:bg-mist hover:text-ink">{l.label}</Link>
                </li>
              ))}
            </ul>
          </nav>

          <div className="hidden items-center gap-2 lg:flex">
            <Link href={START} className="rounded-full px-4 py-2.5 text-[15px] font-semibold hover:bg-mist">Sign in</Link>
            <Link href={START} className="rounded-full bg-green px-5 py-2.5 text-[15px] font-semibold text-white hover:bg-green-deep">Get your free audit</Link>
          </div>

          <div className="col-start-3 flex items-center gap-1 lg:hidden">
            <Link href={START} className="hidden rounded-full bg-green px-4 py-2 text-sm font-semibold text-white sm:inline-block">Free audit</Link>
            <button
              type="button"
              className="grid size-11 place-items-center rounded-full hover:bg-mist"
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
        </div>
      </header>

      {open ? (
        <div id="site-menu" className="fixed inset-x-0 bottom-0 top-[72px] z-50 overflow-y-auto bg-white px-5 pb-10 pt-2 lg:hidden">
          <nav aria-label="Main">
            <ul className="flex flex-col">
              {NAV_LINKS.map((l) => (
                <li key={l.href}>
                  <Link href={l.href} onClick={close} className="block border-b border-line py-4 text-xl font-semibold">{l.label}</Link>
                </li>
              ))}
            </ul>
          </nav>
          <div className="mt-8 flex flex-col gap-3">
            <Link href={START} onClick={close} className="rounded-full bg-green py-4 text-center text-[17px] font-semibold text-white">Get your free audit</Link>
            <Link href={START} onClick={close} className="rounded-full border border-line py-4 text-center text-[17px] font-semibold">Sign in</Link>
          </div>
        </div>
      ) : null}
    </>
  );
}
