import { after, NextResponse } from "next/server";
import { reportActFailure, runAct } from "@/lib/act";
import { isAuthorizedCron } from "@/lib/cron-auth";
import type { ProviderSet } from "@/lib/payment-provider";
import { paystackKeyFor, paystackProvider } from "@/lib/paystack";
import { stripeConfigured, stripeKeyFor, stripeProvider } from "@/lib/stripe";
import { bachsConfigured, bachsKeyFor, bachsProvider } from "@/lib/bachs";

export const maxDuration = 60;

// The act stage. Off unless OPADA_ACT_ENABLED=true; dry-run unless a rule is
// signed off AND OPADA_ACT_LIVE=true (see src/lib/act.ts).
//
// Answers the cron caller at once (202) and runs the stage in after(), up to
// maxDuration: cron-job.org gives up after 30 seconds and a run can take
// longer. A bad key still fails fast with 500 before anything is scheduled.
// A crash inside the run is logged and emailed to OPADA_OPERATOR_EMAIL, at
// most once a day (src/lib/run-failure.ts).
export async function GET(req: Request) {
  if (!isAuthorizedCron(req.headers.get("authorization"))) {
    return new NextResponse(null, { status: 401 });
  }

  let providers: ProviderSet;
  try {
    // Reads only. Whether anything is sent is the Mandate's call (see
    // paystackKeyFor in paystack.ts).
    providers = { paystack: paystackProvider(paystackKeyFor("act")) };
  } catch (err) {
    console.error("[act] refused to start:", err instanceof Error ? err.message : err);
    return new NextResponse(null, { status: 500 });
  }
  // Stripe joins the run only when its key is configured and accepted. A
  // Stripe key problem leaves Stripe out of this run (its stalls come back
  // verify_failed, never acted on) and never stops the Paystack merchant's.
  if (stripeConfigured()) {
    try {
      providers.stripe = stripeProvider(stripeKeyFor("act"));
    } catch (err) {
      console.error("[act] Stripe left out of this run:", err instanceof Error ? err.message : err);
    }
  }
  // Bachs (finalyear.ng) likewise: only when its key is configured and
  // accepted, and a Bachs key problem never stops another merchant's run.
  if (bachsConfigured()) {
    try {
      providers.bachs = bachsProvider(bachsKeyFor("act"));
    } catch (err) {
      console.error("[act] Bachs left out of this run:", err instanceof Error ? err.message : err);
    }
  }

  after(async () => {
    try {
      const result = await runAct(providers);
      console.log("[act]", JSON.stringify(result));
    } catch (err) {
      await reportActFailure(err);
    }
  });
  return NextResponse.json({ accepted: true }, { status: 202 });
}
