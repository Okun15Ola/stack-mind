"use client";

import { useEffect, useRef, useState } from "react";

// "Watch Kemi work": a short, looping, captioned animation of one real path
// through the pipeline. Above ground is what the customer sees; below is what
// Kemi does. It plays when scrolled into view, has play/pause and chapters,
// and shows a still, complete picture when the visitor prefers reduced motion.

type Surface = "declined" | "waiting" | "email" | "paid" | "quiet";

const STAGES = ["Spots it", "Asks Paystack again", "Works out why", "Checks your rules", "Sends one message"];

const SCENES: { caption: string; stage: number; surface: Surface; done?: boolean }[] = [
  { caption: "A customer's card is declined at checkout. They leave.", stage: 0, surface: "declined" },
  { caption: "Kemi asks Paystack again before anything else. Still unpaid.", stage: 1, surface: "waiting" },
  { caption: "She reads why it stopped: the bank declined the card.", stage: 2, surface: "waiting" },
  { caption: "She checks your rules: sending hours, first message, not opted out.", stage: 3, surface: "waiting" },
  { caption: "One email, written as you, with a link to try another card or pay by transfer.", stage: 4, surface: "email" },
  { caption: "They pay. Kemi stops there and tells you what happened.", stage: 4, surface: "paid", done: true },
  { caption: "If they'd already paid, Kemi stays quiet. No message at all.", stage: 1, surface: "quiet", done: true },
];

const SCENE_MS = 3200;

