import { NextResponse } from "next/server";
import { supabaseEmitterKeyStore } from "@/lib/behaviour/ingest";
import { MAX_JOURNEY_BODY_BYTES, handleJourneyReport, type JourneyStore } from "@/lib/journey";
import { supabaseAdmin } from "@/lib/supabase-admin";

// Sign-up nudge reports (src/lib/journey.ts): a merchant's server lists, every
// hour, who signed up and hasn't used the product yet. Signed with the same
// Ed25519 emitter key as the behaviour trail. Errors never echo the request.

const store: JourneyStore = {
  async record(merchantId, kind, candidates, now) {
    if (candidates.length === 0) return 0;
    const rows = candidates.map((c) => ({
      merchant_id: merchantId,
      kind,
      subject_ref: c.subject_ref,
      email: c.email,
      signed_up_at: c.signed_up_at,
      occurred_at: c.occurred_at,
      exam_date: c.exam_date,
      offer: c.offer ?? null,
      last_reported_at: now.toISOString(),
    }));
    const { error } = await supabaseAdmin().from("journey_candidates").upsert(rows, { onConflict: "merchant_id,kind,subject_ref" });
    if (error) throw new Error(`journey record: ${error.code ?? "unknown"}`);
    return rows.length;
  },
};

export async function POST(req: Request) {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > MAX_JOURNEY_BODY_BYTES) return NextResponse.json({ error: "body_too_large" }, { status: 413 });
  try {
    const raw = new Uint8Array(await req.arrayBuffer());
    const res = await handleJourneyReport(req.headers, raw, new Date(), { keys: supabaseEmitterKeyStore(), store });
    if (res.status === 200) console.log("[journey]", JSON.stringify(res.body));
    return NextResponse.json(res.body, { status: res.status });
  } catch (err) {
    console.error("[journey] failed", err instanceof Error ? err.message : "unknown error");
    return NextResponse.json({ error: "internal_error" }, { status: 500 });
  }
}
