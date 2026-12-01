import { AdminAuthError, authErrorResponse, requireAdminApi } from "@/lib/admin-auth";
import { allowedAdminDataPath } from "@/lib/admin-data-policy";
import { getSupabaseServerConfig } from "@/lib/supabase-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_BYTES = 8 * 1024 * 1024;

async function handle(request: Request, context: { params: Promise<{ path: string[] }> }) {
  try {
    await requireAdminApi(request);
    const { path } = await context.params;
    if (!allowedAdminDataPath(path, request.method)) throw new AdminAuthError("不支持的管理操作", 404);
    const { url, key } = getSupabaseServerConfig();
    const target = new URL(`${url}/${path.join("/")}`);
    target.search = new URL(request.url).search;
    const headers = new Headers({ apikey: key });
    for (const name of ["content-type", "accept", "prefer", "range", "range-unit", "x-upsert"]) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }
    if (path[0] === "rest") {
      headers.set("Accept-Profile", "public");
      headers.set("Content-Profile", "public");
    }
    let body: ArrayBuffer | undefined;
    if (!["GET", "HEAD"].includes(request.method) && request.body) {
      const reader = request.body.getReader();
      const chunks: Uint8Array[] = [];
      let bytes = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > MAX_BYTES) {
          await reader.cancel();
          throw new AdminAuthError("请求文件过大，请减少导入数据后重试", 413);
        }
        chunks.push(value);
      }
      body = Uint8Array.from(Buffer.concat(chunks)).buffer;
    }
    const upstream = await fetch(target, {
      method: request.method, headers, body, cache: "no-store", redirect: "error",
      signal: AbortSignal.timeout(50_000),
    });
    const responseHeaders = new Headers({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    for (const name of ["content-type", "content-range", "range-unit", "preference-applied", "content-disposition"]) {
      const value = upstream.headers.get(name);
      if (value) responseHeaders.set(name, value);
    }
    return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
  } catch (error) {
    return authErrorResponse(error);
  }
}

export { handle as GET, handle as HEAD, handle as POST, handle as PATCH, handle as DELETE };
