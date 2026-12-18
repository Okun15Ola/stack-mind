import Link from "next/link";

const COLUMNS = [
  {
    title: "Product",
    links: [
      { href: "/#how", label: "How it works" },
      { href: "/#journeys", label: "What Kemi follows up" },
      { href: "/#security", label: "Security" },
      { href: "/#pricing", label: "Pricing" },
    ],
  },
  {
    title: "Get started",
    links: [
      { href: "/console/sign-in", label: "Free 30-day audit" },
      { href: "/console/sign-in", label: "Sign in" },
      { href: "/#faq", label: "Questions" },
    ],
  },
  {
    title: "Works with",
    links: [
      { href: "/#how", label: "Paystack" },
      { href: "/#how", label: "Stripe" },
      { href: "/#how", label: "Bachs" },
    ],
  },
];

export function SiteFooter() {
  return (
    <footer className="bg-ink text-white">
      <div className="mx-auto grid w-full max-w-[1200px] grid-cols-2 gap-x-6 gap-y-10 px-5 pb-12 pt-16 sm:px-8 md:grid-cols-[1.4fr_repeat(3,1fr)] md:gap-12">
        <div className="col-span-2 max-w-sm md:col-span-1">
          <Link href="/" className="font-[family-name:var(--font-display)] text-[26px] font-extrabold tracking-[-0.035em]">paywaken</Link>
          <p className="mt-4 text-[15px] leading-relaxed text-night-text">
            Kemi follows up with customers who stopped halfway: at checkout, after sign-up or when their credits ran out.
          </p>
        </div>
        {COLUMNS.map((c) => (
          <div key={c.title}>
            <h2 className="text-sm font-semibold text-[#7DD3A8]">{c.title}</h2>
            <ul className="mt-4 space-y-3 text-[15px]">
              {c.links.map((l) => (
                <li key={l.label}>
                  <Link href={l.href} className="text-night-text hover:text-white">{l.label}</Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <div className="border-t border-white/10">
        <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-2 px-5 py-6 text-sm text-night-text sm:flex-row sm:justify-between sm:px-8">
          <span>© {2026} Paywaken. Made in Nigeria.</span>
          <span>Read-only access. Dry-run first. One-tap opt-out on every message.</span>
        </div>
      </div>
    </footer>
  );
}
