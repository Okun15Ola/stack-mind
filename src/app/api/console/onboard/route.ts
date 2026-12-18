import { NextResponse } from "next/server";
import { supabaseSignInStore } from "@/lib/console-auth";
import { back, sameOrigin, sessionUser } from "@/lib/console-http";
import { merchantsForUser, onboardMerchant, OnboardingError } from "@/lib/onboarding";

// Creates the signed-in user's merchant: always dry-run (onboard_merchant()).
// One merchant per account for now.
export async function POST(req: Request) {
  if (!sameOrigin(req)) return new NextResponse(null, { status: 403 });
  const userId = sessionUser(req);
  if (!userId) return back(req, "/console/sign-in");
  if ((await merchantsForUser(userId)).length > 0) return back(req, "/console");
  const form = await req.formData();
  const email = await supabaseSignInStore().userEmail(userId);
  if (!email) return back(req, "/console/sign-in");
  try {
    await onboardMerchant(userId, {
      displayName: String(form.get("displayName") ?? ""),
      ownerEmail: email,
      referencePrefix: String(form.get("referencePrefix") ?? ""),
      retryUrl: String(form.get("retryUrl") ?? ""),
      timezone: String(form.get("timezone") ?? "") || undefined,
    });
  } catch (err) {
    if (err instanceof OnboardingError) return back(req, `/console?error=${encodeURIComponent(err.message)}`);
    console.error("[console] onboarding failed:", err instanceof Error ? err.message : "unknown error");
    return back(req, `/console?error=${encodeURIComponent("Something went wrong. Try again.")}`);
  }
  return back(req, "/console");
}
