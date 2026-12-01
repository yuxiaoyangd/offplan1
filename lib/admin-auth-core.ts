import { createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

export const ADMIN_SESSION_COOKIE = "offplan_admin_session";
export const ADMIN_SESSION_SECONDS = 14 * 24 * 60 * 60;
export const ADMIN_CODE_SECONDS = 5 * 60;

export function generateLoginCode(): string {
  return randomInt(1_000_000).toString().padStart(6, "0");
}

export function generateSessionToken(): string {
  return randomBytes(32).toString("hex");
}

export function authDigest(purpose: "code" | "session" | "rate", value: string, secret: string): string {
  return createHmac("sha256", secret).update(`${purpose}:${value}`).digest("hex");
}

export function secretsMatch(actual: string, expected: string): boolean {
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  // Next.js can construct request.url with its internal listen hostname rather
  // than the browser's hostname. Host is the browser's actual destination;
  // never take the expected hostname from a caller-controlled forwarded header.
  const target = new URL(request.url);
  const host = request.headers.get("host") || target.host;
  if (/[\\/@#?\s]/.test(host)) return false;
  const forwarded = request.headers.get("x-forwarded-proto");
  const protocol = forwarded === "https" || forwarded === "http" ? `${forwarded}:` : target.protocol;
  try {
    return origin === new URL(`${protocol}//${host}`).origin;
  } catch {
    return false;
  }
}

export function sessionCookieOptions(production: boolean) {
  return {
    httpOnly: true,
    secure: production,
    sameSite: "lax" as const,
    path: "/",
    maxAge: ADMIN_SESSION_SECONDS,
  };
}
