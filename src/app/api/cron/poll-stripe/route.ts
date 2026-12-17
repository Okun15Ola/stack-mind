import { NextResponse } from "next/server";
import { isAuthorizedCron } from "@/lib/cron-auth";
import { stripeMerchantId } from "@/lib/merchant";
import { pollStalls } from "@/lib/poller";
import { stripeEnvFor, stripeKeyFor, stripeProvider } from "@/lib/stripe";

export const maxDuration = 60;

// Polls Stripe for stalls: Checkout Sessions that expired unpaid, and
// PaymentIntents that failed outside a subscription or a Checkout Session
// (src/lib/stripe.ts). Reads only, with a restricted key. No Stripe webhook
// exists: polling is the only ingest path until Okunola signs one off.
export async function GET(req: Request) {
  if (!isAuthorizedCron(req.headers.get("authorization"))) {
    return new NextResponse(null, { status: 401 });
  }

  let key: string;
  let merchantId: string;
  try {
    merchantId = stripeMerchantId();
    key = stripeKeyFor("stripe-poller", await stripeEnvFor(merchantId));
  } catch (err) {
    console.error("[poll-stripe] refused to start:", err instanceof Error ? err.message : err);
    return new NextResponse(null, { status: 500 });
  }

  try {
    const result = await pollStalls(stripeProvider(key), merchantId);
    console.log("[poll-stripe]", JSON.stringify(result));
    return NextResponse.json(result);
  } catch (err) {
    console.error("[poll-stripe] failed", err instanceof Error ? err.message : err);
    return new NextResponse(null, { status: 500 });
  }
}
