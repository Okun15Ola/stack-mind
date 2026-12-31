import { CONTACT_CAP, emailHash, emailOrNull, unsubscribeUrl, whyUrls, withinSendingHours } from "@/lib/contact";
import { diagnoseStall } from "@/lib/diagnose";
import { smtpMailer, type Mailer } from "@/lib/mailer";
import { decide, validFallback, validRules, type DiagnosisForMandate, type MandateRule, type NoActionReason, type RemedyType } from "@/lib/mandate";
import { renderRemedy, type MerchantProfile } from "@/lib/remedies";
import type { ProviderSet } from "@/lib/payment-provider";
import { reverifyStall, type ReverifyResult, type VerifiedStall } from "@/lib/reverify";
import { cloudApiSender, consentedWhatsApp, phoneHash, whatsAppEnabled, whatsAppRemedy, type WhatsAppSender } from "@/lib/whatsapp";
import { recoveryAlert, shouldAlert, stallAlert, type AlertNote } from "@/lib/owner-alerts";
import { digestDue, digestEmail, summarise, type DigestStall } from "@/lib/digest";
import { detectIssues, type IssueFacts } from "@/lib/issues";
import { runFailureEmail, scrubError, type RunJob } from "@/lib/run-failure";
import { signInEmail } from "@/lib/console-auth";
import {
  CREDITS_MAX_AGE_MS,
  CREDITS_NUDGE_AFTER_MS,
  FIRST_NUDGE_AFTER_MS,
  FRESH_MS,
  MAX_SIGNUP_AGE_MS,
  activationEmail,
  creditsEmail,
  creditsStep,
  creditsWording,
  nextStep,
  type JourneyCandidate,
  type JourneyKind,
  type StepDecision,
} from "@/lib/journey";
import { supabaseAdmin } from "@/lib/supabase-admin";

// The act stage: diagnosed stall -> Mandate lookup -> one email, or nothing.
//
// Order per stall, and why:
//   1. cheap local checks (in scope, has an email, not opted out);
//   2. reverifyStall(): never chase someone who already paid;
//   3. diagnose if not yet diagnosed (diagnosis needs that fresh verification);
//   4. decide(): a lookup against the owner's rules, never a judgement;
//   5. contact cap, then record the action with exactly what would be sent;
//   6. reverifyStall() AGAIN, immediately before executing. A payment that
//      lands in between cancels the action (database trigger);
//   7. dry-run: record it as skipped with dry_run: true and send nothing.
//      live: only for a rule Okunola signed off (live_approved_at), with
//      OPADA_ACT_LIVE=true. The database refuses a
//      live action without the sign-off whatever the env says.
//
// Logs carry stall ids, references and outcome codes only. Never an address.
//
// Per merchant: each merchant_profile row is one merchant's Mandate. Rules,
// candidate stalls, the contact cap and actions are all filtered by that
// merchant's id in the query, and the stall's merchant is checked again in
// code. One merchant's rules never act on another merchant's buyers.
// Opt-outs (contact_suppressions) are global on purpose: an opt-out is
// honoured across every merchant.

// A buyer gets at least this long to finish on their own before Kemi writes,
// and nothing older than the max is chased (Paystack abandons at ~24h).
export const MIN_STALL_AGE_MS = 60 * 60_000;
export const MAX_STALL_AGE_MS = 48 * 60 * 60_000;
export const MAX_STALLS_PER_RUN = 10;

// Recovery tracking (migration 0013): an in-scope stall that is still open is
// re-checked with its provider at most every FOLLOW_UP_EVERY_MS, for
// FOLLOW_UP_WINDOW_MS after it stalled (48h to act + 72h to pay). That is how
// a payment made after Kemi's message gets noticed and counted. Read-only:
// it only resolves stalls, never contacts anyone, so it runs in quiet hours.
export const FOLLOW_UP_EVERY_MS = 2 * 60 * 60_000;
export const FOLLOW_UP_WINDOW_MS = 5 * 24 * 60 * 60_000;
export const MAX_FOLLOW_UPS_PER_RUN = 15;
// Stalls that passed MAX_STALL_AGE_MS without Kemi ever deciding on them (the
// age limit ran out in quiet hours, or every run before it failed to verify
// or diagnose). The owner hears about each once, up to this long after it
// stalled. Reads and alerts only: never contacts the buyer.
export const AGED_OUT_ALERT_WINDOW_MS = 24 * 60 * 60_000;
export const MAX_AGED_OUT_ALERTS_PER_RUN = 10;
// Sign-up nudges looked at per merchant per run (src/lib/journey.ts).
export const MAX_ACTIVATIONS_PER_RUN = 25;

export type ActStall = {
  id: string;
  merchant_id: string;
  provider: string;
  provider_reference: string;
  status: string;
  amount: number | null;
  currency: string | null;
  customer_identifier: string | null;
  stalled_at: string;
  // From the payment's metadata, set by the merchant's checkout only when
  // the buyer opted in to WhatsApp (see src/lib/whatsapp.ts).
  whatsapp?: string | null;
  whatsapp_consent?: string | null;
};

export type ActionInsert = {
  stall_id: string;
  diagnosis_id: string;
  remedy_type: RemedyType;
  payload:
    | { channel: "email"; subject: string; text: string; link: string; rule_id: string }
    | { channel: "whatsapp"; template: string; language: string; params: string[]; rule_id: string };
  mode: "dry_run" | "live";
  status: "pending";
  customer_hash: string;
};

export type ActionPatch = {
  status: "executing" | "succeeded" | "failed" | "skipped";
  executed_at?: string;
  result?: Record<string, unknown>;
};

