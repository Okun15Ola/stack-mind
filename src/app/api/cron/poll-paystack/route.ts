import { NextResponse } from "next/server";
import { isAuthorizedCron } from "@/lib/cron-auth";
import { paystackMerchantId } from "@/lib/merchant";
import { paystackEnvFor, paystackKeyFor, paystackProvider } from "@/lib/paystack";
import { pollStalls } from "@/lib/poller";
import { retentionStatus, supabaseRetentionCheck } from "@/lib/behaviour/retention";

export const maxDuration = 60;

export async function GET(req: Request) {
  if (!isAuthorizedCron(req.headers.get("authorization"))) {
    return new NextResponse(null, { status: 401 });
  }

  let secretKey: string;
  let merchantId: string;
  try {
    merchantId = paystackMerchantId();
    secretKey = paystackKeyFor("poller", await paystackEnvFor(merchantId));
  } catch (err) {
    console.error("[poll-paystack] refused to start:", err instanceof Error ? err.message : err);
    return new NextResponse(null, { status: 500 });
  }

  try {
    const result = await pollStalls(paystackProvider(secretKey), merchantId);
    // Retention runs in pg_cron, not here; this only checks it is running.
    const retention = await checkRetention();
    console.log("[poll-paystack]", JSON.stringify({ ...result, retention }));
    if (retention.overdue) {
      console.error("[poll-paystack] behaviour-event purge overdue: retention is not being enforced", JSON.stringify(retention));
      return NextResponse.json({ ...result, retention }, { status: 500 });
    }
    return NextResponse.json({ ...result, retention });
  } catch (err) {
    console.error("[poll-paystack] failed", err instanceof Error ? err.message : err);
    return new NextResponse(null, { status: 500 });
  }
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
