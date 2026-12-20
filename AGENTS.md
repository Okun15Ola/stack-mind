<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## The product brief

- **`docs/brief.md` is the source of truth for what Opada is and what it promises** (decided 4 November 2026). That covers Kemi, what she sees, the Mandate, the stall taxonomy, the install paths, the guardrails and the measures. The Claude Docs version is a read-only pitch copy: never treat it as the spec, and if the two disagree, `docs/brief.md` wins.
- **Change the brief in the same PR as any code that changes what it promises**, so the two can't drift. The install paths drifted for weeks while the brief lived where build sessions couldn't read it.

## Unstall pipeline rules

**Re-verify before every diagnosis or action. No exceptions.** Chasing a customer who has already paid is the worst failure this product can have.

- Before diagnosing a stall, and again immediately before executing any action, call `reverifyStall()` from `src/lib/reverify.ts`.
- If it returns `resolved`, stop. The stall is marked `resolved` and its pending or scheduled actions are cancelled automatically.
- If it throws, stop. Don't fall back to acting on stale data.
- Diagnosis and action code should take a `VerifiedStall`, which only `reverifyStall()` can produce.
- A stall is re-verified only against its own provider (`stalls.provider`). `reverifyStall()` takes the run's providers and refuses a stall whose provider is unknown or missing (`providerFor()` in `src/lib/payment-provider.ts`). A reference unknown to the wrong provider would read as "not paid".
- The database enforces this independently. Inserting a diagnosis or an action, or moving an action to `executing`, is refused unless the stall was verified in the last 10 minutes and isn't resolved.
- New actions default to `mode = 'dry_run'`. Nothing runs in `live` mode, and no message reaches a real buyer, without Okunola's explicit sign-off.

### Payment providers (`src/lib/payment-provider.ts`)

- **Every provider sits behind `PaymentProvider`**: `listStalls`, `verify` and `rawFailureReason`. It is shaped like `DiagnosisModel`: the provider fetches and maps, and every judgement (why it stalled, whether to act) stays in Opada's code.
- **Paystack is `paystackProvider()` in `src/lib/paystack.ts`.** It makes the same calls in the same order as before the seam, through `paystackRequest()` and its allowlist.
- **Each provider has its own rules** (`RULES_FOR` in `src/lib/diagnose.ts`). `src/lib/gateway-rules.ts` is Paystack's and only ever reads Paystack's `gateway_response`. Don't assume one provider's failure text, or its mislabelling, means anything for another.
- **Stalls are unique per (merchant, provider, reference)** (migration 0010). Upsert on `STALL_CONFLICT_KEY` in `src/lib/poller.ts`.
- **Each provider polls with its own cursor and lease** (`pollerId`, a row in `poller_state`).

### Diagnosis (`src/lib/diagnose.ts`)

- **Classify on `gateway_response`, never on status or `abandoned_by`.** Paystack stores some declined cards as `abandoned` (real case `yi8ijvdw7mjns54`). Going by status, that reads as FORGOT when it's CARD_FAILING.
- **Don't build on `error_code`.** Paystack puts no code on the transaction, so the column stays empty.
- **Known gateway strings are classified by rules** in `src/lib/gateway-rules.ts`, with no model call. Add a rule only for unambiguous text, and add a test case with it.
- **Model calls go through `DiagnosisModel`** in `src/lib/diagnosis-model.ts`. Swap providers there; the classifier doesn't change.
- **Two env vars choose the model, read in this order:**

  | `DIAGNOSIS_MODEL_PROVIDER` | `DIAGNOSIS_MODEL` | Result |
  | --- | --- | --- |
  | unset, empty or `none` | anything, or unset | **Rules only.** No model is called and no API key is read. A stall the rules can't classify stays undiagnosed. If `DIAGNOSIS_MODEL` is set, it is ignored and a warning is logged. |
  | `groq` (**the documented default**, the only provider with a key today) | unset | `openai/gpt-oss-120b`, checked against Groq's live model list before first use. If Groq has retired it, diagnosis throws and says to set `DIAGNOSIS_MODEL`. |
  | `groq` | a Groq model id | That model, checked the same way. A `claude-…` id throws. |
  | `anthropic` | unset | `claude-haiku-5-5` at low effort. |
  | `anthropic` | a `claude-…` id | That model (e.g. `claude-opus-5-5`). Anything that isn't a `claude-…` id throws. |
  | anything else | anything | Throws. |

  `DIAGNOSIS_MODEL_PROVIDER` decides *whether* a model is used and whose; `DIAGNOSIS_MODEL` only picks *which* model from that provider. "Documented default" means it's what `.env.example` sets: in code, an unset provider is still rules only.
- **Refusals are never silent.** Every refusal is logged with the stall id, the model that refused and its category, and returned on the diagnosis result. When no model answers, or replies stay unparseable after a retry, the stall is flagged in `stalls.diagnosis_blocked` and left undiagnosed.
  - Anthropic: Haiku has no server-side fallback, so a Haiku refusal is retried once on `claude-sonnet-5-5`; the other models use Anthropic's server-side fallback.
  - Groq: the API has no refusal signal, so **an unreadable reply is never recorded as a refusal.** A reply that isn't an answer in the schema (prose, empty, not a JSON object) is *unparseable*: it is retried once, and a second unparseable reply flags the stall as `model_unparseable: <model> (2 attempts)`, distinct from `model_refused: …`. Only an explicit `refusal` field counts as a refusal. There is no fallback model.