export interface ActStore {
  // Every merchant's profile (one row per merchant).
  loadProfiles(): Promise<MerchantProfile[]>;
  loadRules(merchantId: string): Promise<MandateRule[]>;
  candidateStalls(merchantId: string, prefix: string, from: Date, to: Date, limit: number): Promise<ActStall[]>;
  loadDiagnosis(stallId: string): Promise<DiagnosisForMandate | null>;
  // Global: an opt-out is honoured across every merchant.
  isSuppressed(hash: string): Promise<boolean>;
  // This merchant's actions for this buyer since `since` in this mode, not
  // cancelled or failed.
  recentContacts(merchantId: string, hash: string, since: Date, mode: "dry_run" | "live"): Promise<number>;
  hasAction(stallId: string, remedy: RemedyType): Promise<boolean>;
  insertAction(row: ActionInsert): Promise<string>;
  actionStatus(id: string): Promise<string>;
  markAction(id: string, patch: ActionPatch): Promise<void>;
  // Open, in-scope stalls that stalled after `since` and were last verified
  // before `checkedBefore` (or never). Optional so test fakes can omit it.
  followUpStalls?(merchantId: string, prefix: string, since: Date, checkedBefore: Date, limit: number): Promise<FollowUpStall[]>;
  // Owner alerts (migration 0016). Claim before sending: true only for the
  // first caller, so an alert goes out once. Optional so test fakes can omit them.
  claimOwnerAlert?(stallId: string, kind: "stall" | "recovery"): Promise<boolean>;
  releaseOwnerAlert?(stallId: string, kind: "stall" | "recovery"): Promise<void>;
  wasContacted?(stallId: string): Promise<boolean>;
  // Open, in-scope stalls that stalled in [from, to] and were never alerted
  // on. Optional so test fakes can omit it.
  agedOutStalls?(merchantId: string, prefix: string, from: Date, to: Date, limit: number): Promise<ActStall[]>;
  // Weekly digest (migration 0018). Optional so test fakes can omit them.
  digestStalls?(merchantId: string, prefix: string, from: Date, to: Date): Promise<DigestStall[]>;
  claimDigest?(merchantId: string, weekStart: string): Promise<boolean>;
  releaseDigest?(merchantId: string, weekStart: string): Promise<void>;
  // "Kemi chases you" (migration 0019). Optional so test fakes can omit them.
  issueFacts?(merchantId: string, prefix: string, since: Date, failedSince: Date): Promise<IssueFacts>;
  claimIssue?(merchantId: string, signal: string, day: string): Promise<boolean>;
  releaseIssue?(merchantId: string, signal: string, day: string): Promise<void>;
  // Sign-up nudge (migration 0021). Optional so test fakes can omit them.
  activationCandidates?(merchantId: string, freshSince: Date, signedUpFrom: Date, signedUpTo: Date, limit: number): Promise<JourneyCandidate[]>;
  // "Out of credits" (migration 0022): people who hit the word wall in [from, to].
  creditsCandidates?(merchantId: string, freshSince: Date, occurredFrom: Date, occurredTo: Date, limit: number): Promise<JourneyCandidate[]>;
  claimJourneySend?(row: { candidate_id: string; merchant_id: string; step: 1 | 2; mode: "dry_run" | "live"; customer_hash: string }): Promise<string | null>;
  markJourneySend?(id: string, status: "sent" | "skipped" | "failed"): Promise<void>;
  // Operator crash email (migration 0023): one per job per day.
  claimRunFailure?(job: RunJob, day: string): Promise<boolean>;
  releaseRunFailure?(job: RunJob, day: string): Promise<void>;
}

export type FollowUpStall = {
  id: string;
  provider: string;
  provider_reference?: string;
  amount?: number | null;
  currency?: string | null;
  owner_alerted_at?: string | null;
};

export type FollowUps = { checked: number; paid: number; failed: number };

export type StallOutcome =
  | "paid"
  | "no_email"
  | "opted_out"
  | "out_of_scope"
  | "diagnosis_failed"
  | "verify_failed"
  | "already_acted"
  | "contact_cap"
  | "dry_run_recorded"
  | "sent"
  | "send_failed"
  | "record_failed"
  | NoActionReason;

export type MerchantRun = "ran" | "quiet_hours";

export type ActResult =
  | { ran: false; why: "disabled" | "no_profile" | "quiet_hours" }
  | {
      ran: true;
      mode: "dry_run" | "live";
      checked: number;
      outcomes: Record<string, StallOutcome>;
      // What happened per merchant this run.
      merchants: Record<string, MerchantRun>;
      // Present only when any open stall was re-checked this run.
      follow_ups?: FollowUps;
    };

export type ActDeps = {
  store?: ActStore;
  reverify?: (stall: { id: string; provider: string }, merchantId: string) => Promise<ReverifyResult>;
  diagnose?: (stall: VerifiedStall) => Promise<unknown>;
  mailer?: () => Mailer;
  whatsapp?: () => WhatsAppSender;
  now?: () => Date;
  log?: (line: string) => void;
  env?: Record<string, string | undefined>;
};

// The act stage's own switch. Only the exact value "true" is on.
// OPADA_DRY_RUN is not read here: it belongs to the read-only live-key
// entrypoints (the poller needs it set), not to sending.
export function envAllowsLive(env: Record<string, string | undefined>): boolean {
  return env.OPADA_ACT_LIVE === "true";
}

// providers: one per payment provider this run may re-verify against, built
// by the entrypoint from keys it obtained itself. A stall whose provider is
// missing is never acted on (verify_failed).
// Either one set for every merchant, or (the act route) a function giving each
// merchant its own set, built from that merchant's own keys: a stall is then
// re-verified only with its own merchant's key.
export type ProvidersFor = (merchantId: string) => Promise<ProviderSet>;

