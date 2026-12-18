import Image from "next/image";

// Products Kemi already works for, shown the way they show themselves.
// Each logo is the product's own: PassMate's "Snap P" mark (from its design
// system) and finalyear.ng's published logo.

function PassMateLogo() {
  return (
    <span className="flex items-center gap-2.5">
      <svg width={36} height={36} viewBox="0 0 64 64" aria-hidden="true">
        <path d="M8 21v-8a5 5 0 0 1 5-5h8M43 8h8a5 5 0 0 1 5 5v8M56 43v8a5 5 0 0 1-5 5h-8M21 56h-8a5 5 0 0 1-5-5v-8" fill="none" stroke="#0F766E" strokeWidth="5" strokeLinecap="round" />
        <path d="M25 45V19h9a8 8 0 0 1 0 16h-9" fill="none" stroke="#0F766E" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="44" cy="44" r="4.5" fill="#F97362" />
      </svg>
      <span className="text-[24px] font-bold tracking-[-0.02em] text-[#0F766E]">PassMate</span>
    </span>
  );
}

const CUSTOMERS = [
  { name: "PassMate", href: "https://passmate.ng", logo: <PassMateLogo /> },
  {
    name: "finalyear.ng",
    href: "https://finalyear.ng",
    logo: <Image src="/customers/finalyear.webp" alt="" width={126} height={42} className="h-[42px] w-auto" />,
  },
];

export function CustomerLogos() {
  return (
    <section aria-labelledby="customers" className="border-y border-line bg-white">
      <div className="mx-auto flex w-full max-w-[1200px] flex-col items-center gap-6 px-5 py-9 sm:px-8 md:flex-row md:justify-between md:gap-10">
        <h2 id="customers" className="text-center text-base text-body md:text-left">
          Kemi already follows up for
        </h2>
        <ul className="flex flex-wrap items-center justify-center gap-x-10 gap-y-5 sm:gap-x-14">
          {CUSTOMERS.map((c) => (
            <li key={c.name}>
              <a href={c.href} target="_blank" rel="noopener" aria-label={c.name} className="block opacity-90 transition-opacity hover:opacity-100">
                {c.logo}
              </a>
            </li>
          ))}
        </ul>
        <p className="text-center text-sm text-muted md:text-right">
          Works with <span className="font-semibold text-ink">Paystack</span>, <span className="font-semibold text-ink">Stripe</span> and <span className="font-semibold text-ink">Bachs</span>
        </p>
      </div>
    </section>
  );
}
