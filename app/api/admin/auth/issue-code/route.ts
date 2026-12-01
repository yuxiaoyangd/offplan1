import { NextResponse } from "next/server";
import {
  AdminAuthError, authErrorResponse, authSecret, botApiKey, fallbackLoginCode, readSmallJson, takeAuthRateLimit,
} from "@/lib/admin-auth";
import { ADMIN_CODE_SECONDS, authDigest, generateLoginCode, secretsMatch } from "@/lib/admin-auth-core";
import { createServerSupabase } from "@/lib/supabase-server";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const expected = botApiKey();
    if (!secretsMatch(request.headers.get("authorization") || "", `Bearer ${expected}`)) {
      throw new AdminAuthError("机器人身份验证失败", 401);
    }
    const body = await readSmallJson(request);
    const requester = typeof body.userId === "string" ? body.userId.trim() : "";
    if (!requester || requester.length > 128 || /[\u0000-\u001f\u007f]/.test(requester)) {
      throw new AdminAuthError("请提供有效的企微 userId", 400);
    }
    // No administrator allowlist: every authenticated robot request is eligible.
    await takeAuthRateLimit("issue:global", 30, 60);
    await takeAuthRateLimit(`issue:${requester}`, 1, 60);
    const db = createServerSupabase();
    const fallback = fallbackLoginCode();
    for (let attempt = 0; attempt < 8; attempt++) {
      const code = generateLoginCode();
      // Never disclose the reusable fallback as a one-time robot-issued code.
      if (fallback && secretsMatch(code, fallback)) continue;
      const { data, error } = await db.rpc("admin_auth_issue_code", {
        p_code_hash: authDigest("code", code, authSecret()), p_requester: requester,
      });
      if (error || !data) throw new AdminAuthError("验证码生成失败，请稍后重试", 503);
      if (data.success) {
        return NextResponse.json(
          { code, expiresIn: ADMIN_CODE_SECONDS, expiresAt: data.expiresAt },
          { headers: { "Cache-Control": "no-store" } },
        );
      }
      if (!data.collision) break;
    }
    throw new AdminAuthError("验证码生成失败，请稍后重试", 503);
  } catch (error) {
    return authErrorResponse(error);
  }
}
