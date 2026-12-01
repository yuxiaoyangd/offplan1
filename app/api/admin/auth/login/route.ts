import { NextResponse } from "next/server";
import {
  AdminAuthError, authErrorResponse, authSecret, loginClientKey, readSmallJson, takeAuthRateLimit,
} from "@/lib/admin-auth";
import {
  ADMIN_SESSION_COOKIE, authDigest, generateSessionToken, isSameOrigin, sessionCookieOptions,
} from "@/lib/admin-auth-core";
import { createServerSupabase } from "@/lib/supabase-server";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    if (!isSameOrigin(request)) throw new AdminAuthError("请求来源无效", 403);
    await takeAuthRateLimit("login:global", 60, 300);
    await takeAuthRateLimit(loginClientKey(request), 10, 300);
    const body = await readSmallJson(request);
    if (typeof body.code !== "string" || !/^\d{6}$/.test(body.code)) {
      throw new AdminAuthError("请输入 6 位数字验证码", 400);
    }
    const token = generateSessionToken();
    const secret = authSecret();
    const { data, error } = await createServerSupabase().rpc("admin_auth_consume_code", {
      p_code_hash: authDigest("code", body.code, secret),
      p_session_hash: authDigest("session", token, secret),
    });
    if (error || !data) throw new AdminAuthError("登录服务暂不可用，请稍后重试", 503);
    if (!data.success) throw new AdminAuthError("验证码无效、已使用或已过期，请重新领取", 401);
    const response = NextResponse.json(
      { success: true, expiresAt: data.expiresAt },
      { headers: { "Cache-Control": "no-store" } },
    );
    response.cookies.set(ADMIN_SESSION_COOKIE, token, sessionCookieOptions(process.env.NODE_ENV === "production"));
    return response;
  } catch (error) {
    return authErrorResponse(error);
  }
}
