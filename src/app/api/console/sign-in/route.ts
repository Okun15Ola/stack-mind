import { NextResponse } from "next/server";
import { sendSignInLink } from "@/lib/act";
import { createSignInToken, normaliseEmail } from "@/lib/console-auth";
import { back, sameOrigin } from "@/lib/console-http";

// Emails a one-time sign-in link. Answers the same whether or not the address
// is known or was rate-limited, so it reveals nothing about any address.
export async function POST(req: Request) {
  if (!sameOrigin(req)) return new NextResponse(null, { status: 403 });
  const form = await req.formData();
  const email = normaliseEmail(String(form.get("email") ?? ""));
  if (!email) return back(req, "/console/sign-in?error=email");
  try {
    const token = await createSignInToken(email, new Date());
    if (token) {
      const base = (process.env.OPADA_PUBLIC_URL || new URL(req.url).origin).replace(/\/+$/, "");
      await sendSignInLink(email, `${base}/console/verify?token=${encodeURIComponent(token)}`);
    }
  } catch (err) {
    console.error("[console] sign-in link not sent:", err instanceof Error ? err.message : "unknown error");
  }
  return back(req, "/console/sign-in?sent=1");
}
