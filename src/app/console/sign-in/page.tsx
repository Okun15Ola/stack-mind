import { Banner, button, input, note, Shell } from "../shell";

export const metadata = { title: "Sign in · Paywaken" };

export default async function SignIn({ searchParams }: PageProps<"/console/sign-in">) {
  const q = await searchParams;
  return (
    <Shell title="Sign in">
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
      <p className={note}>No password. New here? The same link creates your account.</p>
    </Shell>
  );
}
