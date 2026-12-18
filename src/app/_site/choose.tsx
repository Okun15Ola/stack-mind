// "You choose what Kemi does": an example settings panel. Every message to a
// customer has its own sign-off and starts off (docs/brief.md: dry-run first,
// live per message type). There is no self-serve switch page yet, so the copy
// says to ask us to turn one off.

const display = "font-[family-name:var(--font-display)] font-semibold tracking-[-0.03em]";

const GROUPS = [
  {
    title: "Messages to your customers",
    items: [
      { name: "Payment follow-ups", note: "Declined cards, transfers, closed checkouts", on: true },
      { name: "Sign-up nudges", note: "People who joined but never started", on: false },
      { name: "Limit reminders", note: "Credits, quota or plan limit ran out", on: false },
    ],
  },
  {
    title: "Updates to you",
    items: [
      { name: "Alerts when something looks wrong", note: "Declines spiking, transfers not landing", on: true },
      { name: "Weekly summary", note: "Every Monday morning", on: true },
    ],
  },
];

function Switch({ on }: { on: boolean }) {
  return (
    <span className={`relative inline-flex h-7 w-12 flex-none items-center rounded-full transition-colors ${on ? "bg-green" : "bg-[#cbd1d9]"}`}>
      <span className={`absolute size-5 rounded-full bg-white shadow-sm transition-transform ${on ? "translate-x-6" : "translate-x-1"}`} />
    </span>
  );
}

export function ChooseWhatKemiDoes() {
  return (
    <div className="grid items-center gap-10 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] lg:gap-16">
      <div>
        <h2 className={`${display} text-[clamp(36px,4.4vw,56px)] leading-none`}>You choose what Kemi does.</h2>
        <p className="mt-6 max-w-[460px] text-lg leading-relaxed text-body">
          Start with one. Each message to your customers is switched on separately, only when you say so, after you&apos;ve seen what Kemi would have sent.
        </p>
        <p className="mt-4 max-w-[460px] text-lg leading-relaxed text-body">Want one off again? Ask us and it stops.</p>
      </div>

      <div role="img" aria-label="Example settings: payment follow-ups on, sign-up nudges off, limit reminders off, alerts on, weekly summary on" className="rounded-[28px] bg-mist p-4 sm:p-6">
        <div className="space-y-4">
          {GROUPS.map((g) => (
            <div key={g.title} className="rounded-[20px] bg-white p-2 shadow-[0_12px_28px_-18px_rgba(15,27,45,0.3)]">
              <p className="px-4 pb-1 pt-3 text-sm font-semibold text-muted">{g.title}</p>
              <ul className="divide-y divide-line">
                {g.items.map((it) => (
                  <li key={it.name} className="flex items-center justify-between gap-4 px-4 py-4">
                    <div className="min-w-0">
                      <p className="font-semibold">{it.name}</p>
                      <p className="mt-0.5 text-sm text-muted">{it.note}</p>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className={`hidden text-sm font-medium sm:inline ${it.on ? "text-green-deep" : "text-muted"}`}>{it.on ? "On" : "Off"}</span>
                      <Switch on={it.on} />
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
