import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { phoneHash, stopRequests, verifyMetaSignature } from "@/lib/whatsapp";

// Meta's WhatsApp webhook. Opada uses it for ONE thing: a buyer replying
// STOP is never messaged again, on any channel (contact_suppressions, by
// number hash). Message content is not stored or logged.

// Meta's one-time subscription check.
export async function GET(req: Request) {
  const url = new URL(req.url);
  const token = process.env.OPADA_WA_VERIFY_TOKEN;
  if (token && url.searchParams.get("hub.mode") === "subscribe" && url.searchParams.get("hub.verify_token") === token) {
    return new NextResponse(url.searchParams.get("hub.challenge") ?? "", { status: 200, headers: { "content-type": "text/plain" } });
  }
  return new NextResponse(null, { status: 403 });
}

export async function POST(req: Request) {
  const raw = Buffer.from(await req.arrayBuffer());
  if (!verifyMetaSignature(raw, req.headers.get("x-hub-signature-256"), process.env.OPADA_WA_APP_SECRET)) {
    return new NextResponse(null, { status: 401 });
  }
  let payload: unknown;
  try {
    payload = JSON.parse(raw.toString("utf8"));
  } catch {
    return new NextResponse(null, { status: 400 });
  }

  const stops = stopRequests(payload);
  if (stops.length > 0) {
    const { error } = await supabaseAdmin()
      .from("contact_suppressions")
      .upsert(stops.map((n) => ({ email_hash: phoneHash(n), source: "unsubscribe" })), { onConflict: "email_hash", ignoreDuplicates: true });
    if (error) {
      // Meta retries non-200s, so a failed write gets another chance.
      console.error("[whatsapp] opt-out not recorded:", error.code ?? "unknown");
      return new NextResponse(null, { status: 500 });
    }
    console.log(`[whatsapp] opt-outs recorded: ${stops.length}`);
  }
  return new NextResponse(null, { status: 200 });
}