export function KemiFilm() {
  const root = useRef<HTMLDivElement>(null);
  const [scene, setScene] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [reduced, setReduced] = useState(false);
  const [userPaused, setUserPaused] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const set = () => setReduced(mq.matches);
    set();
    mq.addEventListener("change", set);
    return () => mq.removeEventListener("change", set);
  }, []);

  // Play when on screen, pause when scrolled away (unless the visitor paused).
  useEffect(() => {
    const el = root.current;
    if (!el || reduced) return;
    const io = new IntersectionObserver(([e]) => setPlaying(e.isIntersecting && !userPaused), { threshold: 0.45 });
    io.observe(el);
    return () => io.disconnect();
  }, [reduced, userPaused]);

  useEffect(() => {
    if (!playing || reduced) return;
    const t = setTimeout(() => setScene((s) => (s + 1) % SCENES.length), SCENE_MS);
    return () => clearTimeout(t);
  }, [playing, scene, reduced]);

  const s = reduced ? SCENES[5] : SCENES[scene];
  const quiet = s.surface === "quiet";

  const toggle = () => {
    setUserPaused(playing);
    setPlaying(!playing);
  };

  return (
    <div ref={root} className="overflow-hidden rounded-[28px] bg-ink text-white">
      {/* Above ground: what the customer sees */}
      <div className="relative px-5 pb-8 pt-7 sm:px-10 sm:pt-9">
        <p className="text-sm font-semibold text-night-text">What your customer sees</p>
        <div className="mt-5 flex min-h-[176px] items-center justify-center">
          <SurfaceCard surface={s.surface} />
        </div>
      </div>

      {/* The ground line */}
      <div aria-hidden="true" className="relative h-px bg-white/15">
        <span className="absolute -top-3 left-5 bg-ink px-2 text-xs text-night-text sm:left-10">Underneath, Kemi works</span>
      </div>

      {/* Below ground: Kemi's steps */}
      <div className="bg-[#0B1524] px-5 pb-6 pt-9 sm:px-10">
        <ol className="relative grid gap-3 md:grid-cols-5 md:gap-0">
          {STAGES.map((label, i) => {
            const skipped = quiet && i > 1;
            const reached = !skipped && i <= s.stage;
            const current = i === s.stage && !s.done;
            return (
              <li key={label} className="relative flex items-center gap-3 md:flex-col md:items-start md:gap-3 md:pr-4">
                {/* connector to the next step */}
                {i < STAGES.length - 1 ? (
                  <span aria-hidden="true" className="absolute left-[15px] top-8 h-[calc(100%-20px)] w-0.5 bg-white/10 md:left-8 md:top-[15px] md:h-0.5 md:w-[calc(100%-32px)]">
                    <span className="block h-0 w-full bg-[#7DD3A8] transition-all duration-700 ease-out md:hidden" style={{ height: !skipped && i < s.stage ? "100%" : "0%" }} />
                    <span className="hidden h-full bg-[#7DD3A8] transition-all duration-700 ease-out md:block" style={{ width: !skipped && i < s.stage ? "100%" : "0%" }} />
                  </span>
                ) : null}
                <span
                  className={`relative z-10 grid size-8 flex-none place-items-center rounded-full text-sm font-semibold transition-colors duration-500 ${
                    skipped ? "bg-white/5 text-white/30" : reached ? "bg-[#7DD3A8] text-ink" : "bg-white/10 text-night-text"
                  } ${current && playing ? "ring-4 ring-[#7DD3A8]/30" : ""}`}
                >
                  {reached && (i < s.stage || s.done) ? "✓" : i + 1}
                </span>
                <span className={`text-[15px] font-medium transition-colors duration-500 ${skipped ? "text-white/30 line-through" : reached ? "text-white" : "text-night-text"}`}>
                  {label}
                </span>
              </li>
            );
          })}
        </ol>

        <p aria-live="polite" className="mt-8 min-h-[56px] max-w-[720px] text-lg leading-snug sm:text-xl">
          {s.caption}
        </p>

        {/* Controls, like a video */}
        <div className="mt-5 flex items-center gap-4 border-t border-white/10 pt-5">
          {!reduced ? (
            <button
              type="button"
              onClick={toggle}
              aria-label={playing ? "Pause" : "Play"}
              className="grid size-11 flex-none place-items-center rounded-full bg-white text-ink hover:bg-[#7DD3A8]"
            >
              {playing ? (
                <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><rect x="3" y="2" width="3.5" height="12" rx="1" fill="currentColor" /><rect x="9.5" y="2" width="3.5" height="12" rx="1" fill="currentColor" /></svg>
              ) : (
                <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2.5v11a.8.8 0 0 0 1.2.7l9-5.5a.8.8 0 0 0 0-1.4l-9-5.5A.8.8 0 0 0 4 2.5Z" fill="currentColor" /></svg>
              )}
            </button>
          ) : null}
          <div className="flex flex-1 gap-1.5" role="group" aria-label="Chapters">
            {SCENES.map((_, i) => (
              <button
                key={i}
                type="button"
                aria-label={`Chapter ${i + 1} of ${SCENES.length}`}
                aria-current={i === scene ? "step" : undefined}
                onClick={() => {
                  setScene(i);
                  if (!reduced) {
                    setUserPaused(false);
                    setPlaying(true);
                  }
                }}
                className="group flex-1 py-2"
              >
                <span className="block h-1 overflow-hidden rounded-full bg-white/15">
                  <span
                    key={`${i}-${scene}-${playing}`}
                    className="block h-full rounded-full bg-[#7DD3A8]"
                    style={
                      i < scene
                        ? { width: "100%" }
                        : i === scene && playing && !reduced
                          ? { width: "100%", animation: `kemi-fill ${SCENE_MS}ms linear` }
                          : { width: i === scene ? "100%" : "0%" }
                    }
                  />
                </span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function SurfaceCard({ surface }: { surface: Surface }) {
  const base = "w-full max-w-[360px] rounded-2xl bg-white p-5 text-ink shadow-[0_20px_40px_-20px_rgba(0,0,0,0.6)] transition-all duration-500";
  if (surface === "email") {
    return (
      <div key="email" className={`${base} animate-[kemi-in_.5s_ease-out]`}>
        <p className="text-xs text-muted">Inbox</p>
        <p className="mt-1 font-semibold">Your order is still waiting</p>
        <p className="mt-1 text-sm leading-snug text-body">Your card was declined by your bank. You can try another card or pay by transfer here.</p>
        <span className="mt-3 inline-block rounded-full bg-green px-4 py-2 text-sm font-semibold text-white">Finish paying</span>
      </div>
    );
  }
  const rows: Record<Exclude<Surface, "email">, { title: string; note: string; badge: string; tone: string }> = {
    declined: { title: "Checkout ₦15,999", note: "Card declined by the bank", badge: "Unpaid", tone: "bg-red-50 text-red-800" },
    waiting: { title: "Checkout ₦15,999", note: "Customer has left the page", badge: "Unpaid", tone: "bg-amber-soft text-amber-ink" },
    paid: { title: "Checkout ₦15,999", note: "Paid by transfer, 2 hours later", badge: "Paid", tone: "bg-green-soft text-green-deep" },
    quiet: { title: "Checkout ₦7,000", note: "Paid on their own, 40 minutes later", badge: "Paid", tone: "bg-green-soft text-green-deep" },
  };
  const r = rows[surface];
  return (
    <div className={base}>
      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="font-semibold">{r.title}</p>
          <p className="mt-1 text-sm text-body">{r.note}</p>
        </div>
        <span className={`whitespace-nowrap rounded-full px-2.5 py-1 text-[13px] font-semibold ${r.tone}`}>{r.badge}</span>
      </div>
    </div>
  );
}
