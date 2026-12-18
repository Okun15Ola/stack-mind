import { NextResponse } from "next/server";
import { checkBachsConnectKey } from "@/lib/bachs";
import { saveCredential, type ConnectCheck, type CredentialProvider } from "@/lib/credentials";
import { back, sameOrigin, sessionUser } from "@/lib/console-http";
import { merchantsForUser } from "@/lib/onboarding";
import { checkPaystackConnectKey } from "@/lib/paystack";
import { checkStripeConnectKey } from "@/lib/stripe";

// Connect (Phase 3b, approved 18 December 2026). The merchant pastes a key;
// it is checked (restricted keys only for Paystack and Stripe; Bachs needs the
// merchant's confirmation that it is Payments → Read only), then stored
// encrypted for this merchant. The key never reaches a log, an error message
// or the page. Only the owner of the merchant can connect it.
const CHECKS: Record<CredentialProvider, (key: string) => Promise<ConnectCheck>> = {
  paystack: checkPaystackConnectKey,
  stripe: checkStripeConnectKey,
  bachs: checkBachsConnectKey,
};

export async function POST(req: Request) {
  if (!sameOrigin(req)) return new NextResponse(null, { status: 403 });
  const userId = sessionUser(req);
  if (!userId) return back(req, "/console/sign-in");
  const form = await req.formData();
  const merchantId = String(form.get("merchantId") ?? "");
  const provider = String(form.get("provider") ?? "") as CredentialProvider;
  const key = String(form.get("key") ?? "").trim();
  const fail = (why: string) => back(req, `/console?error=${encodeURIComponent(why)}`);

  if (!(await merchantsForUser(userId)).includes(merchantId)) return fail("You don't have access to that business.");
  if (!(provider in CHECKS)) return fail("Choose a payment provider.");
  if (provider === "bachs" && form.get("readOnlyConfirmed") !== "on") {
    return fail("Confirm the Bachs key is set to Payments → Read only.");
  }
  const check = await CHECKS[provider](key);
  if (!check.ok) return fail(check.why);
  try {
    await saveCredential(provider, merchantId, key);
  } catch (err) {
    console.error("[console] key not saved:", err instanceof Error ? err.message : "unknown error");
    return fail("Couldn't save the key. Try again.");
  }
  return back(req, `/console?connected=${provider}`);
}
