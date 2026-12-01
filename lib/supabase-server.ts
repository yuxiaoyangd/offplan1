import "server-only";
import { createClient } from "@supabase/supabase-js";

export function getSupabaseServerConfig() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY?.trim();
  if (!url || !key?.startsWith("sb_secret_")) throw new Error("Admin database service is not configured");
  return { url: url.replace(/\/$/, ""), key };
}

export function createServerSupabase() {
  const { url, key } = getSupabaseServerConfig();
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: (input, init) => {
        const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
        // The SDK adds a Bearer fallback when there is no user session. Secret
        // keys are opaque API keys, so authenticate this server client via apikey.
        headers.set("apikey", key);
        headers.delete("Authorization");
        return fetch(input, { ...init, headers, cache: "no-store" });
      },
    },
  });
}