export async function runAct(providers: ProviderSet | ProvidersFor, deps: ActDeps = {}): Promise<ActResult> {
  const env = deps.env ?? process.env;
  const log = deps.log ?? ((line: string) => console.log(line));
  const now = deps.now ?? (() => new Date());
  const store = deps.store ?? supabaseActStore();
  const reverify =
    deps.reverify ??
    (async (s: { id: string }, merchantId: string) =>
      reverifyStall(s.id, typeof providers === "function" ? await providers(merchantId) : providers));
  const diagnose = deps.diagnose ?? ((s: VerifiedStall) => diagnoseStall(s));
  let mailer: Mailer | null = null;
  const getMailer = () => (mailer ??= (deps.mailer ?? (() => smtpMailer(env)))());
  let waSender: WhatsAppSender | null = null;
  const getWhatsApp = () => (waSender ??= (deps.whatsapp ?? (() => cloudApiSender(env)))());

  // Kill switch. Unset is off.
  if (env.OPADA_ACT_ENABLED !== "true") return { ran: false, why: "disabled" };

  const profiles = await store.loadProfiles();
  if (profiles.length === 0) return { ran: false, why: "no_profile" };

  const start = now();
  const envLive = envAllowsLive(env);
  const outcomes: Record<string, StallOutcome> = {};
  const merchants: Record<string, MerchantRun> = {};
  let checked = 0;
  const followUps: FollowUps = { checked: 0, paid: 0, failed: 0 };
  const notes = new Map<string, AlertNote>(); // what Kemi found per stall, for the owner alert

  for (const profile of profiles) {
    await followUp(profile);
    await alertAgedOut(profile);
    await sendDigest(profile);
    if (!withinSendingHours(start, profile)) {
      merchants[profile.merchant_id] = "quiet_hours";
      continue;
    }
    merchants[profile.merchant_id] = "ran";
    await alertIssues(profile);
    await runActivation(profile);
    await runCreditsRanOut(profile);
    const rules = validRules(await store.loadRules(profile.merchant_id));
    const stalls = await store.candidateStalls(
      profile.merchant_id,
      profile.reference_prefix,
      new Date(start.getTime() - MAX_STALL_AGE_MS),
      new Date(start.getTime() - MIN_STALL_AGE_MS),
      MAX_STALLS_PER_RUN,
    );
    checked += stalls.length;

    for (const stall of stalls) {
      let outcome: StallOutcome;
      try {
        outcome = await actOnStall(profile, rules, stall);
      } catch (err) {
        log(`[act] stall ${stall.id}: stopped (${err instanceof Error ? err.message : "unknown error"})`);
        outcome = "record_failed";
      }
      outcomes[stall.provider_reference] = outcome;
      log(`[act] ${stall.provider_reference}: ${outcome}`);
      if (shouldAlert(outcome)) await alertStall(profile, stall, outcome, notes.get(stall.id) ?? {});
    }
  }
  if (followUps.checked > 0) log(`[act] follow-ups ${JSON.stringify(followUps)}`);
  if (Object.values(merchants).every((m) => m === "quiet_hours")) return { ran: false, why: "quiet_hours" };
  return {
    ran: true,
    mode: envLive ? "live" : "dry_run",
    checked,
    outcomes,
    merchants,
    ...(followUps.checked > 0 ? { follow_ups: followUps } : {}),
  };

  // Owner alerts. Never stop the run, and never log the addresses.
  async function alertStall(profile: MerchantProfile, stall: ActStall, outcome: string, note: AlertNote): Promise<void> {
    if (!profile.owner_alert_email || !store.claimOwnerAlert) return;
    try {
      if (!(await store.claimOwnerAlert(stall.id, "stall"))) return;
      const a = stallAlert(profile, stall, outcome, note);
      await sendAlert(profile, a).catch(async (err) => {
        await store.releaseOwnerAlert?.(stall.id, "stall");
        throw err;
      });
    } catch (err) {
      log(`[act] owner alert for ${stall.provider_reference} not sent (${err instanceof Error ? err.message : "unknown error"})`);
    }
  }

  async function alertRecovery(profile: MerchantProfile, stall: FollowUpStall): Promise<void> {
    if (!profile.owner_alert_email || !stall.owner_alerted_at || !store.claimOwnerAlert) return;
    try {
      if (!(await store.claimOwnerAlert(stall.id, "recovery"))) return;
      const contacted = (await store.wasContacted?.(stall.id)) ?? false;
      const a = recoveryAlert(profile, { provider_reference: stall.provider_reference ?? stall.id, amount: stall.amount ?? null, currency: stall.currency ?? null }, contacted);
      await sendAlert(profile, a).catch(async (err) => {
        await store.releaseOwnerAlert?.(stall.id, "recovery");
        throw err;
      });
    } catch (err) {
      log(`[act] recovery alert for stall ${stall.id} not sent (${err instanceof Error ? err.message : "unknown error"})`);
    }
  }

  function sendAlert(profile: MerchantProfile, a: { subject: string; text: string; html: string }) {
    return getMailer().send({
      to: profile.owner_alert_email!,
      fromName: "Kemi (Opada)",
      replyTo: profile.reply_to,
      subject: a.subject,
      text: a.text,
      html: a.html,
    });
  }

  // Journey nudges (src/lib/journey.ts): the sign-up nudge and "out of
  // credits". Sending hours only, the same opt-outs and contact cap as payment
  // recovery (one cap per buyer per merchant across every message), dry-run
  // unless the owner signed that kind off AND OPADA_ACT_LIVE. Never stops the
  // run; never logs an address.
  type JourneyRun = {
    kind: JourneyKind;
    label: string;
    liveApprovedAt: string | null | undefined;
    load: () => Promise<JourneyCandidate[]>;
    decide: (c: JourneyCandidate) => StepDecision;
    render: (c: JourneyCandidate, step: 1 | 2, unsub: string) => { subject: string; text: string; html: string };
  };

  async function runJourney(profile: MerchantProfile, j: JourneyRun): Promise<void> {
    if (!store.claimJourneySend || !store.markJourneySend) return;
    const tally = { sent: 0, dry_run: 0, skipped: 0, failed: 0 };
    let candidates: JourneyCandidate[];
    try {
      candidates = await j.load();
    } catch (err) {
      log(`[act] ${j.label} for ${profile.merchant_id} not loaded (${err instanceof Error ? err.message : "unknown error"})`);
      return;
    }
    const mode: "dry_run" | "live" = envLive && j.liveApprovedAt ? "live" : "dry_run";
    for (const c of candidates) {
      try {
        if (c.merchant_id !== profile.merchant_id) continue;
        const decision = j.decide(c);
        if (decision.step === null) continue;
        const email = emailOrNull(c.email);
        if (!email) { tally.skipped++; continue; }
        const hash = emailHash(email);
        if (await store.isSuppressed(hash)) { tally.skipped++; continue; }
        const since = new Date(start.getTime() - CONTACT_CAP.windowDays * 86_400_000);
        if ((await store.recentContacts(profile.merchant_id, hash, since, mode)) >= CONTACT_CAP.messages) { tally.skipped++; continue; }
        const id = await store.claimJourneySend({ candidate_id: c.id, merchant_id: profile.merchant_id, step: decision.step, mode, customer_hash: hash });
        if (!id) continue;
        if (mode === "dry_run") {
          await store.markJourneySend(id, "skipped");
          tally.dry_run++;
          continue;
        }
        const unsub = unsubscribeUrl(hash, env, profile.unsubscribe_base_url ?? null);
        const e = j.render(c, decision.step, unsub);
        try {
          await getMailer().send({
            to: email,
            ...buyerSender(profile, env),
            replyTo: profile.reply_to,
            subject: e.subject,
            text: e.text,
            html: e.html,
            unsubscribeUrl: unsub,
            merchantId: profile.merchant_id,
          });
          await store.markJourneySend(id, "sent");
          tally.sent++;
        } catch {
          await store.markJourneySend(id, "failed");
          tally.failed++;
        }
      } catch (err) {
        tally.failed++;
        log(`[act] ${j.label} for ${c.subject_ref} stopped (${err instanceof Error ? err.message : "unknown error"})`);
      }
    }
    if (tally.sent + tally.dry_run + tally.failed > 0) log(`[act] ${j.label} ${profile.merchant_id} ${JSON.stringify(tally)}`);
  }

  async function runActivation(profile: MerchantProfile): Promise<void> {
    const url = profile.activation_url;
    const load = store.activationCandidates;
    if (!url || !load) return;
    await runJourney(profile, {
      kind: "activation",
      label: "sign-up nudges",
      liveApprovedAt: profile.activation_live_approved_at,
      load: () =>
        load(
          profile.merchant_id,
          new Date(start.getTime() - FRESH_MS),
          new Date(start.getTime() - MAX_SIGNUP_AGE_MS),
          new Date(start.getTime() - FIRST_NUDGE_AFTER_MS),
          MAX_ACTIVATIONS_PER_RUN,
        ),
      decide: (c) => nextStep(c, start),
      render: (c, step, unsub) =>
        activationEmail(
          { ...profile, activation_url: url, activation_task: profile.activation_task ?? null, activation_exam_label: profile.activation_exam_label ?? null },
          step,
          c.exam_date,
          start,
          unsub,
        ),
    });
  }

  async function runCreditsRanOut(profile: MerchantProfile): Promise<void> {
    const url = profile.credits_url;
    const load = store.creditsCandidates;
    if (!url || !load) return;
    await runJourney(profile, {
      kind: "credits_ran_out",
      label: "out-of-credits nudges",
      liveApprovedAt: profile.credits_live_approved_at,
      load: () =>
        load(
          profile.merchant_id,
          new Date(start.getTime() - FRESH_MS),
          new Date(start.getTime() - CREDITS_MAX_AGE_MS),
          new Date(start.getTime() - CREDITS_NUDGE_AFTER_MS),
          MAX_ACTIVATIONS_PER_RUN,
        ),
      // A candidate on an offer with no complete wording is never emailed.
      decide: (c) => (creditsWording(profile, c.offer) ? creditsStep(c, start) : { step: null, why: "no_wording" }),
      render: (c, _step, unsub) => {
        const w = creditsWording(profile, c.offer)!;
        return creditsEmail({ display_name: profile.display_name, sender_name: profile.sender_name, credits_url: w.url, credits_offer: c.offer ? null : profile.credits_offer ?? null, credits_subject: w.subject, credits_message: w.message, credits_button: w.button }, unsub);
      },
    });
  }

  // Patterns across buyers that point at a problem on the owner's side.
  // Sending hours only, at most once per product per signal per day.
  async function alertIssues(profile: MerchantProfile): Promise<void> {
    if (!profile.owner_alert_email || !store.issueFacts || !store.claimIssue) return;
    try {
      const facts = await store.issueFacts(
        profile.merchant_id,
        profile.reference_prefix,
        new Date(start.getTime() - 15 * 86_400_000),
        new Date(start.getTime() - 86_400_000),
      );
      const day = start.toISOString().slice(0, 10);
      for (const issue of detectIssues(profile, facts, start)) {
        if (!(await store.claimIssue(profile.merchant_id, issue.signal, day))) continue;
        await sendAlert(profile, issue.email).catch(async (err) => {
          await store.releaseIssue?.(profile.merchant_id, issue.signal, day);
          throw err;
        });
        log(`[act] owner issue alert for ${profile.merchant_id}: ${issue.signal}`);
      }
    } catch (err) {
      log(`[act] issue alerts for ${profile.merchant_id} not sent (${err instanceof Error ? err.message : "unknown error"})`);
    }
  }

  // The weekly digest: Monday from 8am in the product's timezone, once per
  // week (claimed in the database first, released if the send fails). Never
  // stops the run, and carries no buyer data.
  async function sendDigest(profile: MerchantProfile): Promise<void> {
    if (!profile.owner_alert_email || !store.digestStalls || !store.claimDigest) return;
    const week = digestDue(start, profile.timezone);
    if (!week.due) return;
    try {
      if (!(await store.claimDigest(profile.merchant_id, week.weekStart))) return;
      try {
        const stalls = await store.digestStalls(profile.merchant_id, profile.reference_prefix, week.from, week.to);
        await sendAlert(profile, digestEmail(profile, summarise(stalls), week.label));
      } catch (err) {
        await store.releaseDigest?.(profile.merchant_id, week.weekStart);
        throw err;
      }
    } catch (err) {
      log(`[act] weekly digest for ${profile.merchant_id} not sent (${err instanceof Error ? err.message : "unknown error"})`);
    }
  }

  // Tell the owner about stalls Kemi never reached before they aged out. Runs
  // in quiet hours too: it emails the owner, never the buyer. Re-verified
  // first, so a payment that came in is never reported as unfinished; a
  // verify error skips it for this run.
  async function alertAgedOut(profile: MerchantProfile): Promise<void> {
    if (!profile.owner_alert_email || !store.agedOutStalls || !store.claimOwnerAlert) return;
    let stalls: ActStall[];
    try {
      stalls = await store.agedOutStalls(
        profile.merchant_id,
        profile.reference_prefix,
        new Date(start.getTime() - MAX_STALL_AGE_MS - AGED_OUT_ALERT_WINDOW_MS),
        new Date(start.getTime() - MAX_STALL_AGE_MS),
        MAX_AGED_OUT_ALERTS_PER_RUN,
      );
    } catch (err) {
      log(`[act] aged-out stalls for ${profile.merchant_id} not loaded (${err instanceof Error ? err.message : "unknown error"})`);
      return;
    }
    for (const stall of stalls) {
      if (stall.merchant_id !== profile.merchant_id || !stall.provider_reference.startsWith(profile.reference_prefix)) continue;
      try {
        if ((await reverify(stall, profile.merchant_id)).outcome === "resolved") continue;
      } catch {
        continue;
      }
      const diagnosis = await store.loadDiagnosis(stall.id).catch(() => null);
      await alertStall(profile, stall, "aged_out", { reason: diagnosis?.reason });
    }
  }

  // Re-check open stalls so a later payment is noticed (recovery tracking).
  // A failure here never stops the act run.
  async function followUp(profile: MerchantProfile): Promise<void> {
    if (!store.followUpStalls) return;
    let due: FollowUpStall[];
    try {
      due = await store.followUpStalls(
        profile.merchant_id,
        profile.reference_prefix,
        new Date(start.getTime() - FOLLOW_UP_WINDOW_MS),
        new Date(start.getTime() - FOLLOW_UP_EVERY_MS),
        MAX_FOLLOW_UPS_PER_RUN,
      );
    } catch (err) {
      log(`[act] follow-ups for ${profile.merchant_id} not loaded (${err instanceof Error ? err.message : "unknown error"})`);
      return;
    }
    for (const stall of due) {
      followUps.checked++;
      try {
        if ((await reverify(stall, profile.merchant_id)).outcome === "resolved") {
          followUps.paid++;
          await alertRecovery(profile, stall);
        }
      } catch {
        followUps.failed++;
      }
    }
  }

  async function actOnStall(profile: MerchantProfile, rules: MandateRule[], stall: ActStall): Promise<StallOutcome> {
    // The query filters on the merchant and the prefix too; these are the
    // second locks.
    if (stall.merchant_id !== profile.merchant_id) return "out_of_scope";
    if (!stall.provider_reference.startsWith(profile.reference_prefix)) return "out_of_scope";
    // Who can be reached, and how. WhatsApp needs the buyer's recorded
    // consent and the channel switched on; email needs an address. An
    // opt-out on EITHER identity stops every channel.
    const email = emailOrNull(stall.customer_identifier);
    const phone = whatsAppEnabled(env) ? consentedWhatsApp(stall.whatsapp, stall.whatsapp_consent) : null;
    if (!email && !phone) return "no_email";
    const emailKey = email ? emailHash(email) : null;
    const phoneKey = phone ? phoneHash(phone) : null;
    for (const key of [emailKey, phoneKey]) {
      if (key && (await store.isSuppressed(key))) return "opted_out";
    }
    // The cap counts per buyer: their email when we have it, else their number.
    const hash = (emailKey ?? phoneKey)!;

    // 1st re-verification: before diagnosing or deciding anything.
    let check: ReverifyResult;
    try {
      check = await reverify(stall, profile.merchant_id);
    } catch {
      return "verify_failed";
    }
    if (check.outcome === "resolved") return "paid";

    let diagnosis = await store.loadDiagnosis(stall.id);
    if (!diagnosis) {
      try {
        await diagnose(check.stall);
      } catch (err) {
        log(`[act] stall ${stall.id}: diagnosis failed (${err instanceof Error ? err.message : "unknown error"})`);
        return "diagnosis_failed";
      }
      diagnosis = await store.loadDiagnosis(stall.id);
      if (!diagnosis) return "diagnosis_failed";
    }

    const decision = decide(diagnosis, rules, validFallback(profile));
    notes.set(stall.id, { reason: diagnosis.reason });
    if (decision.kind === "none") return decision.why;
    const rule = decision.rule;
    notes.set(stall.id, { reason: diagnosis.reason, remedy: rule.remedy_type, fallback: decision.fallback === true });

    if (await store.hasAction(stall.id, rule.remedy_type)) return "already_acted";

    const mode: "dry_run" | "live" = envLive && rule.live_approved_at ? "live" : "dry_run";
    const since = new Date(now().getTime() - CONTACT_CAP.windowDays * 86_400_000);
    if ((await store.recentContacts(profile.merchant_id, hash, since, mode)) >= CONTACT_CAP.messages) return "contact_cap";

    // WhatsApp first when the buyer opted in and the merchant has an
    // approved template for this remedy; email otherwise.
    const wa = phone ? whatsAppRemedy(rule.remedy_type, profile, stall) : null;
    if (!wa && !email) return "no_email";
    notes.set(stall.id, { ...notes.get(stall.id), channel: wa ? "whatsapp" : "email" });
    const unsub = emailKey ? unsubscribeUrl(emailKey, env, profile.unsubscribe_base_url ?? null) : null;
    const why = !wa && email && unsub ? whyUrls(stall.id, env, profile.unsubscribe_base_url ?? null) : [];
    const email_ = !wa && email && unsub ? renderRemedy(rule.remedy_type, profile, stall, unsub, why) : null;

    const actionId = await store.insertAction({
      stall_id: stall.id,
      diagnosis_id: diagnosis.id,
      remedy_type: rule.remedy_type,
      payload: wa
        ? { channel: "whatsapp", template: wa.template, language: wa.language, params: wa.params, rule_id: rule.id }
        : { channel: "email", subject: email_!.subject, text: email_!.text, link: email_!.link, rule_id: rule.id },
      mode,
      status: "pending",
      customer_hash: hash,
    });

    // 2nd re-verification: immediately before executing. If the buyer paid,
    // the stall resolves and the database cancels this action.
    let again: ReverifyResult;
    try {
      again = await reverify(stall, profile.merchant_id);
    } catch {
      return "verify_failed";
    }
    if (again.outcome === "resolved") return "paid";
    if ((await store.actionStatus(actionId)) !== "pending") return "paid";

    if (mode === "dry_run") {
      await store.markAction(actionId, { status: "skipped", executed_at: now().toISOString(), result: { dry_run: true } });
      return "dry_run_recorded";
    }

    // Live. The move to executing is re-checked by the database (fresh
    // verification, stall not resolved).
    await store.markAction(actionId, { status: "executing" });
    try {
      if (wa) {
        const sent = await getWhatsApp().send(phone!, wa);
        await store.markAction(actionId, { status: "succeeded", executed_at: now().toISOString(), result: { channel: "whatsapp", message_id: sent.messageId } });
        return "sent";
      }
      const sent = await getMailer().send({
        to: email!,
        ...buyerSender(profile, env),
        replyTo: profile.reply_to,
        subject: email_!.subject,
        text: email_!.text,
        html: email_!.html,
        unsubscribeUrl: unsub!,
        merchantId: profile.merchant_id,
      });
      await store.markAction(actionId, { status: "succeeded", executed_at: now().toISOString(), result: { message_id: sent.messageId } });
      return "sent";
    } catch (err) {
      await store.markAction(actionId, {
        status: "failed",
        executed_at: now().toISOString(),
        result: { error: err instanceof Error ? err.message : "unknown error" },
      });
      return "send_failed";
    }
  }
}