- **Record only what the provider told us.** Don't infer a refusal, an outage or any other cause the provider didn't report. That is the same mistake as reading Paystack's `abandoned` status as "the buyer left".
- **`diagnoses.model` names the model that actually produced the answer**, read from the API response, never the model that was requested. After a fallback it is the fallback model. If a response doesn't say which model answered, diagnosis throws rather than guess.
- **Nothing from `stalls.payload` reaches a prompt unredacted.** `buildModelInput()` copies an allowlist of fields, and `assertNoPii()` must pass before any model call. Never spread or serialise the payload into a prompt.
- **A gap in our data is never sent as a fact about the buyer.** When a section of model input can't be filled (no Paystack checkout log, no card details, behaviour trail not connected for the merchant), send `{ "available": false, "why": … }` saying so, never a bare `null`. A section Paystack sends empty, such as `authorization: {}` or an object whose fields are all null, is unavailable too, never "available" with nulls.
  - **Known tension, not yet acted on:** `card_details` is listed as a gap whenever Paystack sends no card details. For a payment that was never attempted, absent card details is the expected state rather than missing evidence. We chose honesty over cleverness: the code doesn't guess whether a card should exist. Revisit this once the behaviour trail lets the model tell "never attempted" from "attempted and we lost the record". Don't change it before then.
  - **Availability is decided in exactly one place:** `section()` in `src/lib/redact.ts`. A section is available only if at least one field has a value (not null, not undefined, not an empty array). Every section goes through it, including new ones. Never write `available: true` or `available: false` anywhere else: `tests/section-availability.test.ts` fails if you do. This rule exists because "available" meant "the key exists" twice (PR 9 for checkout, PR 13 for card).
  - `section()` lives in `redact.ts` for now, but availability is about the shape of the evidence, not about keeping PII out, which is `redact.ts`'s job. **It's a candidate for its own module if `redact.ts` keeps growing.** If you move it, move the `availability:begin/end` markers with it and update the path in `tests/section-availability.test.ts`. The system prompt tells the model unavailable data is not evidence either way. Real case: `T169809891137085`, where `checkout: null` was read as "no checkout activity, so the payment was likely never attempted".
- **The model may return `INSUFFICIENT_EVIDENCE` instead of guessing.** It is an outcome, not a reason (`OUTCOMES` vs `REASONS` in `src/lib/reasons.ts`). The gateway rules never return it, and the database refuses it on a `rules:` row.
  - **What would be needed is computed by code, never written by the model:** `evidenceGaps()` in `src/lib/evidence.ts` reads the input's `available: false` sections and is stored in `diagnoses.evidence_gaps`. The merchant sees `describeEvidenceNeeded()`.
  - **It maps to no action.** The database refuses to create an action on an `INSUFFICIENT_EVIDENCE` diagnosis.
  - **The metric** is the view `diagnosis_insufficient_evidence_rate`: the share of model diagnoses that couldn't be determined, split by whether the behaviour trail was available.
- **`diagnoses.confidence` means two different things in one column.** On a reason, it's the model's confidence that the reason is right. On `INSUFFICIENT_EVIDENCE`, it's the model's confidence that the evidence can't separate the reasons. The two numbers are not comparable: never compare, average or threshold them together.
  - **Never show a confidence figure to the merchant on `INSUFFICIENT_EVIDENCE`.** Show the outcome and the gaps only (`merchantView()` in `src/lib/evidence.ts`).
- **Requirements for the Mandate** (built: `src/lib/mandate.ts`, migration 0008; see "Mandate and act stage" below):
  - `INSUFFICIENT_EVIDENCE` maps to no remedy, except the merchant's owner-set **fallback** (migration 0015, decided by Okunola 16 December 2026): only the neutral `email_retry_link`, set on `merchant_profile.fallback_remedy`, with its own live sign-off `fallback_live_approved_at`. `decide()` and both database guards allow nothing else on an `INSUFFICIENT_EVIDENCE` diagnosis, and the confidence floor is never applied to it.
  - Every remedy has an owner-set minimum confidence, as a second line of defence behind `INSUFFICIENT_EVIDENCE`. Below it, no action.
  - Ask-once remedies pass `askOnceAllowed()` (see Behaviour trail, provenance). Standing remedies don't need first-hand evidence.
  - **The confidence floor is NEVER applied to `INSUFFICIENT_EVIDENCE`.** An `INSUFFICIENT_EVIDENCE` at 0.85 would pass a 0.7 floor while meaning the opposite of what it looks like. The floor only ever compares against confidence in a reason.
- **Never add fields that carry the status** to model input: status, `abandoned_by`, `provider_status`, `event_type`, `source`.

### Customer data

- **No customer PII in prompts, logs or error messages.** Use pseudonymous ids only (stall id, Paystack reference). Never print a buyer's email, phone, name, IP or card details.
- `src/lib/redact.ts` is the only thing between buyer data and a model prompt. Its checks fail closed; don't loosen them to make an input pass. Fix the input instead.

## Mandate and act stage

- **The owner writes the Mandate; Kemi never does.** `merchant_profile` and `mandate_rules` (migration 0008) are edited only in SQL by Okunola; a merchant's rules live under `supabase/mandates/`. Since migration 0009 there is one `merchant_profile` row per merchant, keyed by `merchant_id`, and every rule belongs to one merchant. App code only reads them, and `mandateWriteViolations` in `tests/guards.ts` (with negative fixtures) fails on any write.
  - **One exception, approved by Okunola 18 December 2026: self-serve sign-up** (migration 0026, `src/lib/onboarding.ts`). A signed-in user creates a merchant only through the database function `onboard_merchant()` (service role only), which writes the merchant, its profile and three default Standing `email_retry_link` rules in one transaction, **every `live_approved_at` null**, nudges off, `send_via = 'platform'`, and links the user as owner in `merchant_accounts`. App code still never writes the Mandate tables directly, and Kemi never changes rules. Going live stays a separate, deliberate step.
