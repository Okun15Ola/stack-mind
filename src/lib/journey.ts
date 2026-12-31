// Kemi's sign-up nudge ("activation", migration 0021).
//
// The merchant's server reports, every hour, the people who signed up and
// haven't used the product yet (POST /api/v1/journey, signed with the same
// Ed25519 emitter key as the behaviour trail). Opada never reads the
// merchant's database: being on the latest report IS the eligibility check.
// Someone who starts using the product drops off the merchant's list, and
// Kemi stops within the hour (FRESH_MS), the way a paid stall resolves.
//
// Two emails at most per person, ever:
//   step 1, from 3 hours after sign-up: the one thing to do first;
//   step 2, at least CONTACT_CAP.windowDays after step 1: the same, with a
//     countdown to their exam when the merchant knows the date.
// Same hard limits as payment recovery: sending hours, the contact cap
// (journey sends and payment actions count together), global opt-outs, the
// owner's own live sign-off (merchant_profile.activation_live_approved_at)
// and OPADA_ACT_LIVE. Dry-run by default.
//
// Unlike the behaviour trail, this contract carries the person's email: Kemi
// has to reach them. It never reaches logs, errors or a model.

import { verifyEmitterRequest, type EmitterKeyStore } from "@/lib/behaviour/auth";
import { CONTACT_CAP } from "@/lib/contact";

export const JOURNEY_KINDS = ["activation", "credits_ran_out"] as const;
export type JourneyKind = (typeof JOURNEY_KINDS)[number];

export const MAX_CANDIDATES = 500;
export const MAX_JOURNEY_BODY_BYTES = 256 * 1024;

// activation: signed_up_at is required. credits_ran_out: occurred_at (when
// they hit the wall) is required, and subject_ref names the episode (e.g. the
// merchant's failed run id), so a later episode is a new candidate.
// offer (credits_ran_out only, optional) names which of the merchant's own
// offers they hit, e.g. PassMate's "nclex" next to its Student plan, so Kemi
// uses that offer's wording (merchant_profile.credits_offers, migration 0030).
export type ReportedCandidate = {
  subject_ref: string;
  email: string;
  signed_up_at: string | null;
  occurred_at: string | null;
  exam_date: string | null;
  offer?: string | null;
};

const OFFER = /^[a-z][a-z0-9_]{0,31}$/;

export type JourneyReport = { kind: JourneyKind; candidates: ReportedCandidate[] };

export type JourneyParseError =
  | "not_json"
  | "not_an_object"
  | "unknown_field"
  | "bad_kind"
  | "candidates_not_array"
  | "too_many_candidates"
  | "bad_candidate";

const REF = /^[A-Za-z0-9_-]{8,64}$/;
const EMAIL = /^[^@\s]{1,64}@[^@\s]+\.[^@\s]{2,}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

