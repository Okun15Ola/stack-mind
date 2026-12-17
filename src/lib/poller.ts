import { randomUUID } from "node:crypto";
import type { PaymentProvider, StallRow } from "@/lib/payment-provider";
import { SETTLED_STATUSES, stallFromTransaction, verifyTransaction } from "@/lib/paystack";
import { supabaseAdmin } from "@/lib/supabase-admin";

// A stall row as stored: the provider's mapping plus whose stall it is.
export type StallInsert = StallRow & { merchant_id: string };

// Stalls are unique per merchant, provider and reference (0010).
export const STALL_CONFLICT_KEY = "merchant_id,provider,provider_reference";
const OVERLAP_MS = 5 * 60_000;
const INITIAL_LOOKBACK_MS = 24 * 60 * 60_000;
// Longer than the function can run, shorter than the 5-minute schedule.
const LEASE_MS = 2 * 60_000;
const UPSERT_CHUNK = 500;

export type PollResult =
  | { skipped: "locked" }
  | { from: string; to: string; fetched: number; stalls: number; inserted: number };

function abandonAfterMs(): number {
  const raw = process.env.ABANDON_AFTER_MINUTES;
  if (raw === undefined || raw === "") return 15 * 60_000;
  const minutes = Number(raw);
  if (!Number.isInteger(minutes) || minutes <= 0) {
    throw new Error(`ABANDON_AFTER_MINUTES must be a positive integer, got "${raw}"`);
  }
  return minutes * 60_000;
}

// One poll: list payments initiated in [cursor - overlap, now - abandonAfter],
// upsert the stalls, then advance the cursor to the window's upper bound. Each
// payment is therefore judged once it is old enough, and the overlap plus
// idempotent upserts cover clock skew and late indexing on the provider's side.
// The provider (built from a key the entrypoint obtained) and merchantId come
// from the poller entrypoint, see paystackKeyFor in paystack.ts and
// paystackMerchantId in merchant.ts. Each provider has its own cursor and lock.
// The cursor and lease row for one merchant on one provider. The merchant an
// env key belongs to keeps the provider's original row (its cursor carries
// on); every other merchant gets its own, created on first poll.
export function pollerIdFor(provider: Pick<PaymentProvider, "pollerId">, merchantId: string, envMerchant: string | null): string {
  return merchantId === envMerchant ? provider.pollerId : `${provider.pollerId}:${merchantId}`;
}

export async function pollStalls(provider: PaymentProvider, merchantId: string, now = new Date(), pollerId = provider.pollerId): Promise<PollResult> {
  const POLLER_ID = pollerId;
  const abandonAfter = abandonAfterMs();
  const db = supabaseAdmin();
  const runId = randomUUID();

  if (POLLER_ID !== provider.pollerId) {
    const { error: rowError } = await db.from("poller_state").upsert({ id: POLLER_ID }, { onConflict: "id", ignoreDuplicates: true });
    if (rowError) throw new Error(`poller state row: ${rowError.message}`);
  }

  // Lease lock: only one run at a time, and a crashed run frees it on expiry.
  const { data: lock, error: lockError } = await db
    .from("poller_state")
    .update({
      locked_until: new Date(now.getTime() + LEASE_MS).toISOString(),
      lock_holder: runId,
      last_run_at: now.toISOString(),
    })
    .eq("id", POLLER_ID)
    .or(`locked_until.is.null,locked_until.lt.${now.toISOString()}`)
    .select("cursor")
    .maybeSingle();
  if (lockError) throw new Error(`poller lock: ${lockError.message}`);
  if (!lock) return { skipped: "locked" };

  const release = (fields: Record<string, unknown>) =>
    db
      .from("poller_state")
      .update({ ...fields, locked_until: null, lock_holder: null })
      .eq("id", POLLER_ID)
      .eq("lock_holder", runId);

  try {
    const to = new Date(now.getTime() - Math.max(abandonAfter, provider.settleDelayMs ?? 0));
    const from = lock.cursor
      ? new Date(new Date(lock.cursor).getTime() - OVERLAP_MS)
      : new Date(to.getTime() - INITIAL_LOOKBACK_MS);

    const { fetched, stalls: found } = from < to ? await provider.listStalls({ from, to }) : { fetched: 0, stalls: [] };

    const byReference = new Map<string, StallInsert>();
    for (const row of found) {
      if (row.provider !== provider.id) throw new Error(`poller: ${provider.id} returned a ${row.provider} stall`);
      byReference.set(row.provider_reference, { ...row, merchant_id: merchantId });
    }
    const rows = [...byReference.values()];

    const inserted = await insertStalls(rows);

    const { error: saveError } = await release({
      cursor: to.toISOString(),
      last_success_at: now.toISOString(),
      last_error: null,
    });
    if (saveError) throw new Error(`poller cursor save: ${saveError.message}`);

    return {
      from: from.toISOString(),
      to: to.toISOString(),
      fetched,
      stalls: rows.length,
      inserted,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await release({ last_error: message.slice(0, 1000) });
    throw err;
  }
}

// ignoreDuplicates: a stall already captured (by webhook or an earlier poll)
// is left as is. The select returns only the newly inserted rows. Writes only
// to our own stalls table.
async function insertStalls(rows: StallInsert[]): Promise<number> {
  const db = supabaseAdmin();
  let inserted = 0;
  for (let i = 0; i < rows.length; i += UPSERT_CHUNK) {
    const { data, error } = await db
      .from("stalls")
      .upsert(rows.slice(i, i + UPSERT_CHUNK), { onConflict: STALL_CONFLICT_KEY, ignoreDuplicates: true })
      .select("provider_reference");
    if (error) throw new Error(`stalls upsert: ${error.message}`);
    inserted += data?.length ?? 0;
  }
  return inserted;
}

export type IngestOneResult = {
  reference: string;
  paystackStatus: string | null;
  outcome: "inserted" | "already_present" | "not_a_stall";
  // Set when outcome is not_a_stall.
  why?: "settled" | "too_young" | "no_creation_time" | "reference_mismatch";
};

// Paystack only. Ingests one transaction by reference, on demand: the same judgement as the
// sweep (stallFromTransaction, same abandon threshold), applied to a single
// GET /transaction/verify/:reference. It doesn't touch the sweep's cursor or
// lock. Repeat runs are no-ops: the stall is stored once.
export async function ingestOne(
  secretKey: string,
  merchantId: string,
  reference: string,
  now = new Date(),
  insert: (rows: StallInsert[]) => Promise<number> = insertStalls,
): Promise<IngestOneResult> {
  const cutoff = new Date(now.getTime() - abandonAfterMs());
  const tx = await verifyTransaction(secretKey, reference);
  const status = tx.status ?? null;
  if (tx.reference && tx.reference !== reference) {
    return { reference, paystackStatus: status, outcome: "not_a_stall", why: "reference_mismatch" };
  }
  const row = stallFromTransaction({ ...tx, reference }, cutoff);
  if (!row) {
    const why = status && SETTLED_STATUSES.has(status)
      ? "settled"
      : !(tx.created_at ?? tx.createdAt ?? tx.transaction_date)
        ? "no_creation_time"
        : "too_young";
    return { reference, paystackStatus: status, outcome: "not_a_stall", why };
  }
  const inserted = await insert([{ ...row, merchant_id: merchantId }]);
  return { reference, paystackStatus: status, outcome: inserted === 1 ? "inserted" : "already_present" };
}
