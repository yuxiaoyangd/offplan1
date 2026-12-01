import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { ADMIN_SESSION_COOKIE } from "@/lib/admin-auth-core";
import { findAdminSession } from "@/lib/admin-auth";
import { safeAdminNext } from "@/lib/admin-navigation";
import LoginForm from "./LoginForm";

export const metadata: Metadata = { title: "后台登录 · 排休协同", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default async function AdminLoginPage({ searchParams }: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const next = safeAdminNext((await searchParams).next);
  let loggedIn = false;
  try {
    loggedIn = Boolean(await findAdminSession((await cookies()).get(ADMIN_SESSION_COOKIE)?.value));
  } catch { /* Keep the login form accessible during a database outage. */ }
  if (loggedIn) redirect(next);
  return <LoginForm nextPath={next} />;
}
