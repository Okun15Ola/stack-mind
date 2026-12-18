// A neutral "payment provider" tile: a card icon, never a provider's logo.
// Provider names appear as plain text beside it. Real logos, if used, belong
// only in a "Works with" row, from each company's official files.
export function ProviderIcon({ size = 34 }: { size?: number }) {
  return (
    <span aria-hidden="true" className="grid flex-none place-items-center rounded-[10px] bg-mist text-ink" style={{ width: size, height: size }}>
      <svg width={size * 0.55} height={size * 0.55} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect x="2.5" y="5" width="19" height="14" rx="2.5" />
        <path d="M2.5 10h19M6.5 15h4" />
      </svg>
    </span>
  );
}
