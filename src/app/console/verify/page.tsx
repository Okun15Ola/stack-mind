import Link from "next/link";
import { Suspense } from "react";
import { AuthFrame, authTitle } from "../auth-frame";
import { button } from "../shell";

export const metadata = { title: "Sign in · Paywaken" };

// Opening the link only shows this button; the token is spent on POST, so an
// email scanner that opens the link doesn't use it up.
export default function Verify({ searchParams }: PageProps<"/console/verify">) {
  return (
    <AuthFrame>
      <Suspense fallback={<h1 className={authTitle}>You&apos;re almost in</h1>}>
        <VerifyBody searchParams={searchParams} />
      </Suspense>
    </AuthFrame>
  );
}

async function VerifyBody({ searchParams }: Pick<PageProps<"/console/verify">, "searchParams">) {
  const q = await searchParams;
  const token = typeof q.token === "string" ? q.token : "";
  if (!token) {
    return (
      <div>
        <h1 className={authTitle}>This link is incomplete</h1>
        <p className="mt-3 text-[17px] leading-normal text-body">Open the link straight from your email, or ask for a new one.</p>
        <Link href="/console/sign-in" className={`${button} mt-8 block text-center`}>Get a new sign-in link</Link>
      </div>
    );
  }
  return (
    <div>
      <h1 className={authTitle}>You&apos;re almost in</h1>
      <p className="mt-3 text-[17px] leading-normal text-body">Tap below to finish signing in to Paywaken on this device.</p>
      <form method="post" action="/api/console/verify" className="mt-8">
        <input type="hidden" name="token" value={token} />
        <button className={button} type="submit">Sign in to Paywaken</button>
      </form>
      <p className="mt-5 text-sm leading-normal text-muted">If you didn&apos;t ask to sign in, close this page. Nothing happens unless you tap the button.</p>
    </div>
  );
}
