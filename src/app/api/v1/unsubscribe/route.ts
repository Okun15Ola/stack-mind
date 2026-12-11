import { NextResponse } from "next/server";
import { verifyUnsubscribeToken } from "@/lib/contact";
import { supabaseAdmin } from "@/lib/supabase-admin";

// One-click opt-out from Kemi's emails. The token holds the buyer's email
// hash and an HMAC, so the link names nobody and can't be forged for another
// buyer. GET for the link, POST for mail clients' one-click unsubscribe.

async function handle(req: Request): Promise<Response> {
  const hash = verifyUnsubscribeToken(new URL(req.url).searchParams.get("t"));
  if (!hash) return page("This link isn't valid.", 400);

  const { error } = await supabaseAdmin()
    .from("contact_suppressions")
    .upsert({ email_hash: hash, source: "unsubscribe" }, { onConflict: "email_hash", ignoreDuplicates: true });
  if (error) {
    console.error("[unsubscribe] failed to record:", error.code ?? "unknown");
    return page("Something went wrong. Please reply to the email and we'll take you off the list.", 500);
  }
  return page("Done. You won't get these emails again.", 200);
}

function page(message: string, status: number): Response {
  const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Unsubscribe</title><p style="font:16px Arial,sans-serif;max-width:480px;margin:60px auto;padding:0 20px">${message}</p>`;
  return new NextResponse(html, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}

export const GET = handle;
export const POST = handle;
