"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { adminLoginUrl } from "@/lib/admin-navigation";

export default function AdminSessionGuard() {
  const pathname = usePathname();

  useEffect(() => {
    const controller = new AbortController();
    async function check() {
      if (document.visibilityState === "hidden") return;
      try {
        const response = await fetch("/api/admin/auth/session", { cache: "no-store", signal: controller.signal });
        if (response.status === 401) window.location.replace(adminLoginUrl());
      } catch { /* API requests still enforce the session while offline. */ }
    }
    void check();
    const timer = window.setInterval(() => void check(), 60_000);
    window.addEventListener("focus", check);
    window.addEventListener("pageshow", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener("focus", check);
      window.removeEventListener("pageshow", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [pathname]);

  return null;
}