// LIKE treats _ and % as wildcards; PassMate's prefix is "pm_".
// A crashed act run, reported to the operator (OPADA_OPERATOR_EMAIL), at most
// once a day. The entrypoint runs act after answering its cron caller, so the
// caller never sees the crash; this email is how it gets noticed. Never throws:
// a failure to report is logged and dropped. Carries no buyer data.
export type FailureReport = "sent" | "no_operator_email" | "already_sent_today" | "not_sent";

export async function reportActFailure(
  err: unknown,
  deps: { store?: Pick<ActStore, "claimRunFailure" | "releaseRunFailure">; mailer?: () => Mailer; now?: () => Date; log?: (line: string) => void; env?: Record<string, string | undefined> } = {},
): Promise<FailureReport> {
  const env = deps.env ?? process.env;
  const log = deps.log ?? ((line: string) => console.error(line));
  const at = (deps.now ?? (() => new Date()))();
  log(`[act] run failed: ${scrubError(err)}`);
  const to = env.OPADA_OPERATOR_EMAIL;
  if (!to) return "no_operator_email";
  const store = deps.store ?? supabaseActStore();
  const day = at.toISOString().slice(0, 10);
  try {
    if (!store.claimRunFailure || !(await store.claimRunFailure("act", day))) return "already_sent_today";
    const email = runFailureEmail("act", err, at);
    try {
      await (deps.mailer ?? (() => smtpMailer(env)))().send({ to, fromName: "Kemi (Opada)", replyTo: to, ...email });
    } catch (sendErr) {
      await store.releaseRunFailure?.("act", day);
      throw sendErr;
    }
    return "sent";
  } catch (e) {
    log(`[act] crash email not sent (${e instanceof Error ? e.message : "unknown error"})`);
    return "not_sent";
  }
}

