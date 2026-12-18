import Link from "next/link";
import { Suspense } from "react";
import { AuthFrame, authTitle } from "../auth-frame";
import { Banner, button, input } from "../shell";

export const metadata = { title: "Sign in · Paywaken" };

export default function SignIn({ searchParams }: PageProps<"/console/sign-in">) {
  return (
    <AuthFrame>
      <Suspense fallback={<h1 className={authTitle}>Sign in or create your account</h1>}>
        <SignInBody searchParams={searchParams} />
      </Suspense>
    </AuthFrame>
  );
}

async function SignInBody({ searchParams }: Pick<PageProps<"/console/sign-in">, "searchParams">) {
  const q = await searchParams;

  // The route answers the same whatever the address, and the address is never
  // put in the URL, so this screen can't say which address the link went to.
  if (q.sent) {
    return (
      <div>
        <span aria-hidden="true" className="grid size-14 place-items-center rounded-2xl bg-green-soft">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#006B40" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="5" width="18" height="14" rx="2" />
            <path d="m3 7 9 6 9-6" />
          </svg>
        </span>
        <h1 className={`${authTitle} mt-6`}>Check your inbox</h1>
        <p className="mt-3 text-[17px] leading-normal text-body">We&apos;ve sent you a sign-in link. Open it on the device you want to use Paywaken on.</p>
        <ul className="mt-7 space-y-3 rounded-2xl bg-mist p-5 text-[15px] leading-normal text-body">
          <li>The link works once, for 15 minutes.</li>
          <li>Not there after a minute? Check spam or promotions.</li>
          <li>New here? The same link creates your account.</li>
        </ul>
        <Link href="/console/sign-in" className="mt-7 inline-block text-[15px] font-semibold underline underline-offset-4 hover:text-green-deep">
          Use a different email or send another link
        </Link>
      </div>
    );
  }

  return (
    <div>
      <h1 className={authTitle}>Sign in or create your account</h1>
      <p className="mt-3 text-[17px] leading-normal text-body">Enter your work email and we&apos;ll send you a link. No password to remember.</p>
      <div className="mt-7 space-y-5">
        {q.error === "link" ? <Banner kind="error">That link has expired or was already used. Enter your email for a new one.</Banner> : null}
        {q.error === "email" ? <Banner kind="error">That email address doesn&apos;t look right. Check it and try again.</Banner> : null}
        <form method="post" action="/api/console/sign-in" className="space-y-4">
          <label className="block text-sm font-semibold">
            Work email
            <input
              className={input}
              type="email"
              name="email"
              required
              autoComplete="email"
              inputMode="email"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="you@yourbusiness.com"
            />
          </label>
          <button className={button} type="submit">Email me a sign-in link</button>
        </form>
      </div>
    </div>
  );
}
