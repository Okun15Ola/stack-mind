import { NextResponse } from "next/server";
import { isAuthorizedCron } from "@/lib/cron-auth";
import { bachsMerchantId } from "@/lib/merchant";
import { pollStalls } from "@/lib/poller";
import { bachsEnvFor, bachsKeyFor, bachsProvider, type BachsKey } from "@/lib/bachs";

export const maxDuration = 60;

// Polls Bachs for stalls: finalyear.ng payments that ended unpaid (failed,
// expired, incomplete) (src/lib/bachs.ts). Reads only, with a key scoped to
// Payments → Read. No Bachs webhook points here: finalyear.ng's own endpoint
// at Bachs is never touched.
export async function GET(req: Request) {
  if (!isAuthorizedCron(req.headers.get("authorization"))) {
    return new NextResponse(null, { status: 401 });
  }

  let key: BachsKey;
  let merchantId: string;
  try {
    merchantId = bachsMerchantId();
    key = bachsKeyFor("bachs-poller", await bachsEnvFor(merchantId));
  } catch (err) {
    console.error("[poll-bachs] refused to start:", err instanceof Error ? err.message : err);
    return new NextResponse(null, { status: 500 });
  }

  try {
    const result = await pollStalls(bachsProvider(key), merchantId);
    console.log("[poll-bachs]", JSON.stringify(result));
    return NextResponse.json(result);
  } catch (err) {
    console.error("[poll-bachs] failed", err instanceof Error ? err.message : err);
    return new NextResponse(null, { status: 500 });
  }
}
