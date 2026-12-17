import { NextResponse } from "next/server";
import { WHY_LABELS, isWhyAnswer, verifyWhyToken } from "@/lib/contact";
import { supabaseAdmin } from "@/lib/supabase-admin";

// One-tap "why didn't you finish?" from Kemi's emails (migration 0020).
//
// GET only shows a confirm button: email security scanners open every link
// in a message, and a GET that recorded the answer would record theirs. POST
// records it. The token names the stall, never the buyer. The answer is the
// buyer's own word, browser-reported: it is shown to the owner (digest), and
// never counts as first-hand evidence for a diagnosis.

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function page(body: string, status = 200): Response {
  const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="robots" content="noindex"><title>Thanks</title><div style="font:16px/1.5 Arial,sans-serif;max-width:480px;margin:60px auto;padding:0 20px;color:#0F2A28">${body}</div>`;
  return new NextResponse(html, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}

function read(url: URL, form?: FormData) {
  const t = (form?.get("t") as string | null) ?? url.searchParams.get("t");
  const r = (form?.get("r") as string | null) ?? url.searchParams.get("r");
  return { stallId: verifyWhyToken(t), token: t, answer: isWhyAnswer(r) ? r : null };
}

export async function GET(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const { stallId, token, answer } = read(url);
  if (!stallId || !answer || !token) return page("<p>This link isn't valid.</p>", 400);
  return page(
    `<p>You picked: <strong>${esc(WHY_LABELS[answer])}</strong></p>` +
      `<form method="post"><input type="hidden" name="t" value="${esc(token)}"><input type="hidden" name="r" value="${esc(answer)}">` +
      `<button type="submit" style="background:#0F766E;color:#fff;border:0;padding:12px 20px;border-radius:8px;font:600 15px Arial,sans-serif;cursor:pointer">Send</button></form>` +
      `<p style="font-size:13px;color:#4B6260">One tap, nothing else. It helps us fix what's in the way.</p>`,
  );
}

export async function POST(req: Request): Promise<Response> {
  const form = await req.formData().catch(() => undefined);
  const { stallId, answer } = read(new URL(req.url), form);
  if (!stallId || !answer) return page("<p>This link isn't valid.</p>", 400);

  const db = supabaseAdmin();
  const { data: stall, error: e1 } = await db.from("stalls").select("merchant_id").eq("id", stallId).maybeSingle<{ merchant_id: string }>();
  if (e1 || !stall) {
    console.error("[feedback] stall lookup failed:", e1?.code ?? "not found");
    return page("<p>Thanks. Something went wrong saving that, but you can simply reply to the email.</p>", 500);
  }
  const { error } = await db
    .from("buyer_feedback")
    .upsert({ stall_id: stallId, merchant_id: stall.merchant_id, answer, answered_at: new Date().toISOString() }, { onConflict: "stall_id" });
  if (error) {
    console.error("[feedback] failed to record:", error.code ?? "unknown");
    return page("<p>Thanks. Something went wrong saving that, but you can simply reply to the email.</p>", 500);
  }
  const { data: p } = await db.from("merchant_profile").select("display_name").eq("merchant_id", stall.merchant_id).maybeSingle<{ display_name: string }>();
  return page(`<p><strong>Thank you.</strong></p><p>That helps ${esc(p?.display_name ?? "us")} fix what's in the way. If you change your mind, the link in the email still works.</p>`);
}
