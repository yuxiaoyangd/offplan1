import type { Metadata } from "next";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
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
  // Include the images in the login response so restoring it from browser
  // history doesn't require separate image requests.
  const [qrSrc, iconSrc] = await Promise.all([
    readFile(join(process.cwd(), "public/images/wecom-robot-qr.png"), "base64")
      .then((data) => `data:image/png;base64,${data}`, () => "/images/wecom-robot-qr.png"),
    readFile(join(process.cwd(), "public/images/wecom.svg"), "base64")
      .then((data) => `data:image/svg+xml;base64,${data}`, () => "/images/wecom.svg"),
  ]);
  return <LoginForm nextPath={next} qrSrc={qrSrc} iconSrc={iconSrc} />;
}
