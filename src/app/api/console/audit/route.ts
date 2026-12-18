import { after, NextResponse } from "next/server";
import { runAudit, supabaseAuditStore } from "@/lib/audit";
import { bachsEnvFor, bachsKeyFor, bachsProvider } from "@/lib/bachs";
import { back, sameOrigin, sessionUser } from "@/lib/console-http";
import { merchantsForUser } from "@/lib/onboarding";
import type { PaymentProvider, ProviderId } from "@/lib/payment-provider";
import { paystackEnvFor, paystackKeyFor, paystackProvider } from "@/lib/paystack";
import { stripeEnvFor, stripeKeyFor, stripeProvider } from "@/lib/stripe";

export const maxDuration = 60;

// Starts the 30-day dry-run audit for one of the merchant's connected
// providers (Phase 3c). Reads only, with the merchant's own stored key and
// the provider's usual key checks (entrypoint "audit"); contacts nobody;
// keeps only a summary (src/lib/audit.ts). Answers at once and runs after the
// response; the console shows the result when it's done.
async function providerFor(provider: ProviderId, merchantId: string): Promise<PaymentProvider> {
  if (provider === "paystack") return paystackProvider(paystackKeyFor("audit", await paystackEnvFor(merchantId)));
  if (provider === "stripe") return stripeProvider(stripeKeyFor("audit", await stripeEnvFor(merchantId)));
  return bachsProvider(bachsKeyFor("audit", await bachsEnvFor(merchantId)));
}

export async function POST(req: Request) {
  if (!sameOrigin(req)) return new NextResponse(null, { status: 403 });
  const userId = sessionUser(req);
  if (!userId) return back(req, "/console/sign-in");
  const form = await req.formData();
  const merchantId = String(form.get("merchantId") ?? "");
  const provider = String(form.get("provider") ?? "") as ProviderId;
  const fail = (why: string) => back(req, `/console?error=${encodeURIComponent(why)}`);

  if (!(await merchantsForUser(userId)).includes(merchantId)) return fail("You don't have access to that business.");
  if (!["paystack", "stripe", "bachs"].includes(provider)) return fail("Choose a connected provider.");

  let source: PaymentProvider;
  try {
    source = await providerFor(provider, merchantId);
  } catch (err) {
    console.error("[audit] key refused:", err instanceof Error ? err.message : "unknown error");
    return fail("Connect a key for that provider first.");
  }
  const store = supabaseAuditStore();
  const auditId = await store.start(merchantId, provider);
  after(() => runAudit(merchantId, source, { store, auditId }));
  return back(req, "/console?audit=started");
}
