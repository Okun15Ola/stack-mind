import { after, NextResponse } from "next/server";
import { reportActFailure, runAct } from "@/lib/act";
import { isAuthorizedCron } from "@/lib/cron-auth";
import type { ProviderSet } from "@/lib/payment-provider";
import { paystackConfigured, paystackEnvFor, paystackKeyFor, paystackProvider } from "@/lib/paystack";
import { envMerchantId, PAYSTACK_MERCHANT_FLAG } from "@/lib/merchant";
import { stripeConfigured, stripeEnvFor, stripeKeyFor, stripeProvider } from "@/lib/stripe";
import { bachsConfigured, bachsEnvFor, bachsKeyFor, bachsProvider } from "@/lib/bachs";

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

  // Each merchant gets its own provider set, from its own keys: a stored key
  // (src/lib/credentials.ts) or the env key of the merchant its flag names.
  // Built once per merchant per run. A key problem leaves that provider out
  // for that merchant only (its stalls come back verify_failed, never acted
  // on) and never stops another merchant's run.
  const cache = new Map<string, Promise<ProviderSet>>();
  const providersFor = (merchantId: string): Promise<ProviderSet> => {
    let set = cache.get(merchantId);
    if (!set) {
      set = buildProviders(merchantId);
      cache.set(merchantId, set);
    }
    return set;
  };

  // The env Paystack merchant (PassMate) must start: a bad key there still
  // fails fast with 500, as before stored keys.
  try {
    const envPaystack = envMerchantId(PAYSTACK_MERCHANT_FLAG);
    if (envPaystack && !(await providersFor(envPaystack)).paystack) throw new Error("Paystack key refused (see the log line above)");
  } catch (err) {
    console.error("[act] refused to start:", err instanceof Error ? err.message : err);
    return new NextResponse(null, { status: 500 });
  }

  after(async () => {
    try {
      const result = await runAct(providersFor);
      console.log("[act]", JSON.stringify(result));
    } catch (err) {
      await reportActFailure(err);
    }
  });
  return NextResponse.json({ accepted: true }, { status: 202 });
}

// Reads only. Whether anything is sent is the Mandate's call (see
// paystackKeyFor in paystack.ts).
async function buildProviders(merchantId: string): Promise<ProviderSet> {
  const set: ProviderSet = {};
  const add = async (name: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (err) {
      console.error(`[act] ${name} left out for ${merchantId}:`, err instanceof Error ? err.message : err);
    }
  };
  await add("Paystack", async () => {
    const env = await paystackEnvFor(merchantId);
    if (paystackConfigured(env)) set.paystack = paystackProvider(paystackKeyFor("act", env));
  });
  await add("Stripe", async () => {
    const env = await stripeEnvFor(merchantId);
    if (stripeConfigured(env)) set.stripe = stripeProvider(stripeKeyFor("act", env));
  });
  await add("Bachs", async () => {
    const env = await bachsEnvFor(merchantId);
    if (bachsConfigured(env)) set.bachs = bachsProvider(bachsKeyFor("act", env));
  });
  return set;
}
