import type { ReactNode } from "react";

// "Customers stop in three places": each card shows the moment as a small
// piece of product, then Kemi's timing rule and what the owner needs to
// connect. Every rule here matches docs/brief.md.

const display = "font-[family-name:var(--font-display)] font-semibold tracking-[-0.03em]";

type Journey = {
  where: string;
  title: string;
  body: string;
  rule: string;
  needs: string;
  needsKind: "key" | "report";
  scene: ReactNode;
};

function Scene({ children }: { children: ReactNode }) {
  return (
    <div aria-hidden="true" className="flex h-[188px] items-center justify-center rounded-[20px] bg-mist px-5">
      <div className="w-full max-w-[280px]">{children}</div>
    </div>
  );
}

const card = "rounded-2xl bg-white p-4 shadow-[0_12px_28px_-16px_rgba(15,27,45,0.35)]";

const CheckoutScene = (
  <Scene>
    <div className={card}>
      <div className="flex items-center justify-between text-sm">
        <span className="text-muted">Checkout</span>
        <span className="font-semibold tabular-nums">₦15,999</span>
      </div>
      <div className="mt-3 flex items-center gap-2 rounded-lg bg-red-50 px-3 py-2 text-[13px] font-medium text-red-800">
        <span className="grid size-4 place-items-center rounded-full bg-red-700 text-[10px] font-bold text-white">!</span>
        Card declined by the bank
      </div>
    </div>
    <div className={`${card} ml-8 mt-3 flex items-center gap-2.5 py-3`}>
      <span className="grid size-7 place-items-center rounded-full bg-green-soft text-[13px] text-green-deep">✉</span>
      <span className="text-[13px] leading-snug">Try another card or pay by transfer</span>
    </div>
  </Scene>
);

const SignupScene = (
  <Scene>
    <div className={card}>
      <div className="flex items-center gap-3">
        <span className="grid size-9 place-items-center rounded-full bg-ink text-sm font-semibold text-white">AO</span>
        <div className="min-w-0">
          <p className="text-sm font-semibold">New sign-up</p>
          <p className="whitespace-nowrap text-[13px] text-muted">Joined today</p>
        </div>
        <span className="ml-auto whitespace-nowrap rounded-full bg-amber-soft px-2 py-0.5 text-[12px] font-semibold text-amber-ink">Not started</span>
      </div>
    </div>
    <div className={`${card} ml-8 mt-3 flex items-center gap-2.5 py-3`}>
      <span className="grid size-7 place-items-center rounded-full bg-green-soft text-[13px] text-green-deep">✉</span>
      <span className="text-[13px] leading-snug">Your first step takes 2 minutes</span>
    </div>
  </Scene>
);

const CreditsScene = (
  <Scene>
    <div className={card}>
      <div className="flex items-center justify-between text-sm">
        <span className="font-semibold">Credits left</span>
        <span className="tabular-nums text-muted">0 left</span>
      </div>
      <div className="mt-3 h-2 overflow-hidden rounded-full bg-mist">
        <div className="h-full w-[3%] rounded-full bg-amber-ink" />
      </div>
      <p className="mt-3 text-[13px] text-body">Stopped mid-task</p>
    </div>
    <div className={`${card} ml-8 mt-3 flex items-center gap-2.5 py-3`}>
      <span className="grid size-7 place-items-center rounded-full bg-mist text-[13px] text-muted">⏱</span>
      <span className="text-[13px] leading-snug">Waiting an hour before one note</span>
    </div>
  </Scene>
);

const JOURNEYS: Journey[] = [
  {
    where: "At checkout",
    title: "Payments that didn't finish",
    body: "Declined cards, transfers that never landed, checkouts closed halfway. Kemi reads why from your provider and sends the right next step.",
    rule: "Re-checked before every message. At most three, never 8pm to 8am.",
    needs: "One read-only key",
    needsKind: "key",
    scene: CheckoutScene,
  },
  {
    where: "After sign-up",
    title: "People who never started",
    body: "Someone joined and went quiet. Kemi sends them the first step, and stops the moment they start.",
    rule: "From 3 hours after sign-up. Two emails at most, ever.",
    needs: "Your app's hourly report",
    needsKind: "report",
    scene: SignupScene,
  },
  {
    where: "Mid-task",
    title: "Hit their limit mid-task",
    body: "A customer ran out of credits, quota or their plan's limit halfway through something. Kemi gives them time to top up or upgrade, then sends one note.",
    rule: "One hour's grace, then one email. Nothing if they top up.",
    needs: "Your app's hourly report",
    needsKind: "report",
    scene: CreditsScene,
  },
];

export function Journeys() {
  return (
    <div className="mt-12 grid gap-5 md:grid-cols-2 lg:grid-cols-3 lg:gap-6">
      {JOURNEYS.map((j, i) => (
        <article key={j.title} className={`flex flex-col rounded-[28px] border border-line bg-white p-3 ${i === 0 ? "md:col-span-2 lg:col-span-1" : ""}`}>
          {j.scene}
          <div className="flex flex-1 flex-col px-4 pb-4 pt-6 sm:px-5">
            <p className="text-sm font-semibold text-green-deep">{j.where}</p>
            <h3 className={`${display} mt-2 text-[26px] leading-tight`}>{j.title}</h3>
            <p className="mt-3 text-base leading-relaxed text-body">{j.body}</p>
            <p className="mt-4 flex gap-2.5 text-[15px] leading-snug text-ink">
              <span aria-hidden="true" className="mt-0.5 grid size-5 flex-none place-items-center rounded-full bg-green-soft text-[11px] font-bold text-green-deep">✓</span>
              {j.rule}
            </p>
            <div className="mt-auto pt-6">
              <div className="flex items-center justify-between gap-3 border-t border-line pt-5">
                <span className="text-sm text-muted">You connect</span>
                <span className={`rounded-full px-3 py-1 text-[13px] font-semibold ${j.needsKind === "key" ? "bg-green-soft text-green-deep" : "bg-mist text-ink"}`}>
                  {j.needs}
                </span>
              </div>
            </div>
          </div>
        </article>
      ))}
    </div>
  );
}
