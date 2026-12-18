import { NextResponse } from "next/server";
import { redeemSignInToken, SESSION_COOKIE, SESSION_TTL_MS, sessionCookieValue } from "@/lib/console-auth";
import { back, sameOrigin } from "@/lib/console-http";

// Spends the link's token (POST only: email scanners open every link) and
// starts a 30-day session.
export async function POST(req: Request) {
  if (!sameOrigin(req)) return new NextResponse(null, { status: 403 });
  const form = await req.formData();
  const now = new Date();
  let userId: string | null = null;
  try {
    userId = await redeemSignInToken(String(form.get("token") ?? ""), now);
  } catch (err) {
    console.error("[console] sign-in failed:", err instanceof Error ? err.message : "unknown error");
  }
  if (!userId) return back(req, "/console/sign-in?error=link");
  const res = back(req, "/console");
  res.cookies.set(SESSION_COOKIE, sessionCookieValue(userId, now), {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: "/",
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  });
  return res;
}