// Strict: unknown fields are rejected, and errors never echo a value.
export function parseJourneyReport(raw: string): { ok: true; report: JourneyReport } | { ok: false; error: JourneyParseError } {
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return { ok: false, error: "not_json" };
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, error: "not_an_object" };
  const b = body as Record<string, unknown>;
  if (Object.keys(b).some((k) => k !== "kind" && k !== "candidates")) return { ok: false, error: "unknown_field" };
  if (!(JOURNEY_KINDS as readonly unknown[]).includes(b.kind)) return { ok: false, error: "bad_kind" };
  if (!Array.isArray(b.candidates)) return { ok: false, error: "candidates_not_array" };
  if (b.candidates.length > MAX_CANDIDATES) return { ok: false, error: "too_many_candidates" };
  const kind = b.kind as JourneyKind;
  const out: ReportedCandidate[] = [];
  const time = (v: unknown): string | null | undefined => {
    if (v === undefined || v === null) return null;
    const t = typeof v === "string" ? Date.parse(v) : NaN;
    return Number.isFinite(t) ? new Date(t).toISOString() : undefined;
  };
  for (const c of b.candidates) {
    if (!c || typeof c !== "object" || Array.isArray(c)) return { ok: false, error: "bad_candidate" };
    const r = c as Record<string, unknown>;
    if (Object.keys(r).some((k) => !["subject_ref", "email", "signed_up_at", "occurred_at", "exam_date", "offer"].includes(k))) return { ok: false, error: "unknown_field" };
    const offer = r.offer === undefined || r.offer === null ? null : r.offer;
    if (offer !== null && (kind !== "credits_ran_out" || typeof offer !== "string" || !OFFER.test(offer))) return { ok: false, error: "bad_candidate" };
    const email = typeof r.email === "string" ? r.email.trim().toLowerCase() : "";
    const signed = time(r.signed_up_at);
    const occurred = time(r.occurred_at);
    const exam = r.exam_date === undefined || r.exam_date === null ? null : r.exam_date;
    if (typeof r.subject_ref !== "string" || !REF.test(r.subject_ref)) return { ok: false, error: "bad_candidate" };
    if (!EMAIL.test(email) || email.length > 254) return { ok: false, error: "bad_candidate" };
    if (signed === undefined || occurred === undefined) return { ok: false, error: "bad_candidate" };
    if (kind === "activation" && !signed) return { ok: false, error: "bad_candidate" };
    if (kind === "credits_ran_out" && !occurred) return { ok: false, error: "bad_candidate" };
    if (exam !== null && (typeof exam !== "string" || !DATE.test(exam) || !Number.isFinite(Date.parse(exam)))) return { ok: false, error: "bad_candidate" };
    out.push({ subject_ref: r.subject_ref, email, signed_up_at: signed, occurred_at: occurred, exam_date: exam as string | null, offer: offer as string | null });
  }
  return { ok: true, report: { kind: b.kind as JourneyKind, candidates: out } };
}

// --- Who gets which step ------------------------------------------------------

// Being on a report older than this means the merchant no longer lists them.
// The merchant reports hourly; two missed reports and Kemi stops.
export const FRESH_MS = 2 * 60 * 60_000 + 10 * 60_000;
export const FIRST_NUDGE_AFTER_MS = 3 * 60 * 60_000;
// One hour past the contact-cap window, so step 1 has left the cap when step 2 is due.
export const SECOND_NUDGE_GAP_MS = CONTACT_CAP.windowDays * 24 * 60 * 60_000 + 60 * 60_000;
// Nobody is nudged for signing up more than this long ago.
export const MAX_SIGNUP_AGE_MS = 7 * 24 * 60 * 60_000;

export type JourneyCandidate = {
  id: string;
  merchant_id: string;
  subject_ref: string;
  email: string;
  signed_up_at: string | null;
  occurred_at?: string | null;
  exam_date: string | null;
  offer?: string | null;
  last_reported_at: string;
  sends: { step: number; status: string; created_at: string }[];
};

export type StepDecision = { step: 1 | 2 } | { step: null; why: "stale" | "too_soon" | "too_old" | "done" | "waiting" | "no_wording" };

export function nextStep(c: JourneyCandidate, now: Date): StepDecision {
  const t = now.getTime();
  if (t - Date.parse(c.last_reported_at) > FRESH_MS) return { step: null, why: "stale" };
  if (!c.signed_up_at) return { step: null, why: "too_old" };
  const age = t - Date.parse(c.signed_up_at);
  if (age < FIRST_NUDGE_AFTER_MS) return { step: null, why: "too_soon" };
  if (age > MAX_SIGNUP_AGE_MS) return { step: null, why: "too_old" };
  const counted = (s: { status: string }) => s.status !== "failed";
  const first = c.sends.find((s) => s.step === 1 && counted(s));
  if (!c.sends.some((s) => s.step === 1)) return { step: 1 };
  if (c.sends.some((s) => s.step === 2)) return { step: null, why: "done" };
  if (!first) return { step: null, why: "done" }; // step 1 failed: never retried as step 2
  return t - Date.parse(first.created_at) >= SECOND_NUDGE_GAP_MS ? { step: 2 } : { step: null, why: "waiting" };
}

// --- Out of credits ------------------------------------------------------------
//
// One email per episode: the person asked for something that needed credits
// (finalyear.ng: a chapter) and had too few. An hour's grace first, so someone
// already topping up isn't emailed; never more than 3 days after. Someone who
// tops up drops off the merchant's report and Kemi stops (FRESH_MS).

