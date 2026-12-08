import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import Link from "next/link";
import { ADMIN_SESSION_COOKIE } from "@/lib/admin-auth-core";
import { findAdminSession, type AdminSession } from "@/lib/admin-auth";
import { safeAdminNext } from "@/lib/admin-navigation";
import AdminSessionGuard from "../AdminSessionGuard";
import AdminTopBar from "./AdminTopBar";

export const metadata: Metadata = { robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default async function ProtectedAdminLayout({ children }: { children: React.ReactNode }) {
  const token = (await cookies()).get(ADMIN_SESSION_COOKIE)?.value;
  let session: AdminSession | null;
  try {
    session = await findAdminSession(token);
  } catch {
    return <main className="page-container"><div className="empty-state" role="alert">
      <strong>登录服务暂不可用</strong><p>请稍后刷新重试，或返回登录页。</p>
      <Link href="/admin/login">返回登录页</Link>
    </div></main>;
  }
  if (!session) {
    const next = safeAdminNext((await headers()).get("x-admin-return-path"));
    redirect(`/admin/login?next=${encodeURIComponent(next)}`);
  }
  return (
    <>
      <AdminSessionGuard />
      <AdminTopBar />
      {children}
    </>
  );
}
