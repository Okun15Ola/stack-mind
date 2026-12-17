import { NextResponse } from "next/server";
import { isAuthorizedCron } from "@/lib/cron-auth";
import { connectedMerchants } from "@/lib/credentials";
import { BACHS_MERCHANT_FLAG, envMerchantId } from "@/lib/merchant";
import { pollerIdFor, pollStalls, type PollResult } from "@/lib/poller";
import { bachsEnvFor, bachsKeyFor, bachsProvider } from "@/lib/bachs";

export const maxDuration = 60;

// Polls Bachs for stalls: payments that ended unpaid (failed, expired,
// incomplete) (src/lib/bachs.ts). Reads only, with a key scoped to
// Payments → Read. No Bachs webhook points here: a merchant's own endpoint at
// Bachs is never touched.
//
// Polls every connected merchant: the one BACHS_MERCHANT_FLAG names (env key) and every
// merchant with a stored Bachs key (src/lib/credentials.ts), each with its own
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
    envMerchant = envMerchantId(BACHS_MERCHANT_FLAG);
    merchants = await connectedMerchants("bachs", envMerchant);
  } catch (err) {
    console.error("[poll-bachs] refused to start:", err instanceof Error ? err.message : err);
    return new NextResponse(null, { status: 500 });
  }

  const results: Record<string, PollResult | { error: string }> = {};
  let failed = false;
  for (const merchantId of merchants) {
    try {
      const key = bachsKeyFor("bachs-poller", await bachsEnvFor(merchantId));
      const provider = bachsProvider(key);
      results[merchantId] = await pollStalls(provider, merchantId, new Date(), pollerIdFor(provider, merchantId, envMerchant));
    } catch (err) {
      failed = true;
      const message = err instanceof Error ? err.message : "unknown error";
      results[merchantId] = { error: message.slice(0, 200) };
      console.error(`[poll-bachs] ${merchantId} failed:`, message);
    }
  }
  console.log("[poll-bachs]", JSON.stringify(results));
  return NextResponse.json({ merchants: results }, { status: failed ? 500 : 200 });
}
