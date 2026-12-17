import { NextResponse } from "next/server";
import { isAuthorizedCron } from "@/lib/cron-auth";
import { connectedMerchants } from "@/lib/credentials";
import { STRIPE_MERCHANT_FLAG, envMerchantId } from "@/lib/merchant";
import { pollerIdFor, pollStalls, type PollResult } from "@/lib/poller";
import { stripeEnvFor, stripeKeyFor, stripeProvider } from "@/lib/stripe";

export const maxDuration = 60;

// Polls Stripe for stalls: Checkout Sessions that expired unpaid, and
// PaymentIntents that failed outside a subscription or a Checkout Session
// (src/lib/stripe.ts). Reads only, with a restricted key. No Stripe webhook
// exists: polling is the only ingest path until Okunola signs one off.
//
// Polls every connected merchant: the one STRIPE_MERCHANT_FLAG names (env key) and every
// merchant with a stored Stripe key (src/lib/credentials.ts), each with its own
// key, cursor and lease. One merchant's key or API problem never stops
// another's; the route returns 500 if any merchant failed, so the cron job
// shows it.
export async function GET(req: Request) {
  if (!isAuthorizedCron(req.headers.get("authorization"))) {
    return new NextResponse(null, { status: 401 });
  }

  let envMerchant: string | null;
  let merchants: string[];
  try {
    envMerchant = envMerchantId(STRIPE_MERCHANT_FLAG);
    merchants = await connectedMerchants("stripe", envMerchant);
  } catch (err) {
    console.error("[poll-stripe] refused to start:", err instanceof Error ? err.message : err);
    return new NextResponse(null, { status: 500 });
  }

  const results: Record<string, PollResult | { error: string }> = {};
  let failed = false;
  for (const merchantId of merchants) {
    try {
      const key = stripeKeyFor("stripe-poller", await stripeEnvFor(merchantId));
      const provider = stripeProvider(key);
      results[merchantId] = await pollStalls(provider, merchantId, new Date(), pollerIdFor(provider, merchantId, envMerchant));
    } catch (err) {
      failed = true;
      const message = err instanceof Error ? err.message : "unknown error";
      results[merchantId] = { error: message.slice(0, 200) };
      console.error(`[poll-stripe] ${merchantId} failed:`, message);
    }
  }
  console.log("[poll-stripe]", JSON.stringify(results));
  return NextResponse.json({ merchants: results }, { status: failed ? 500 : 200 });
}
