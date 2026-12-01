import { NextResponse } from "next/server";
import { authErrorResponse, requireAdminApi } from "@/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const session = await requireAdminApi(request);
    return NextResponse.json(
      { authenticated: true, expiresAt: session.expires_at },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return authErrorResponse(error);
  }
}
