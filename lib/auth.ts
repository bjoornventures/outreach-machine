import { cookies } from "next/headers";
import { createHmac, timingSafeEqual } from "crypto";

const SESSION_COOKIE = "outreach_session";
const SESSION_VALUE = "ok";
const MAX_AGE_SECONDS = 60 * 60 * 24 * 30; // 30 days

function sessionSecret(): string {
  // No hardcoded fallback: a known secret would let anyone forge a valid session
  // cookie. Require a real secret — fail closed if neither env var is set.
  const secret = process.env.SESSION_SECRET || process.env.APP_PASSWORD;
  if (!secret) {
    throw new Error(
      "SESSION_SECRET (or APP_PASSWORD) must be set — refusing to sign sessions with a default secret."
    );
  }
  return secret;
}

function sign(value: string): string {
  return createHmac("sha256", sessionSecret()).update(value).digest("hex");
}

function verify(value: string, sig: string): boolean {
  const expected = Buffer.from(sign(value), "hex");
  let actual: Buffer;
  try {
    actual = Buffer.from(sig, "hex");
  } catch {
    return false;
  }
  if (expected.length !== actual.length) return false;
  return timingSafeEqual(expected, actual);
}

export async function isAuthed(): Promise<boolean> {
  const c = (await cookies()).get(SESSION_COOKIE);
  if (!c) return false;
  const [value, sig] = c.value.split(".");
  if (!value || !sig || value !== SESSION_VALUE) return false;
  return verify(value, sig);
}

export async function setSessionCookie(): Promise<void> {
  const sig = sign(SESSION_VALUE);
  (await cookies()).set(SESSION_COOKIE, `${SESSION_VALUE}.${sig}`, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: MAX_AGE_SECONDS,
  });
}

export async function clearSessionCookie(): Promise<void> {
  (await cookies()).delete(SESSION_COOKIE);
}

export function checkPassword(input: string): boolean {
  const expected = process.env.APP_PASSWORD;
  if (!expected) return false;
  const a = Buffer.from(input);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
