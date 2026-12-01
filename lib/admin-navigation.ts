export function safeAdminNext(value: unknown): string {
  if (typeof value !== "string" || /[\\\s\u0000-\u001f\u007f]/.test(value)) return "/admin";
  try {
    const url = new URL(value, "https://offplan.invalid");
    if (url.origin !== "https://offplan.invalid" || !value.startsWith("/admin")) return "/admin";
    if (url.pathname !== "/admin" && !url.pathname.startsWith("/admin/")) return "/admin";
    if (/^\/admin\/login(?:\/|$)/.test(url.pathname)) return "/admin";
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return "/admin";
  }
}

export function adminLoginUrl(): string {
  return `/admin/login?next=${encodeURIComponent(safeAdminNext(window.location.pathname + window.location.search))}`;
}
