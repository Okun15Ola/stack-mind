import { NextResponse } from "next/server";
import { readSession, SESSION_COOKIE } from "@/lib/console-auth";

// Shared bits for the console's form routes. Forms POST same-origin only:
// a request whose Origin doesn't match the site is refused (the session
// cookie is SameSite=Lax as well).
export function sameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).host === new URL(req.url).host;
  } catch {
    return false;
  }
}

export function sessionUser(req: Request, now = new Date()): string | null {
  const cookie = req.headers.get("cookie") ?? "";
  const match = cookie.split(/;\s*/).find((c) => c.startsWith(`${SESSION_COOKIE}=`));
  return readSession(match?.slice(SESSION_COOKIE.length + 1), now);
}

// 303 so the browser follows with a GET.
export const back = (req: Request, path: string) => NextResponse.redirect(new URL(path, req.url), 303);
