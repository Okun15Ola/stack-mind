import { Suspense } from "react";
import { Banner, button, input, note, Shell } from "../shell";

export const metadata = { title: "Sign in · Paywaken" };

export default function SignIn({ searchParams }: PageProps<"/console/sign-in">) {
  return (
    <Suspense fallback={<Shell title="Sign in"><p>Loading…</p></Shell>}>
      <SignInBody searchParams={searchParams} />
    </Suspense>
  );
}

async function SignInBody({ searchParams }: Pick<PageProps<"/console/sign-in">, "searchParams">) {
  const q = await searchParams;
  return (
    <Shell title="Sign in or create your account" intro="We’ll email you a link. No password to remember.">
      {q.sent ? <Banner kind="ok">Check your email for a sign-in link. It works once, for 15 minutes.</Banner> : null}
      {q.error === "link" ? <Banner kind="error">That link has expired or was already used. Ask for a new one.</Banner> : null}
      {q.error === "email" ? <Banner kind="error">That email address doesn&apos;t look right.</Banner> : null}
      <form method="post" action="/api/console/sign-in" className="space-y-4">
        <label className="block text-sm font-medium">
          Work email
          <input className={input} type="email" name="email" required autoComplete="email" />
        </label>
        <button className={button} type="submit">Email me a sign-in link</button>
      </form>
      <p className={note}>Read-only from the start. Nothing reaches your customers until you switch it on.</p>
    </Shell>
  );
}
