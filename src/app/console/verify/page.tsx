import { Suspense } from "react";
import { button, note, Shell } from "../shell";

export const metadata = { title: "Sign in · Paywaken" };

// Opening the link only shows this button; the token is spent on POST, so an
// email scanner that opens the link doesn't use it up.
export default function Verify({ searchParams }: PageProps<"/console/verify">) {
  return (
    <Suspense fallback={<Shell title="Finish signing in"><p>Loading…</p></Shell>}>
      <VerifyBody searchParams={searchParams} />
    </Suspense>
  );
}

async function VerifyBody({ searchParams }: Pick<PageProps<"/console/verify">, "searchParams">) {
  const q = await searchParams;
  const token = typeof q.token === "string" ? q.token : "";
  return (
    <Shell title="Finish signing in">
      <form method="post" action="/api/console/verify">
        <input type="hidden" name="token" value={token} />
        <button className={button} type="submit">Sign in to Paywaken</button>
      </form>
      <p className={note}>If you didn&apos;t ask to sign in, close this page.</p>
    </Shell>
  );
}
