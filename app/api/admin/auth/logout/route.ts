import { NextResponse } from "next/server";
import { AdminAuthError, authErrorResponse, authSecret, cookieToken } from "@/lib/admin-auth";
import { ADMIN_SESSION_COOKIE, authDigest, isSameOrigin, sessionCookieOptions } from "@/lib/admin-auth-core";
import { createServerSupabase } from "@/lib/supabase-server";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    if (!isSameOrigin(request)) throw new AdminAuthError("请求来源无效", 403);
    const token = cookieToken(request);
    if (token && /^[0-9a-f]{64}$/.test(token)) {
      const { error } = await createServerSupabase().from("admin_sessions")
        .delete().eq("token_hash", authDigest("session", token, authSecret()));
      if (error) throw new AdminAuthError("退出失败，请稍后重试", 503);
    }
    const response = NextResponse.json({ success: true }, { headers: { "Cache-Control": "no-store" } });
    response.cookies.set(ADMIN_SESSION_COOKIE, "", {
      ...sessionCookieOptions(process.env.NODE_ENV === "production"), maxAge: 0,
    });
    return response;
  } catch (error) {
    return authErrorResponse(error);
  }
}