- **Choosing the remedy is a lookup, never a judgement.** `decide()` in `src/lib/mandate.ts`: `INSUFFICIENT_EVIDENCE` and unknown outcomes map to nothing; no rule for the reason maps to nothing; a `never` rule for a reason blocks every remedy for it; below the rule's `min_confidence`, nothing; `ask_once` never acts yet (asking the owner isn't built), and needs `askOnceAllowed()` before it ever could.
- **`runAct()` in `src/lib/act.ts` re-verifies twice:** before diagnosing or deciding, and again immediately before executing. A payment in between resolves the stall and the database cancels the action.
- **Scope by merchant, then by reference prefix.** `runAct()` runs once per `merchant_profile` row. Rules, candidate stalls and the contact cap are filtered by that merchant's id in the query (`merchantScopeViolations` in `tests/guards.ts`, with negative fixtures), and the stall's merchant is checked again in code. A live action needs a signed-off rule in the stall's own merchant's Mandate (`guard_action_mode`, 0009). Within a merchant, the Paystack account is shared by PassMate and ShopCart, so Kemi acts only on stalls whose reference starts with `merchant_profile.reference_prefix`, checked in the query and again in code.
- **Dry-run is the default at two layers.** Live needs BOTH the rule's `live_approved_at` set by Okunola and `OPADA_ACT_LIVE=true`. `OPADA_DRY_RUN` is not read by the act stage: it belongs to the read-only live-key entrypoints, and the deployed poller needs it set. The database refuses a live action without a signed-off Standing rule (`guard_action_mode`). A dry-run action records exactly what would be sent and ends `skipped` with `result.dry_run = true`.
- **Decision (Okunola, 11 December 2026): Kemi runs on her own on the live account.** The deployed poller reads live (`PAYSTACK_LIVE_READ_ONLY=true`, `OPADA_DRY_RUN=true` in Vercel), and the `act` entrypoint accepts a live key with `PAYSTACK_LIVE_READ_ONLY=true` alone. `act` is deliberately NOT in `LIVE_KEY_ENTRYPOINTS`: whether it sends is decided by the Mandate and `OPADA_ACT_LIVE`, never by the key. The endpoint allowlist still limits every call to the two GET endpoints, and the live webhook is still never pointed here. PassMate's Standing rules were signed off for live at the same time (`supabase/mandates/passmate.sql`).
- **Hard limits no rule can lift:** one action per stall per remedy (unique index); the contact cap `CONTACT_CAP` in `src/lib/contact.ts` (a code constant, counted per merchant); opted-out buyers (`contact_suppressions`, by email hash, also checked by the database for live actions; **global across merchants on purpose**, never filter it by merchant); sending hours from the merchant profile; stalls between 1 and 48 hours old; `OPADA_ACT_ENABLED=true` as the kill switch.
- **Buyers see only the merchant** (on `send_via = 'platform'` the From line adds "via Paywaken"; the message itself still speaks only as the merchant, and replies go to the merchant). `merchant_profile.mail_from`, `unsubscribe_base_url` and `retry_note` (migration 0012) brand a merchant's emails. When they are null, PassMate's defaults apply. Wings Chess sets all three (`supabase/mandates/wingschess.sql`): its buyers never see "Opada". The default retry copy names card, transfer and USSD, which fits only a Paystack merchant. The transfer remedy is Paystack-only.
- **ShopCart's Mandate (`supabase/mandates/shopcart.sql`) starts in dry-run**, on the Paystack account it shares with PassMate, scoped to its checkout references (`reference_prefix = 'CH-'`). It polls with its own key stored for merchant `shopcart` (console Connect, restricted `rk_`); the env key stays PassMate's. Before any sign-off, support@shopcart.ng must be able to send (`OPADA_SMTP_SHOPCART_*`, or `send_via = 'platform'`).
- **Wings Chess's Mandate starts in dry-run** (every `live_approved_at` null), with Standing `email_retry_link` rules only and no discount. Kemi acts only on expired Checkout Sessions (`reference_prefix = 'cs_'`). Before signing any rule off:
  - SMTP must be verified to send as `mail_from`;
  - wingschess.com must forward `/api/v1/unsubscribe` to Opada.
