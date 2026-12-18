import Link from "next/link";

// Paywaken's mark: a green tile with an arrow coming back round, for a
// customer who left and returned. Paired with the lowercase wordmark.
export function Mark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="9" fill="#008751" />
      <path d="M22.5 12.2A7.5 7.5 0 1 0 23.4 19" fill="none" stroke="#fff" strokeWidth="2.8" strokeLinecap="round" />
      <path d="M23.6 7.6v5.2h-5.2" fill="none" stroke="#fff" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function Logo({ onClick, inverse = false }: { onClick?: () => void; inverse?: boolean }) {
  return (
    <Link href="/" onClick={onClick} className={`flex items-center gap-2.5 ${inverse ? "text-white" : "text-ink"}`} aria-label="Paywaken home">
      <Mark />
      <span className="font-[family-name:var(--font-display)] text-[22px] font-semibold tracking-[-0.04em]">paywaken</span>
    </Link>
  );
}