// Who a buyer email is from. A merchant on platform sending shows as
// "<sender name> via Paywaken" from Paywaken's address, replies going to the
// merchant; otherwise the merchant's own name and From, as before.
export function buyerSender(
  profile: Pick<MerchantProfile, "sender_name" | "mail_from" | "send_via">,
  env: Record<string, string | undefined>,
): { fromName: string; fromAddress: string | null; via: "merchant" | "platform" } {
  if (profile.send_via === "platform") {
    return { fromName: `${profile.sender_name} via ${env.OPADA_PLATFORM_NAME?.trim() || "Paywaken"}`, fromAddress: null, via: "platform" };
  }
  return { fromName: profile.sender_name, fromAddress: profile.mail_from ?? null, via: "merchant" };
}

// A console sign-in link (src/lib/console-auth.ts), through the default
// login. The address never reaches a log.
export async function sendSignInLink(to: string, link: string, mailer: () => Mailer = () => smtpMailer()): Promise<void> {
  const email = signInEmail(link);
  await mailer().send({ to, fromName: process.env.OPADA_PLATFORM_NAME?.trim() || "Paywaken", replyTo: to, ...email });
}

export function likePrefix(prefix: string): string {
  return `${prefix.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

export function supabaseActStore(): ActStore {
  const db = () => supabaseAdmin();
  return {
    async loadProfiles() {
      const { data, error } = await db()
        .from("merchant_profile")
        .select(
          "merchant_id, display_name, sender_name, reply_to, reference_prefix, retry_url, quiet_end_hour, quiet_start_hour, timezone, mail_from, send_via, unsubscribe_base_url, retry_note, whatsapp_template_retry_link, whatsapp_template_transfer_option, whatsapp_language, fallback_remedy, fallback_live_approved_at, owner_alert_email, activation_url, activation_task, activation_exam_label, activation_live_approved_at, credits_url, credits_offer, credits_live_approved_at, credits_subject, credits_message, credits_button, credits_offers",
        )
        .order("merchant_id", { ascending: true });
      if (error) throw new Error(`act profiles: ${error.message}`);
      return (data ?? []) as MerchantProfile[];
    },
    async loadRules(merchantId) {
      const { data, error } = await db()
        .from("mandate_rules")
        .select("id, reason, remedy_type, band, min_confidence, enabled, live_approved_at")
        .eq("merchant_id", merchantId);
      if (error) throw new Error(`act rules: ${error.message}`);
      return validRules(data ?? []);
    },
    async candidateStalls(merchantId, prefix, from, to, limit) {
      const { data, error } = await db()
        .from("stalls")
        .select(
          "id, merchant_id, provider, provider_reference, status, amount, currency, customer_identifier, stalled_at, whatsapp:payload->metadata->>opada_whatsapp, whatsapp_consent:payload->metadata->>opada_whatsapp_consent",
        )
        .eq("merchant_id", merchantId)
        .in("status", ["new", "diagnosed"])
        .like("provider_reference", likePrefix(prefix))
        .gte("stalled_at", from.toISOString())
        .lte("stalled_at", to.toISOString())
        .order("stalled_at", { ascending: true })
        .limit(limit);
      if (error) throw new Error(`act stalls: ${error.message}`);
      return (data ?? []) as ActStall[];
    },
    async loadDiagnosis(stallId) {
      const { data, error } = await db()
        .from("diagnoses")
        .select("id, reason, confidence, first_hand_evidence")
        .eq("stall_id", stallId)
        .maybeSingle<{ id: string; reason: string; confidence: number | string; first_hand_evidence: string[] }>();
      if (error) throw new Error(`act diagnosis: ${error.message}`);
      return data ? { ...data, confidence: Number(data.confidence) } : null;
    },
    async claimOwnerAlert(stallId, kind) {
      const col = kind === "stall" ? "owner_alerted_at" : "owner_recovery_alerted_at";
      const { data, error } = await db().from("stalls").update({ [col]: new Date().toISOString() }).eq("id", stallId).is(col, null).select("id");
      if (error) throw new Error(`act owner alert claim: ${error.code ?? "unknown"}`);
      return (data ?? []).length > 0;
    },
    async releaseOwnerAlert(stallId, kind) {
      const col = kind === "stall" ? "owner_alerted_at" : "owner_recovery_alerted_at";
      await db().from("stalls").update({ [col]: null }).eq("id", stallId);
    },
    async wasContacted(stallId) {
      const { count, error } = await db()
        .from("actions")
        .select("id", { count: "exact", head: true })
        .eq("stall_id", stallId)
        .eq("status", "succeeded");
      if (error) throw new Error(`act contacted: ${error.code ?? "unknown"}`);
      return (count ?? 0) > 0;
    },
    async isSuppressed(hash) {
      const { count, error } = await db()
        .from("contact_suppressions")
        .select("email_hash", { count: "exact", head: true })
        .eq("email_hash", hash);
      if (error) throw new Error(`act suppressions: ${error.message}`);
      return (count ?? 0) > 0;
    },
    async recentContacts(merchantId, hash, since, mode) {
      const { count, error } = await db()
        .from("actions")
        .select("id", { count: "exact", head: true })
        .eq("merchant_id", merchantId)
        .eq("customer_hash", hash)
        .eq("mode", mode)
        .gte("created_at", since.toISOString())
        .not("status", "in", "(cancelled,failed)");
      if (error) throw new Error(`act contact cap: ${error.message}`);
      // Sign-up nudges count too: one cap per buyer per merchant, whatever the message.
      const { count: nudges, error: e2 } = await db()
        .from("journey_sends")
        .select("id", { count: "exact", head: true })
        .eq("merchant_id", merchantId)
        .eq("customer_hash", hash)
        .eq("mode", mode)
        .gte("created_at", since.toISOString())
        .neq("status", "failed");
      // Before migration 0021 runs there are no nudges to count, and payment
      // recovery must not stop over it: only a missing table is tolerated.
      if (e2 && e2.code !== "42P01" && e2.code !== "PGRST205") throw new Error(`act contact cap: ${e2.message}`);
      return (count ?? 0) + (nudges ?? 0);
    },
    async hasAction(stallId, remedy) {
      const { count, error } = await db()
        .from("actions")
        .select("id", { count: "exact", head: true })
        .eq("stall_id", stallId)
        .eq("remedy_type", remedy);
      if (error) throw new Error(`act existing action: ${error.message}`);
      return (count ?? 0) > 0;
    },
    async insertAction(row) {
      const { data, error } = await db().from("actions").insert(row).select("id").single<{ id: string }>();
      if (error) throw new Error(`act insert: ${error.code === "23505" ? "already exists" : error.message}`);
      return data.id;
    },
    async actionStatus(id) {
      const { data, error } = await db().from("actions").select("status").eq("id", id).single<{ status: string }>();
      if (error) throw new Error(`act action status: ${error.message}`);
      return data.status;
    },
    async activationCandidates(merchantId, freshSince, signedUpFrom, signedUpTo, limit) {
      const { data, error } = await db()
        .from("journey_candidates")
        .select("id, merchant_id, subject_ref, email, signed_up_at, exam_date, last_reported_at, sends:journey_sends(step, status, created_at)")
        .eq("merchant_id", merchantId)
        .eq("kind", "activation")
        .gte("last_reported_at", freshSince.toISOString())
        .gte("signed_up_at", signedUpFrom.toISOString())
        .lte("signed_up_at", signedUpTo.toISOString())
        .order("signed_up_at", { ascending: true })
        .limit(limit);
      if (error) throw new Error(`act sign-up nudges: ${error.message}`);
      return (data ?? []) as JourneyCandidate[];
    },
    async creditsCandidates(merchantId, freshSince, occurredFrom, occurredTo, limit) {
      const { data, error } = await db()
        .from("journey_candidates")
        .select("id, merchant_id, subject_ref, email, signed_up_at, occurred_at, exam_date, offer, last_reported_at, sends:journey_sends(step, status, created_at)")
        .eq("merchant_id", merchantId)
        .eq("kind", "credits_ran_out")
        .gte("last_reported_at", freshSince.toISOString())
        .gte("occurred_at", occurredFrom.toISOString())
        .lte("occurred_at", occurredTo.toISOString())
        .order("occurred_at", { ascending: true })
        .limit(limit);
      if (error) throw new Error(`act out-of-credits nudges: ${error.message}`);
      return (data ?? []) as JourneyCandidate[];
    },
    async claimJourneySend(row) {
      const { data, error } = await db()
        .from("journey_sends")
        .upsert(row, { onConflict: "candidate_id,step", ignoreDuplicates: true })
        .select("id");
      if (error) throw new Error(`act sign-up nudge claim: ${error.message}`);
      return (data?.[0] as { id: string } | undefined)?.id ?? null;
    },
    async markJourneySend(id, status) {
      const patch = status === "sent" ? { status, sent_at: new Date().toISOString() } : { status };
      const { error } = await db().from("journey_sends").update(patch).eq("id", id);
      if (error) throw new Error(`act sign-up nudge update: ${error.message}`);
    },
    async issueFacts(merchantId, prefix, since, failedSince) {
      const { data, error } = await db()
        .from("stalls")
        .select(
          "stalled_at, amount, currency, gateway_response, error_code, bank:payload->authorization->>bank, channel:payload->>channel, method:payload->payment_method->>type, diagnoses(reason, created_at)",
        )
        .eq("merchant_id", merchantId)
        .like("provider_reference", likePrefix(prefix))
        .gte("stalled_at", since.toISOString())
        .limit(5000);
      if (error) throw new Error(`act issues: ${error.message}`);
      const { count, error: e2 } = await db()
        .from("actions")
        .select("id", { count: "exact", head: true })
        .eq("merchant_id", merchantId)
        .eq("status", "failed")
        .gte("executed_at", failedSince.toISOString());
      if (e2) throw new Error(`act issues: ${e2.message}`);
      type Row = {
        stalled_at: string; amount: number | null; currency: string | null; gateway_response: string | null; error_code: string | null;
        bank: string | null; channel: string | null; method: string | null; diagnoses: { reason: string; created_at: string }[] | null;
      };
      return {
        failedSendsLastDay: count ?? 0,
        stalls: ((data ?? []) as Row[]).map((r) => ({
          stalled_at: r.stalled_at,
          amount: r.amount,
          currency: r.currency,
          reason: [...(r.diagnoses ?? [])].sort((a, b) => a.created_at.localeCompare(b.created_at)).at(-1)?.reason ?? null,
          failure: r.error_code ?? r.gateway_response,
          method: r.method ?? r.channel,
          bank: r.bank,
        })),
      };
    },
    async claimIssue(merchantId, signal, day) {
      const { data, error } = await db()
        .from("issue_alerts")
        .upsert({ merchant_id: merchantId, signal, day }, { onConflict: "merchant_id,signal,day", ignoreDuplicates: true })
        .select("merchant_id");
      if (error) throw new Error(`act issue claim: ${error.message}`);
      return (data ?? []).length > 0;
    },
    async releaseIssue(merchantId, signal, day) {
      await db().from("issue_alerts").delete().eq("merchant_id", merchantId).eq("signal", signal).eq("day", day);
    },
    async claimRunFailure(job, day) {
      const { data, error } = await db()
        .from("run_failures")
        .upsert({ job, day }, { onConflict: "job,day", ignoreDuplicates: true })
        .select("job");
      if (error) throw new Error(`run failure claim: ${error.message}`);
      return (data ?? []).length > 0;
    },
    async releaseRunFailure(job, day) {
      await db().from("run_failures").delete().eq("job", job).eq("day", day);
    },
    async digestStalls(merchantId, prefix, from, to) {
      const { data, error } = await db()
        .from("stalls")
        .select("amount, currency, status, resolved_at, diagnoses(reason, created_at), actions(mode, status, executed_at, created_at), buyer_feedback(answer)")
        .eq("merchant_id", merchantId)
        .like("provider_reference", likePrefix(prefix))
        .gte("stalled_at", from.toISOString())
        .lt("stalled_at", to.toISOString())
        .limit(2000);
      if (error) throw new Error(`act digest: ${error.message}`);
      type Row = {
        amount: number | null; currency: string | null; status: string; resolved_at: string | null;
        diagnoses: { reason: string; created_at: string }[] | null;
        actions: { mode: "dry_run" | "live"; status: string; executed_at: string | null; created_at: string }[] | null;
        // One-to-one (stall_id is the key), so PostgREST returns an object or null.
        buyer_feedback: { answer: string } | { answer: string }[] | null;
      };
      const byTime = <T extends { created_at: string }>(xs: T[] | null) => [...(xs ?? [])].sort((a, b) => a.created_at.localeCompare(b.created_at));
      return ((data ?? []) as Row[]).map((r) => ({
        amount: r.amount,
        currency: r.currency,
        status: r.status,
        resolved_at: r.resolved_at,
        reason: byTime(r.diagnoses).at(-1)?.reason ?? null,
        action: byTime(r.actions)[0] ?? null,
        answer: (Array.isArray(r.buyer_feedback) ? r.buyer_feedback[0] : r.buyer_feedback)?.answer ?? null,
      }));
    },
    async claimDigest(merchantId, weekStart) {
      const { data, error } = await db()
        .from("digest_sends")
        .upsert({ merchant_id: merchantId, week_start: weekStart }, { onConflict: "merchant_id,week_start", ignoreDuplicates: true })
        .select("merchant_id");
      if (error) throw new Error(`act digest claim: ${error.message}`);
      return (data ?? []).length > 0;
    },
    async releaseDigest(merchantId, weekStart) {
      await db().from("digest_sends").delete().eq("merchant_id", merchantId).eq("week_start", weekStart);
    },
    async agedOutStalls(merchantId, prefix, from, to, limit) {
      const { data, error } = await db()
        .from("stalls")
        .select("id, merchant_id, provider, provider_reference, status, amount, currency, customer_identifier, stalled_at")
        .eq("merchant_id", merchantId)
        .in("status", ["new", "diagnosed"])
        .is("owner_alerted_at", null)
        .like("provider_reference", likePrefix(prefix))
        .gte("stalled_at", from.toISOString())
        .lte("stalled_at", to.toISOString())
        .order("stalled_at", { ascending: true })
        .limit(limit);
      if (error) throw new Error(`act aged-out: ${error.message}`);
      return (data ?? []) as ActStall[];
    },
    async followUpStalls(merchantId, prefix, since, checkedBefore, limit) {
      const { data, error } = await db()
        .from("stalls")
        .select("id, provider, provider_reference, amount, currency, owner_alerted_at")
        .eq("merchant_id", merchantId)
        .neq("status", "resolved")
        .like("provider_reference", likePrefix(prefix))
        .gte("stalled_at", since.toISOString())
        .or(`verified_at.is.null,verified_at.lt.${checkedBefore.toISOString()}`)
        .order("verified_at", { ascending: true, nullsFirst: true })
        .limit(limit);
      if (error) throw new Error(`act follow-ups: ${error.message}`);
      return (data ?? []) as { id: string; provider: string }[];
    },
    async markAction(id, patch) {
      const { error } = await db().from("actions").update(patch).eq("id", id);
      if (error) throw new Error(`act update ${patch.status}: ${error.message}`);
    },
  };
}