export const CREDITS_NUDGE_AFTER_MS = 60 * 60_000;
export const CREDITS_MAX_AGE_MS = 3 * 24 * 60 * 60_000;

export function creditsStep(c: JourneyCandidate, now: Date): StepDecision {
  const t = now.getTime();
  if (t - Date.parse(c.last_reported_at) > FRESH_MS) return { step: null, why: "stale" };
  if (!c.occurred_at) return { step: null, why: "too_old" };
  const age = t - Date.parse(c.occurred_at);
  if (age < CREDITS_NUDGE_AFTER_MS) return { step: null, why: "too_soon" };
  if (age > CREDITS_MAX_AGE_MS) return { step: null, why: "too_old" };
  return c.sends.length > 0 ? { step: null, why: "done" } : { step: 1 };
}

export type CreditsWording = { url: string; subject: string | null; message: string | null; button: string | null };

/**
 * The wording and link for an out-of-credits email. No offer: the merchant's
 * default (credits_url and 0029's fields). An offer: its entry in
 * credits_offers, used only if every field is there and sane; otherwise null
 * and nobody on that offer is emailed, rather than sent another offer's words.
 */
export function creditsWording(
  p: { credits_url?: string | null; credits_subject?: string | null; credits_message?: string | null; credits_button?: string | null; credits_offers?: unknown },
  offer: string | null | undefined,
): CreditsWording | null {
  if (!offer) return p.credits_url ? { url: p.credits_url, subject: p.credits_subject ?? null, message: p.credits_message ?? null, button: p.credits_button ?? null } : null;
  const all = p.credits_offers;
  if (!all || typeof all !== "object" || Array.isArray(all)) return null;
  const o = (all as Record<string, unknown>)[offer];
  if (!o || typeof o !== "object" || Array.isArray(o)) return null;
  const { url, subject, message, button } = o as Record<string, unknown>;
  const text = (v: unknown, min: number, max: number) => typeof v === "string" && v.trim().length >= min && v.trim().length <= max;
  if (typeof url !== "string" || !/^https:\/\/[^\s]+$/.test(url) || url.length > 500) return null;
  if (!text(subject, 3, 120) || !text(message, 20, 1200) || !text(button, 2, 40)) return null;
  return { url, subject: subject as string, message: message as string, button: button as string };
}

// The wording is the merchant's own when set (migration 0029: credits_subject,
// credits_message with paragraphs split by a blank line, credits_button);
// otherwise finalyear.ng's, which this email was first written for.
export function creditsEmail(
  p: {
    display_name: string; sender_name: string; credits_url: string; credits_offer: string | null;
    credits_subject?: string | null; credits_message?: string | null; credits_button?: string | null;
  },
  unsubscribeUrl: string,
): { subject: string; text: string; html: string } {
  const own = p.credits_message?.trim();
  const subject = p.credits_subject?.trim() || "Your next chapter is waiting";
  const lines = own
    ? own.split(/\n\s*\n/).map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean)
    : [
        `You asked ${p.display_name} to write your next chapter, but there weren't enough words left in your balance, so it didn't start.`,
        p.credits_offer ? `Top up (${p.credits_offer}) and pick up exactly where you left off. Nothing in your project is lost.` : "Top up and pick up exactly where you left off. Nothing in your project is lost.",
      ];
  const button = p.credits_button?.trim() || "Top up and continue";
  const stop = "Don't want these emails? Unsubscribe";
  const text = ["Hi,", "", ...lines.flatMap((l) => [l, ""]), `${button}: ${p.credits_url}`, "", p.sender_name, "", `${stop}: ${unsubscribeUrl}`].join("\n");
  const para = (s: string) => `<p style="margin:0 0 14px;font:15px/1.55 Arial,sans-serif;color:#0F2A28">${esc(s)}</p>`;
  const html = [
    `<div style="max-width:520px;margin:0 auto;padding:24px">`,
    para("Hi,"),
    ...lines.map(para),
    `<p style="margin:22px 0"><a href="${esc(p.credits_url)}" style="background:#0F766E;color:#fff;text-decoration:none;padding:12px 20px;border-radius:8px;font:600 15px Arial,sans-serif;display:inline-block">${esc(button)}</a></p>`,
    para(p.sender_name),
    `<p style="margin:28px 0 0;font:12px Arial,sans-serif;color:#6b7c7a"><a href="${esc(unsubscribeUrl)}" style="color:#6b7c7a">${esc(stop)}</a></p>`,
    `</div>`,
  ].join("");
  return { subject, text, html };
}

