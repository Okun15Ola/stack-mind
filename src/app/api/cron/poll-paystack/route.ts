import { NextResponse } from "next/server";
import { isAuthorizedCron } from "@/lib/cron-auth";
import { connectedMerchants } from "@/lib/credentials";
import { envMerchantId, PAYSTACK_MERCHANT_FLAG } from "@/lib/merchant";
import { paystackEnvFor, paystackKeyFor, paystackProvider } from "@/lib/paystack";
import { pollerIdFor, pollStalls, type PollResult } from "@/lib/poller";
import { retentionStatus, supabaseRetentionCheck } from "@/lib/behaviour/retention";

export const maxDuration = 60;

// Polls every connected Paystack merchant: the one PAYSTACK_MERCHANT_ID names
// (env key) and every merchant with a stored Paystack key
// (src/lib/credentials.ts), each with its own key, cursor and lease. One
// merchant's problem never stops another's; any failure returns 500.
export async function GET(req: Request) {
  if (!isAuthorizedCron(req.headers.get("authorization"))) {
    return new NextResponse(null, { status: 401 });
  }

  let envMerchant: string | null;
  let merchants: string[];
  try {
    envMerchant = envMerchantId(PAYSTACK_MERCHANT_FLAG);
    merchants = await connectedMerchants("paystack", envMerchant);
  } catch (err) {
    console.error("[poll-paystack] refused to start:", err instanceof Error ? err.message : err);
    return new NextResponse(null, { status: 500 });
  }

  const results: Record<string, PollResult | { error: string }> = {};
  let failed = false;
  for (const merchantId of merchants) {
    try {
      const secretKey = paystackKeyFor("poller", await paystackEnvFor(merchantId));
      const provider = paystackProvider(secretKey);
      results[merchantId] = await pollStalls(provider, merchantId, new Date(), pollerIdFor(provider, merchantId, envMerchant));
    } catch (err) {
      failed = true;
      const message = err instanceof Error ? err.message : "unknown error";
      results[merchantId] = { error: message.slice(0, 200) };
      console.error(`[poll-paystack] ${merchantId} failed:`, message);
    }
  }

  // Retention runs in pg_cron, not here; this only checks it is running.
  const retention = await checkRetention();
  console.log("[poll-paystack]", JSON.stringify({ merchants: results, retention }));
  if (retention.overdue) {
    console.error("[poll-paystack] behaviour-event purge overdue: retention is not being enforced", JSON.stringify(retention));
    failed = true;
  }
  return NextResponse.json({ merchants: results, retention }, { status: failed ? 500 : 200 });
}

// A failure to read the status counts as overdue: retention unknown is
// retention not proven.
async function checkRetention() {
  try {
    return retentionStatus(await supabaseRetentionCheck().lastPurge(), new Date());
  } catch (err) {
    return { lastPurge: null, overdue: true, hoursSince: null, error: err instanceof Error ? err.message : "unknown error" };
  }
}
