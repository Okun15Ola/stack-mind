import { NextResponse } from "next/server";
import { SESSION_COOKIE } from "@/lib/console-auth";
import { back, sameOrigin } from "@/lib/console-http";

export async function POST(req: Request) {
  if (!sameOrigin(req)) return new NextResponse(null, { status: 403 });
  const res = back(req, "/console/sign-in");
  res.cookies.set(SESSION_COOKIE, "", { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 0 });
  return res;
}
