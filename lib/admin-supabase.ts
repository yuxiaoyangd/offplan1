"use client";

import { createClient } from "@supabase/supabase-js";
import { adminLoginUrl } from "./admin-navigation";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
if (!url || !key) throw new Error("Missing Supabase env variables.");
const origin = new URL(url).origin;

const authenticatedFetch: typeof fetch = async (input, init) => {
  const requestUrl = new URL(input instanceof Request ? input.url : input.toString());
  if (requestUrl.origin !== origin || !/^\/(rest|storage)\/v1\//.test(requestUrl.pathname)) {
    throw new Error("Unsupported admin data request");
  }
  const target = new URL(`/api/admin/data${requestUrl.pathname}${requestUrl.search}`, window.location.origin);
  const response = await fetch(input instanceof Request ? new Request(target, input) : target, {
    ...init, credentials: "same-origin", cache: "no-store",
  });
  if (response.status === 401) window.location.assign(adminLoginUrl());
  return response;
};

// Query builders stay unchanged; REST and Storage operations pass through the
// session-checked backend. Realtime uses only the existing public read policies.
export const supabase = createClient(url, key, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  global: { fetch: authenticatedFetch },
  realtime: { params: { eventsPerSecond: 10 } },
});
