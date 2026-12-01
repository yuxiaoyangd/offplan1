import "server-only";
import { NextResponse } from "next/server";
import { createServerSupabase } from "./supabase-server";
import {
  ADMIN_SESSION_COOKIE, authDigest, isSameOrigin,
} from "./admin-auth-core";

export type AdminSession = { requester: string; expires_at: string };

export class AdminAuthError extends Error {
  constructor(message: string, public status: number, public retryAfter?: number) {
    super(message);
  }
}

export function authSecret(): string {
  const secret = process.env.ADMIN_AUTH_SECRET;
  if (!secret || Buffer.byteLength(secret) < 32) {
    throw new AdminAuthError("登录服务尚未配置，请联系维护人员", 503);
  }
  return secret;
}

export function botApiKey(): string {
  const key = process.env.WECOM_LOGIN_API_KEY;
  if (!key || Buffer.byteLength(key) < 32) {
    throw new AdminAuthError("机器人登录接口尚未配置", 503);
  }
  return key;
}

export function fallbackLoginCode(): string | null {
  const code = process.env.ADMIN_FALLBACK_CODE;
  if (!code || code.length !== 6 || !/^\d{6}$/.test(code) || code === "000000") return null;
  return code;
}

export function cookieToken(request: Request): string | undefined {
  return request.headers.get("cookie")?.split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${ADMIN_SESSION_COOKIE}=`))
    ?.slice(ADMIN_SESSION_COOKIE.length + 1);
}

export async function findAdminSession(token: string | undefined): Promise<AdminSession | null> {
  if (!token || !/^[0-9a-f]{64}$/.test(token)) return null;
  const { data, error } = await createServerSupabase()
    .from("admin_sessions")
    .select("requester,expires_at")
    .eq("token_hash", authDigest("session", token, authSecret()))
    .gt("expires_at", new Date().toISOString())
    .maybeSingle();
  if (error) throw new AdminAuthError("登录服务暂不可用，请稍后重试", 503);
  return data;
}

export async function requireAdminApi(request: Request): Promise<AdminSession> {
  if (!["GET", "HEAD"].includes(request.method) && !isSameOrigin(request)) {
    throw new AdminAuthError("请求来源无效，请刷新页面后重试", 403);
  }
  const session = await findAdminSession(cookieToken(request));
  if (!session) throw new AdminAuthError("登录已过期，请重新登录", 401);
  return session;
}

export function authErrorResponse(error: unknown): NextResponse {
  const known = error instanceof AdminAuthError;
  const response = NextResponse.json(
    { message: known ? error.message : "服务暂不可用，请稍后重试" },
    { status: known ? error.status : 503 },
  );
  response.headers.set("Cache-Control", "no-store");
  if (known && error.retryAfter) response.headers.set("Retry-After", String(error.retryAfter));
  return response;
}

export async function readSmallJson(request: Request): Promise<Record<string, unknown>> {
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    throw new AdminAuthError("请提交 JSON 格式的请求", 400);
  }
  const reader = request.body?.getReader();
  if (!reader) throw new AdminAuthError("请求内容无效", 400);
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > 4096) {
      await reader.cancel();
      throw new AdminAuthError("请求内容过大", 413);
    }
    chunks.push(value);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
    return body;
  } catch {
    throw new AdminAuthError("请求内容无效", 400);
  }
}

export async function takeAuthRateLimit(key: string, limit: number, seconds: number): Promise<void> {
  const { data, error } = await createServerSupabase().rpc("admin_auth_take_rate_limit", {
    p_key: authDigest("rate", key, authSecret()), p_limit: limit, p_window_seconds: seconds,
  });
  if (error || !data) throw new AdminAuthError("登录服务暂不可用，请稍后重试", 503);
  if (!data.allowed) throw new AdminAuthError("操作过于频繁，请稍后再试", 429, Number(data.retryAfter) || seconds);
}

export function loginClientKey(request: Request): string {
  // Vercel overwrites this header. Other deployments share a conservative limit
  // rather than trusting an arbitrary, client-supplied X-Forwarded-For header.
  const ip = process.env.VERCEL === "1"
    ? request.headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim()
    : undefined;
  return `login:${ip || "shared"}`;
}
