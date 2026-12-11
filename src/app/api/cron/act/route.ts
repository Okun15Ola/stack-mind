import { NextResponse } from "next/server";
import { runAct } from "@/lib/act";
import { isAuthorizedCron } from "@/lib/cron-auth";
import { paystackKeyFor, paystackProvider } from "@/lib/paystack";

export const maxDuration = 60;

// The act stage. Off unless OPADA_ACT_ENABLED=true; dry-run unless a rule is
// signed off AND OPADA_ACT_LIVE=true (see src/lib/act.ts).
export async function GET(req: Request) {
  if (!isAuthorizedCron(req.headers.get("authorization"))) {
    return new NextResponse(null, { status: 401 });
  }

  let secretKey: string;
  try {
    // Never accepts a live key: this entrypoint can send to buyers.
    secretKey = paystackKeyFor("act");
  } catch (err) {
    console.error("[act] refused to start:", err instanceof Error ? err.message : err);
    return new NextResponse(null, { status: 500 });
  }

  try {
    const result = await runAct({ paystack: paystackProvider(secretKey) });
    console.log("[act]", JSON.stringify(result));
    return NextResponse.json(result);
  } catch (err) {
    console.error("[act] failed", err instanceof Error ? err.message : err);
    return new NextResponse(null, { status: 500 });
  }
}