// --- The email ----------------------------------------------------------------

export type ActivationProfile = {
  display_name: string;
  sender_name: string;
  activation_url: string;
  activation_task: string | null;
  activation_exam_label: string | null;
  timezone: string;
};

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function daysUntil(examDate: string | null, now: Date, timezone: string): number | null {
  if (!examDate) return null;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const days = Math.round((Date.parse(`${examDate}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
  return days > 0 && days <= 365 ? days : null;
}

export function activationEmail(
  p: ActivationProfile,
  step: 1 | 2,
  examDate: string | null,
  now: Date,
  unsubscribeUrl: string,
): { subject: string; text: string; html: string } {
  const task = p.activation_task?.trim() || "the first step";
  const days = step === 2 && p.activation_exam_label ? daysUntil(examDate, now, p.timezone) : null;
  const subject =
    step === 1
      ? `Your ${p.display_name} account is ready`
      : days !== null
        ? `${days} days to your ${p.activation_exam_label}`
        : `Still want to give ${p.display_name} a go?`;
  const lines =
    step === 1
      ? [`You signed up for ${p.display_name} but haven't started yet.`, `The quickest way in: ${task}. It takes a few minutes and needs nothing from you.`]
      : [
          days !== null
            ? `${days} days to go until your ${p.activation_exam_label}. A few minutes a day from now adds up.`
            : `Your ${p.display_name} account is still ready whenever you are.`,
          `Start with ${task}.`,
          "This is the last email like this from us.",
        ];
  const button = "Start now";
  const stop = "Don't want these emails? Unsubscribe";
  const text = ["Hi,", "", ...lines.flatMap((l) => [l, ""]), `${button}: ${p.activation_url}`, "", p.sender_name, "", `${stop}: ${unsubscribeUrl}`].join("\n");
  const para = (s: string) => `<p style="margin:0 0 14px;font:15px/1.55 Arial,sans-serif;color:#0F2A28">${esc(s)}</p>`;
  const html = [
    `<div style="max-width:520px;margin:0 auto;padding:24px">`,
    para("Hi,"),
    ...lines.map(para),
    `<p style="margin:22px 0"><a href="${esc(p.activation_url)}" style="background:#0F766E;color:#fff;text-decoration:none;padding:12px 20px;border-radius:8px;font:600 15px Arial,sans-serif;display:inline-block">${esc(button)}</a></p>`,
    para(p.sender_name),
    `<p style="margin:28px 0 0;font:12px Arial,sans-serif;color:#6b7c7a"><a href="${esc(unsubscribeUrl)}" style="color:#6b7c7a">${esc(stop)}</a></p>`,
    `</div>`,
  ].join("");
  return { subject, text, html };
}

// --- Ingest: POST /api/v1/journey ---------------------------------------------


export interface JourneyStore {
  // Upserts every reported person and stamps last_reported_at = now.
  record(merchantId: string, kind: JourneyKind, candidates: ReportedCandidate[], now: Date): Promise<number>;
}

export async function handleJourneyReport(
  headers: { get(name: string): string | null },
  raw: Uint8Array,
  now: Date,
  deps: { keys: EmitterKeyStore; store: JourneyStore },
): Promise<{ status: number; body: Record<string, unknown> }> {
  if (raw.byteLength > MAX_JOURNEY_BODY_BYTES) return { status: 413, body: { error: "body_too_large" } };
  // Signature first, before the body is parsed (same contract as the trail).
  const auth = await verifyEmitterRequest(headers, raw, now, deps.keys);
  if (!auth.ok) return { status: 401, body: { error: auth.error } };
  const parsed = parseJourneyReport(Buffer.from(raw).toString("utf8"));
  if (!parsed.ok) return { status: 400, body: { error: parsed.error } };
  const recorded = await deps.store.record(auth.key.merchant_id, parsed.report.kind, parsed.report.candidates, now);
  return { status: 200, body: { recorded } };
}
