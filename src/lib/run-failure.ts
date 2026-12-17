// When a scheduled run crashes, tell the operator (Okunola), at most once a
// day per job. The act entrypoint answers its cron caller at once and does the
// work in after() (cron-job.org gives up after 30 seconds; a run can take up to
// 60), so the cron caller no longer sees a failure. This email is how one is
// noticed instead. Sent by act.ts (the only place that may use the mailer),
// claimed in run_failures (migration 0023) before sending.
//
// Carries no buyer data: the error text is cut short and any email address or
// long digit run in it is masked before it goes anywhere.

export type RunJob = "act";

export function scrubError(err: unknown): string {
  const raw = err instanceof Error ? `${err.name}: ${err.message}` : "unknown error";
  return raw
    .replace(/[^\s@<>()"',;:]+@[^\s@<>()"',;:]+/g, "[email]")
    .replace(/\+?\d[\d\s-]{7,}\d/g, "[number]")
    .slice(0, 300);
}

export function runFailureEmail(job: RunJob, err: unknown, at: Date): { subject: string; text: string; html: string } {
  const when = at.toISOString().replace("T", " ").slice(0, 16) + " UTC";
  const what = scrubError(err);
  const subject = `Kemi's ${job} run failed`;
  const text = [
    `Kemi's ${job} run crashed at ${when}.`,
    "",
    `Error: ${what}`,
    "",
    "Nothing was sent after the crash in that run. The next run starts on schedule; if it keeps failing, check the stack-mind logs on Vercel.",
    "You get at most one of these a day.",
  ].join("\n");
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const html = `<p>Kemi's ${job} run crashed at ${esc(when)}.</p><p>Error: <code>${esc(what)}</code></p><p>Nothing was sent after the crash in that run. The next run starts on schedule; if it keeps failing, check the stack-mind logs on Vercel.</p><p>You get at most one of these a day.</p>`;
  return { subject, text, html };
}