- **Each merchant can send through its own mail server** (`OPADA_SMTP_<MERCHANT>_HOST/_PORT/_USER/_PASS`, e.g. `OPADA_SMTP_FINALYEAR_*` for finalyear.ng on Purelymail). Buyer emails use the merchant's login when it is set, else the default `OPADA_SMTP_*` (Zoho); owner alerts always use the default. Half a merchant login is refused, never a silent fallback to a server that can't send as that domain.
- **Platform sending** (migration 0025, Phase 2 piece 4). `merchant_profile.send_via` is `own` (default: the merchant's own From and, if set, its own SMTP login) or `platform`: buyer emails go through Paywaken's login (`OPADA_SMTP_PLATFORM_*`, `OPADA_MAIL_FROM_PLATFORM`) as "<sender_name> via Paywaken" (`OPADA_PLATFORM_NAME`), always from Paywaken's address, Reply-To the merchant (`buyerSender()` in `act.ts`). No platform login: refused, never a fallback to another server. Owner alerts are unchanged.
- **Links on Paywaken's domain** (Phase 2 piece 3) need no code: a merchant whose `unsubscribe_base_url` is null gets unsubscribe and feedback links on `OPADA_PUBLIC_URL`. Once stack-mind is served on paywaken.com, set `OPADA_PUBLIC_URL=https://paywaken.com`, and new merchants need no forwarding rules.
- **Only `src/lib/mailer.ts` loads an email transport** (`mailerImportViolations`, with fixtures). Its errors carry the failure class only.
- **WhatsApp is a second channel, behind `OPADA_WHATSAPP_ENABLED=true`** (`src/lib/whatsapp.ts`, migration 0014). Kemi uses it only when the payment's metadata carries the buyer's opt-in (`opada_whatsapp` in E.164 plus an accepted `opada_whatsapp_consent` version), the merchant has an approved template for that remedy, and the amount is known; otherwise email. Never both for one stall (one action per stall per remedy). Same Mandate, same live sign-off, same cap. Only `whatsapp.ts` reaches graph.facebook.com (`whatsAppGraphViolations`, with fixtures). A STOP reply, through the signed webhook `/api/v1/whatsapp/webhook`, suppresses that number's hash, and an opt-out on the email or the number stops every channel. Numbers never reach logs, errors or action payloads. Template wording: `docs/whatsapp-templates.md`.
- **Recovery is measured, not assumed** (migration 0013). `recovery_outcomes` / `recovery_summary` count a contacted stall as recovered when it resolves within 72 hours of the message; `recovery_baseline` counts in-scope stalls never contacted that paid anyway. To notice later payments, the act stage re-checks open in-scope stalls (every 2 hours, up to 5 days after stalling, at most 15 per run), including in quiet hours: it only reads and resolves, never contacts. The two rates are not a controlled experiment; report the gap as a signal.
- **Owner alerts** (`src/lib/owner-alerts.ts`, migration 0016). When `merchant_profile.owner_alert_email` is set, Kemi emails the owner once per stall the first time she decides on it (what she found, what she did, the buyer's email so they can follow up by hand), and once more if a stall she alerted on is later paid. Claimed in the database before sending (`stalls.owner_alerted_at`, `owner_recovery_alerted_at`) so each goes out once; released if the send fails. An alert failure never stops the run. The buyer's and the owner's addresses never reach logs. A stall Kemi never decided on before it passed 48 hours (the limit ran out in quiet hours, or verify or diagnosis kept failing) gets one `aged_out` alert, up to 24 hours later and in quiet hours too, after a re-verify; it never contacts the buyer.
- **Weekly digest** (`src/lib/digest.ts`, migration 0018). Every Monday from 8am in the product's timezone, each product with an `owner_alert_email` gets one email about the payments that stalled in the 7 days before: unfinished count and ₦, paid after Kemi's message (within 72 hours), paid on their own, messaged, would-have-messaged in dry-run, send failures, not reached, still unpaid, top reasons. Claimed in `digest_sends` before sending and released on failure, so it goes out once. Counts and money only: no buyer in it.
- **"Kemi chases you": issue alerts** (`src/lib/issues.ts`, migration 0019). Patterns across buyers that point at a problem on the owner's side: Kemi's own emails failing (2+ in 24 h), a spike in card declines (3+ in 24 h and 3x the product's 14-day daily average; names the bank when 60%+ come from one), bank transfers not arriving (same test), or a surge of unfinished payments (6+, unless declines or transfers already explain it). Sending hours only; one email per product per signal per day, claimed in `issue_alerts` and released if the send fails. Thresholds are high on purpose: false alarms teach the owner to ignore these. No buyer in them.
- **One-tap "why didn't you finish?"** (migration 0020, `/api/v1/feedback`). Every reminder email carries four links (Too expensive, Payment problem, Just looking, Something else) on the same origin as the unsubscribe link, so a merchant domain must forward `/api/v1/feedback` as well as `/api/v1/unsubscribe`. The token names the stall, never the buyer, signed under its own purpose (an unsubscribe token can't be replayed as one). GET only shows a confirm button, because email scanners open every link; POST records the answer in `buyer_feedback` (one per stall, latest wins). The answer is browser-reported: it appears in the weekly digest and is **never** first-hand evidence or a diagnosis input. Using it as model input later is a separate decision.
- **Sign-up nudge ("activation")** (`src/lib/journey.ts`, `/api/v1/journey`, migration 0021). Kemi's first message that isn't about a payment. A merchant's server reports every hour, signed with its Ed25519 emitter key, the people who signed up and haven't used the product; the report is strict (unknown fields rejected, errors never echo) and, unlike the trail, carries the person's email because Kemi must reach them. Opada never reads the merchant's database: **being on the latest report is the eligibility check**, the way re-verify is for a stall. Someone not reported within `FRESH_MS` (2 h 10 min) is never nudged. At most two emails per person, ever: step 1 from 3 hours after sign-up, step 2 at least the contact-cap window (+1 h) later, with an exam countdown when the merchant gave a date, saying it is the last. Same hard limits as payment recovery: sending hours, global opt-outs, and **one contact cap per buyer per merchant across both** (`recentContacts` counts `journey_sends` with actions). Dry-run unless `merchant_profile.activation_live_approved_at` AND `OPADA_ACT_LIVE`. Claimed in `journey_sends` (unique per person and step) before sending. Null `activation_url`: off for that merchant.
- **"Out of credits" nudge** (`credits_ran_out`, migration 0022, `creditsStep`/`creditsEmail` in `src/lib/journey.ts`). Same report endpoint, same runner (`runJourney()` in `act.ts`, shared with the sign-up nudge, so the limits can't drift apart). The merchant reports people who asked for something that needed credits and had too few (finalyear.ng: a chapter refused with "Not enough words."), one candidate per episode (`subject_ref` = the merchant's failed run id, `occurred_at` = when). One email per episode, from 1 hour after (grace for someone already topping up) to 3 days after; someone who tops up drops off the report and Kemi stops. Its own live sign-off, `merchant_profile.credits_live_approved_at`; null `credits_url` turns it off. Migration 0022 must run before the code merges: the act stage reads its columns on every run.
- **The act route answers its cron caller at once (202) and runs the stage in `after()`**, up to `maxDuration` (60 s), because cron-job.org gives up after 30 seconds. A bad provider key still fails fast with 500. A crash inside the run is logged and emailed to `OPADA_OPERATOR_EMAIL` by `reportActFailure()` in `act.ts`, at most once a day (claimed in `run_failures`, migration 0023, released if the send fails). The email masks addresses and long numbers in the error text. cron-job.org's failure emails no longer mean anything for act; this email does.
- **Buyer addresses are never logged or stored in action payloads.** Actions carry the email hash for the cap; the address is read from the stall at send time.

## Stored merchant keys (`src/lib/credentials.ts`, migration 0024)

- **A merchant's provider key can live in `merchant_credentials`, encrypted**, instead of a Vercel env var: AES-256-GCM under `OPADA_CREDENTIALS_KEY` (Vercel and the operator's `.env.local` only), with the merchant id and provider bound in as associated data, so a row moved to another merchant or provider fails to decrypt.
- **The provider's own key checks still decide.** `paystackEnvFor`, `stripeEnvFor` and `bachsEnvFor` put the stored key into the env that `paystackKeyFor`, `stripeKeyFor` and `bachsKeyFor` read, so live flags, restricted-key rules and entrypoint names apply exactly as to an env key. Nothing stored, or no master key: the env key, as before. A stored key that fails to decrypt throws: the entrypoint refuses to start, never falls back to another key.
- **Wired into the act route and the three cron pollers.** The local scripts and the Paystack webhook still read env keys only.
- **An env key belongs only to the merchant its flag names** (`PAYSTACK_MERCHANT_ID`, `STRIPE_MERCHANT_ID`, `BACHS_MERCHANT_ID`). For any other merchant with nothing stored, the `…EnvFor` helpers blank the key variable, so a merchant can never borrow another's key.
- **Many merchants per provider, still three cron jobs** (Phase 2, piece 2). Each poller polls every connected merchant (`connectedMerchants()`: the env-named one plus every merchant with a stored key for that provider), each with its own key, cursor and lease (`pollerIdFor()` in `src/lib/poller.ts`: the env merchant keeps the provider's original `poller_state` row; any other gets `<pollerId>:<merchant>`, created on its first poll). One merchant's failure never stops another's; the route returns 500 if any failed. The act route gives `runAct()` a per-merchant provider set built from that merchant's own keys, so a stall is re-verified only with its own merchant's key; a key problem leaves that provider out for that merchant only. The env Paystack merchant (PassMate) must still start, or the route answers 500 as before.
- **Who may touch what** (`credentialViolations` in `tests/guards.ts`, with fixtures): only the three provider files call `storedCredential`; only `credentials.ts` decrypts, names the table or the master-key variable; only `scripts/store-key.ts` saves. A key never reaches a log or an error; only its last 4 characters are kept in the clear (`key_hint`).
- **Keys go in by the console's Connect screen** (merchants) **or `npm run store-key`** (the operator's machine, at a hidden prompt), never as an argument and never through a chat.
- **Changing the master key** makes every stored key unreadable (runs refuse to start) until each is stored again.

## Merchant console: sign-in and Connect (Phase 3b, approved 18 December 2026)

- **Sign-in is Paywaken's own email link, not Supabase Auth** (migration 0027, `src/lib/console-auth.ts`). A link carries a random token; only its SHA-256 is stored (`sign_in_tokens`), single use, 15 minutes, at most 3 per address per 15 minutes. Opening the link shows a button; the token is spent on POST (`/api/console/verify`), because email scanners open every link. The sign-in route answers the same whatever the address, so it reveals nothing. The session is an HttpOnly, Secure, SameSite=Lax cookie, `<user id>.<expiry>.<HMAC>` under `OPADA_CONSOLE_SECRET`, 30 days. No passwords. Users are `console_users`; `merchant_accounts` points there.
- **Every console form POSTs same-origin only** (`sameOrigin()` in `src/lib/console-http.ts`), and every route checks the session, then that the user owns the merchant.
- **Connect never takes a key that can move money where the provider lets us tell.** Paystack: restricted keys (`rk_`) only, never `sk_`; `paystackKeyFor` now accepts `rk_test_` / `rk_live_` under exactly the same live rules as `sk_`. Stripe: restricted keys only, as before. Bachs: a scoped key can't be told from a full one, so the merchant must tick that it is Payments → Read only. Each check (`check…ConnectKey` in the provider files) refuses a bad format before any request, then makes one allowlisted GET. The reason shown never echoes the provider's message, and the key never reaches a log, an error or the page; it goes straight to `saveCredential()`. `credentialViolations` now allows `saveCredential` in the Connect route as well as the store-key script.

- **The 30-day dry-run audit** (Phase 3c, migration 0028, `src/lib/audit.ts`, `/api/console/audit`). From the console, an owner runs it per connected provider. It lists the last 30 days with the merchant's own stored key through a new read-only entrypoint, `audit` (added to `LIVE_KEY_ENTRYPOINTS`, `STRIPE_READ_ENTRYPOINTS` and `BACHS_READ_ENTRYPOINTS`, approved 18 December 2026; same live flags as the pollers), re-checks up to `VERIFY_CAP` payments for a later payment, classifies with the deterministic rules only (no model call), and runs `decide()` against the merchant's own rules and fallback. **It never writes `stalls`, never sends, and keeps only a summary** in `merchant_audits` (counts, amounts by currency, reasons, reference prefixes up to the first `_`/`-`): no buyer, email or reference. The console labels it an estimate: no model, no contact cap, no sending hours.

## Paystack safety

- **Never point the LIVE Paystack webhook URL at this app.** The live account's webhook serves ShopCart's production orders; repointing it would redirect them here. Webhook and poller work uses the test account only.
- **Test keys (`sk_test_…`) everywhere,** except the narrow read-only live-key staging path below. Going live for real needs Okunola's explicit sign-off.
- **A Paystack secret key is not read-only.** The same key that verifies a transaction can issue refunds and initiate transfers. "We don't call write endpoints" is not a control, so there is one:
  - **Every Paystack call goes through `paystackRequest()`** in `src/lib/paystack.ts`, which allows only the method and path pairs in `PAYSTACK_ALLOWLIST`. Today that's `GET /transaction` and `GET /transaction/verify/:reference`.
  - **Anything else is refused before a request is sent,** with an error that names the method and endpoint shape, never the key or customer data. Redirects are refused too.
  - **Never call Paystack another way:** no `fetch` to `api.paystack.co`, and no reading `PAYSTACK_SECRET_KEY` outside `paystack.ts`. `tests/paystack-allowlist.test.ts` fails if you do, and fails if the allowlist gains a non-GET entry.
  - **Add an allowlist entry only for a read endpoint Opada actually needs,** with a test, in its own PR.
- **Decision (2 November 2026): staging uses the LIVE Paystack account.** No ShopCart staging environment. Live `gateway_response` text is what the classifier is tuned on, and the poller already reads live transactions without a webhook. The constraints don't change:
  - the live webhook URL is never pointed at Opada (poller only);
  - dry-run is absolute, and no message reaches any real buyer.

- **A live Paystack key exists ONLY for staging on Okunola's own Paystack account, read-only.** It is not a path to going live, and not for any other merchant's account. `paystackKeyFor()` in `src/lib/paystack.ts` accepts `sk_live_…` only when **all** of these hold:
  1. **The entrypoint is one of `LIVE_KEY_ENTRYPOINTS`:** `poller` (the cron route and `npm run poll`), `diagnose-stall`, `compare-models`, `export-test-set`, `audit` (the console's 30-day audit, read-only, from 18 December 2026). These only read from Paystack. **Never the webhook handler, and never anything that could send.** Adding an entrypoint to that list needs Okunola's sign-off.
  2. **`PAYSTACK_LIVE_READ_ONLY=true` is set explicitly.** The key alone is not enough.
  3. **`OPADA_DRY_RUN=true` is set explicitly.** With a live key and dry-run anything but explicitly on, the entrypoint refuses to start.
  - **Every live-key run logs** `[paystack] LIVE secret key in use by <entrypoint>`.
  - **Each entrypoint asks for the key once, at startup, under its own name,** and passes it down; library code never asks. `tests/guards.ts` checks every entrypoint uses its own name, as a string literal, and that nothing else asks. Negative fixtures prove that guard bites.
  - **The endpoint allowlist still applies:** even a live key can only reach the allowlisted GET endpoints.
  - **Why `diagnose-stall` is on the list:** the risk a live key carries is moving money or reaching a customer. `diagnose-stall` does neither: it writes only to Opada's own database, and the endpoint allowlist already limits a live key to two GET endpoints. Removing it would cost stored diagnoses on staging day with no reduction in real risk.
  - **An unset `OPADA_DRY_RUN` counts as off.** Only the exact value `true` counts as on. That's deliberate; keep it.
  - **The live key and both flags go in Vercel only by the decision of 11 December 2026** (see "Mandate and act stage"): the deployed poller and act stage read live. Anywhere else, `.env.local` only.

## Stripe safety (Wings Chess)

- **A restricted key only.** `stripeKeyFor()` in `src/lib/stripe.ts` reads `STRIPE_RESTRICTED_KEY` and refuses any standard secret key (`sk_…`) outright: a secret key can refund, cancel and charge. The restricted key has **Read** on **Checkout Sessions** and **PaymentIntents**, and nothing else.
- **Live (`rk_live_…`) needs `STRIPE_LIVE_READ_ONLY=true`**, and the poller also needs `OPADA_DRY_RUN=true`, as for Paystack. `act` reads without `OPADA_DRY_RUN`, because sending is gated by the Mandate.
- **Every Stripe call goes through `stripeRequest()`** and `STRIPE_ALLOWLIST`, which is GET only:
  - `/v1/checkout/sessions` and `/v1/checkout/sessions/:id`;
  - `/v1/payment_intents` and `/v1/payment_intents/:id`.
- **The API version is pinned per request** (`STRIPE_API_VERSION`). Redirects are refused. On an HTTP error Opada keeps the status and error type, never Stripe's message, because that can echo an email.
- **`tests/guards.ts` fails** on any of these:
  - a second `fetch` in `stripe.ts`;
  - a `stripeRequest()` call that isn't a literal `"GET"`, or that is outside `stripe.ts`;
  - the Stripe API host anywhere else;
  - the Stripe SDK;
  - a `STRIPE_*_KEY` name outside `stripe.ts`;
  - a Stripe allowlist entry that isn't GET, or that wasn't expected;
  - `stripeKeyFor()` outside the named entrypoints (`stripe-poller`, `act`).

  Negative fixtures prove each one bites.
- **Poll only. There is no Stripe webhook**, and none gets added without Okunola's sign-off.
- **What a Stripe stall is:**
  - a Checkout Session that **expired** unpaid;
  - a PaymentIntent in `requires_payment_method` with a `last_payment_error`.
- **The PaymentIntent case has two exclusions:**
  - **one with an `invoice`**, because Stripe's Smart Retries and failed-payment emails already chase subscription charges (the double-contact rule);
  - **one a Checkout Session owns**, because that session is the stall.
- **The poller lags by `SESSION_SETTLE_MS`** (24 h 5 min), because a session can stay open for 24 hours and a session judged too early would be passed by the cursor for good.
- **Re-verify resolves a buyer who came back:**
  - a session that has completed since;
  - any completed session in the same mode by the same customer or email since the stall;
  - for a PaymentIntent, a later succeeded or processing one for the same amount and currency.

  With no customer or email it throws, and Kemi doesn't act.
- **Stripe has its own rules (`src/lib/stripe-rules.ts`) and prompt (`STRIPE_SYSTEM_PROMPT`).** Codes go in the rules only if each names one reason. Paystack's prompt and model input are unchanged: an input without `provider` is a Paystack input.

## Bachs safety (finalyear.ng)

- **A key scoped to Payments → Read only.** `bachsKeyFor()` in `src/lib/bachs.ts` reads `BACHS_FINALYEAR_SECRET_KEY`. Bachs gives a scoped key the same `sk_live_` / `sk_sandbox_` prefix as a full one, so the scope is set in the Bachs Developer Portal and stated by Okunola with `BACHS_LIVE_READ_ONLY=true`; Bachs refuses (403) anything outside it.
- **Live needs `BACHS_LIVE_READ_ONLY=true`**, and the poller also needs `OPADA_DRY_RUN=true`, as for Paystack and Stripe. `act` reads without `OPADA_DRY_RUN`, because sending is gated by the Mandate.
- **Every Bachs call goes through `bachsRequest()`** and `BACHS_ALLOWLIST`: `GET /v1/payments`, nothing else. Only the two Bachs hosts. Redirects are refused. On an HTTP error Opada keeps the status and `error_code`, never Bachs's `detail`, because that can echo request data.
- **`tests/guards.ts` fails** on a second `fetch` in `bachs.ts`, a `bachsRequest()` call that isn't a literal `"GET"` or is outside `bachs.ts`, the Bachs API host anywhere else, a `BACHS_*_KEY` name outside `bachs.ts`, an unexpected allowlist entry, or `bachsKeyFor()` outside the named entrypoints (`bachs-poller`, `act`). Negative fixtures prove each one bites. Guards scan comments too: don't name `bachsRequest()` in a comment line without a literal `"GET"`.
- **Poll only. finalyear.ng's own Bachs webhook endpoint is never touched**, and none points at Opada without Okunola's sign-off.
- **What a Bachs stall is:** a payment that ENDED unpaid (`failed`, `expired`, `cancelled`, or `incomplete` with any substatus). An `open` payment with a failed attempt is not a stall yet: the buyer can still pay in the same checkout. Bachs's docs name statuses two ways (the list reference vs the statuses guide), so both are read; anything unrecognised is neither a stall nor paid. `/v1/payments` has no date filter, so each poll lists every page (it throws past 3,000 payments) and looks back `LATE_FINAL_MS` (24 h) before its window, so a payment that ended late is still picked up.
- **The stall's reference is finalyear.ng's own** (`metadata.reference`, else the payment's `reference`), never a Bachs id (`ref_`, `chk_`, `pay_`). `reference_prefix = 'words_'` scopes Kemi to word top-ups.
- **Re-verify throws rather than guess**: the reference not found, a payment on it still `open`, an unrecognised status, or no buyer email. It resolves a stall when the same reference is paid, underpaid or refunded since (a person is already handling those), or the same buyer paid a new top-up of the same amount and currency since.
- **Where Bachs puts the reason** (seen live 17 December 2026): the payments list leaves `substatus` empty and gives a fixed sentence in `failure_message`. `bachsFailureCode()` turns known sentences into codes (`declined`, `insufficient_funds`) by their opening words and keeps an unknown one verbatim, never guessed. How the buyer paid is `payment_method.type` (`ngn_card`, `ngn_bank_transfer`).
- **Bachs has its own rules (`src/lib/bachs-rules.ts`, codes) and prompt (`BACHS_SYSTEM_PROMPT`).** Only `insufficient_funds` names one reason today. `declined`, `timed_out`, `abandoned` and `expired` go to the model and are never first-hand.
- **Every poll logs `[bachs] shape`:** status/substatus counts and field names only, never values. Read it on the first live runs to confirm the shape these assumptions rest on before any live sign-off.
- **finalyear.ng's Mandate (`supabase/mandates/finalyear.sql`) starts in dry-run**, with Standing `email_retry_link` rules, the fallback set but not signed off, and owner alerts to admin@finalyear.ng. Signed off live on 17 December 2026, sending as `admin@finalyear.ng` through Purelymail (`OPADA_SMTP_FINALYEAR_*`); finalyear.ng forwards `/api/v1/unsubscribe` and `/api/v1/feedback` to Opada.

## Behaviour trail (issue #12)

- **The emitting apps send events (and, separately, sign-up nudge reports: see "Sign-up nudge"); Opada only receives.** Opada never reads ShopCart's or PassMate's databases and pulls in none of their code. The contract is issue #12, and the emitter-side guide is `docs/behaviour-trail-integration.md`.
- **Opada must never hold a credential that can forge events.** Emitters sign with their own Ed25519 private key; `emitter_keys` stores only public keys (two per emitter, for rotation). Don't switch this to HMAC or any shared secret.
  - The signature covers `"<timestamp>.<raw body>"`, the raw bytes, and is verified before parsing.
  - **The ±300-second timestamp window is enforced.**
  - `event_id` is deduplicated per merchant.
  - Keys are generated with `npm run emitter-key` on the emitter's side. The private key is never sent to Opada.
- **Event provenance (`source`, decided 3 November 2026, #12 decision 3) is set by Opada, never trusted from the body.**
  - Three values: `server_observed` (a signed request whose server declared `observed: "server"` for an event it handled itself), `server_relayed` (signed, but the event happened in the browser), and `client` (publishable key, not built yet).
  - **`observed` can only lower trust.** A server can never claim `info_viewed`, `checkout_left`, `payment_closed`, or a non-form `question_asked`; such events are rejected, not downgraded (`serverCanObserve()` in `src/lib/behaviour/contract.ts`).
  - In model input the per-event key is **`provenance`**, never `source`: `source` stays banned there because the stall's webhook/poll `source` carries status.
  - **Relayed and client are the same class but not equally forgeable.** Both are browser-originated. Relayed needs an emitter's signing key plus a browser lie; client needs only the browser. Keep both labels, state the difference in words (`SOURCE_NOTES` in `src/lib/behaviour/trail.ts`), and **never give provenance a numeric weight**.
  - Paystack's checkout log is labelled `provenance: "provider_relayed"`: Paystack relays what its checkout saw in the browser.
- **The Mandate gate goes by band, and the Ask-once band needs first-hand evidence FOR THE REASON** (`src/lib/first-hand.ts`):
  - **Standing** actions may run on browser-originated evidence.
  - **Ask-once** actions require at least one first-hand fact listed for the reason being acted on in `FIRST_HAND_FOR_REASON`. First-hand means a Paystack field Opada fetched itself, or a `server_observed` event. Browser-originated evidence (`server_relayed`, `client`, the provider-relayed checkout log) never qualifies alone.
  - A first-hand fact that doesn't bear on the reason doesn't count: a `server_observed` `payment_started` proves the buyer started paying, not that they distrusted the merchant, so `NO_TRUST` and `FORGOT` list nothing.
  - **Stripe's failure code (`stripe:decline_code`) follows the same rule:** first-hand only when `src/lib/stripe-rules.ts` matched that same reason. `generic_decline` and friends go to the model and never count.
  - **Paystack's `gateway_response` counts as first-hand for a gateway reason ONLY when the deterministic gateway rules matched that same reason** (decided 3 November 2026). The looser version, which counted any non-empty `gateway_response`, turns the gate into a tautology. If the model says `CARD_FAILING` and the text reads "The transaction was not completed", that text says nothing about a card, so the gate would just rubber-stamp the model's guess. First-hand evidence means something only if it corroborates the reason independently. On the model path, the rules have by definition matched nothing, so `gateway_response` is never first-hand there.
    - Cost when decided: zero. On both real declines the rules matched `CARD_FAILING`, so the gate still opens. On the ambiguous cases the rules return nothing and the diagnosis was `INSUFFICIENT_EVIDENCE` anyway, so nothing would have acted.
    - **This makes the gateway rules classifier (`src/lib/gateway-rules.ts`) a safety component, not just a cheap first pass.** Never remove it as redundant with the model, even if the model gets the same answers. Without it, no gateway reason can pass Ask-once.
  - The table is read by code and checked by a guard test with negative fixtures (`firstHandTableViolations`). Every diagnosis stores `trail_sources` (per-source counts) and `first_hand_evidence`, both computed by code, never by the model.
  - **Provenance restricts action, never the diagnosis** (decided 4 November 2026). Kemi decides why; she never decides what she may do, and what she may do must not change what she concludes. The model may reach `NO_TRUST`, `UNANSWERED_QUESTION` or `FORGOT` on browser-originated evidence, with confidence lowered to match how weak it is. `INSUFFICIENT_EVIDENCE` is for genuine ambiguity, never a provenance rule. `src/lib/first-hand.ts` is the only place provenance restricts anything.
    - Why: those three reasons are browser-observable by nature. PR 21 told the model "browser assertions can support a reason but never establish one", which meant a perfect trail with a perfect join still always returned `INSUFFICIENT_EVIDENCE`. That's a Mandate rule leaking into the diagnosis layer. It would also have frozen #10's metric (`diagnosis_insufficient_evidence_rate` by trail availability), which is meant to drop when the trail ships: it could never drop, and would have read as "the trail never helped".
    - A guard (`provenanceVetoViolations`, with negative fixtures including the PR 21 wording) fails if the system prompt or the source notes turn provenance into a veto again.
  - **`NO_TRUST` having no first-hand evidence type is correct and intended, not a gap.** Its remedy, sending the merchant's verified trading record, is a Standing action, and Standing actions may run on relayed evidence. So `NO_TRUST` stays actionable through Standing and can never earn an Ask-once action. That was the deliberate outcome of the decision 4 reversal. Don't "fix" it by adding a first-hand type for it.
  - The reversal: before 3 November the plan was "client-sourced events never trigger an action alone". The rule is now by band, as above.
- **No free text anywhere in an event.** Unknown fields, properties and enum values are rejected, and errors never echo values.
- **The trail is forward-only.** A transaction joins only if `opada_buyer_ref` was in its Paystack metadata at creation. The join is on `session_ref`, else on `buyer_ref` from the buyer's last `checkout_started`.
- **Principle: if we cannot prove we are deleting, we stop collecting.** This holds for any data Opada keeps on a retention limit, not just behaviour events. Collection depends on deletion being demonstrably on schedule, not the other way round. A new store with a retention promise gets the same treatment: a recorded purge, an overdue check, and collection refused while it's overdue.
- **Retention is 30 days, and it's a privacy commitment.** `purge_behaviour_events()` runs **daily from pg_cron inside the database**, never from app code and never on the cron poller (GitHub Actions runs that far less often than scheduled, and disables it after 60 days of repo inactivity). `tests/guards.ts` fails if any app code calls the purge.
  - **Every run is recorded in `retention_runs`.** A purge that hasn't run in over 48 hours (or whose status can't be read) is a failure. The ingest endpoint refuses new events (`503 retention_overdue`), applying the principle above. Emitters must drop events on that status and never retry or queue them (`docs/behaviour-trail-integration.md`), or a stalled cron job becomes a retry storm. The cron poll route returns `500`, which fails the GitHub workflow.
- **Merchant scope (migration 0009, which lifted the old one-merchant gate of 0006).** Every per-merchant row carries a `merchant_id` that references `public.merchants`: stalls, `merchant_profile`, `mandate_rules`, actions (set by the database from the stall, never by the app) and emitter keys. `contact_suppressions` is the one exception, global on purpose.
  - **The trail join filters by the stall's merchant**, in the query: `loadBehaviourEvents(row.merchant_id, …)` with `.eq("merchant_id", merchantId)`. A stall without a merchant id never joins. `merchantScopeViolations` in `tests/guards.ts` (with fixtures) fails if the filter is dropped, filters on anything but the stall's merchant, or if the act stage's rules, candidates or contact-cap queries lose theirs.
  - **Which merchant a stall belongs to** comes from the entrypoint that stores it: `PAYSTACK_MERCHANT_ID` for the Paystack poller and webhook, read once at startup (`src/lib/merchant.ts`) and passed down. A typo fails at the first insert, because the id must exist in `public.merchants`.
  - **Registering a merchant** is SQL Okunola runs (insert into `public.merchants` first, then its emitter key, profile and rules), or self-serve sign-up through `onboard_merchant()` (always dry-run, see "Mandate and act stage").
- **What a forged event buys an attacker:** a polluted trail, so a wrong diagnosis and possibly a wrong message to a real buyer. Not money.

## Payment providers

The `PaymentProvider` seam exists (see "Payment providers" under the pipeline rules). Paystack (PassMate), Stripe (Wings Chess) and Bachs (finalyear.ng, from 17 December 2026) implement it. Opada will also integrate with:

- **PassMate and ShopCart**, both on the **same** Paystack account. One Paystack connection covers both.
- **finalyear.ng**, which runs on **Bachs**, not Paystack.

Don't pull in ShopCart, PassMate, Wings Chess or finalyear.ng code, schema or types.

- **Bachs** implements the seam only if and when finalyear.ng is in scope.
- **Don't genericise anything beyond that interface.** `src/lib/gateway-rules.ts` stays Paystack-specific and keeps its name. Bachs, if it happens, gets its own rules file with its own strings.
- **The abandoned-vs-failed finding is Paystack behaviour.** Don't assume another provider mislabels declines the same way, or that its failure text means what Paystack's does.

## Contributing

**Never push to `main`.** Branch protection rejects direct pushes, and that's intended. Every change goes through a pull request that Okunola reviews and merges.

1. Branch off the latest `main` with a descriptive name: `feat/…`, `fix/…`, `docs/…` or `chore/…` (e.g. `feat/diagnose-stub`, `fix/poller-window`).
2. Commit and push that branch.
3. Open a pull request against `main` (`gh pr create --base main`). In the body, cover:
   - what changed;
   - why;
   - anything the reviewer must check or do by hand: SQL to run, env vars to set, dashboard settings.
4. Don't merge your own PR. Okunola reviews and merges.

If something seems to need a direct change to `main`, stop and ask Okunola first, with the reason.

Ground rules that apply to every PR:

- **No secrets in the repo.** Keys live only in Vercel, GitHub Actions secrets and your local `.env.local`, which is gitignored. `.env.example` has names only.
- **Paystack test keys only** (`sk_test_…`), apart from the read-only live-key staging path under "Paystack safety". Going live needs Okunola's explicit sign-off.
- **Guard tests require negative fixtures. A guard with no test proving it bites is not a guard.** A test that scans the code to forbid something (for example the Paystack bypass guard or the `section()` guard) must live in `tests/guards.ts` as a function, and must have fixtures in `tests/guard-fixtures.test.ts` that violate it and make it fail. Guards scan raw source text and don't strip comments: an earlier comment-stripper hid a URL-string bypass, which is exactly the failure these fixtures catch.
- **SQL is never run by code or tooling.** You have no database access. Add a numbered file under `supabase/migrations/` and say in the PR that it needs running. Okunola runs all SQL himself in the Supabase SQL editor.
