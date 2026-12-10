"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import ScheduleAnnouncementDemo from "./ScheduleAnnouncementDemo";
import styles from "./AdminTopBar.module.css";

const announcement = {
  id: "2026-12-08-mobile-scheduling",
  date: "2026-12-08",
  title: "优化 admin 管理端移动端网页样式",
};
const readAnnouncementKey = "offplan-admin-read-announcement";

export default function AdminTopBar() {
  const pathname = usePathname();
  const announcementDialog = useRef<HTMLDialogElement>(null);
  const logoutDialog = useRef<HTMLDialogElement>(null);
  const [unread, setUnread] = useState(false);
  const [announcementOpen, setAnnouncementOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState(false);

  useEffect(() => {
    try {
      setUnread(localStorage.getItem(readAnnouncementKey) !== announcement.id);
    } catch {
      setUnread(true);
    }

    const mobile = window.matchMedia("(max-width: 767px)");
    function closeOnMobile(event: MediaQueryListEvent) {
      if (!event.matches) return;
      announcementDialog.current?.close();
      logoutDialog.current?.close();
    }
    mobile.addEventListener("change", closeOnMobile);
    return () => mobile.removeEventListener("change", closeOnMobile);
  }, []);

  function openAnnouncement() {
    announcementDialog.current?.showModal();
    setAnnouncementOpen(true);
    setUnread(false);
    try {
      localStorage.setItem(readAnnouncementKey, announcement.id);
    } catch {
      // The current page still reflects the read state if storage is unavailable.
    }
  }

  function openLogout() {
    setLogoutError(false);
    logoutDialog.current?.showModal();
  }

  async function handleLogout() {
    setLoggingOut(true);
    setLogoutError(false);
    try {
      const response = await fetch("/api/admin/auth/logout", { method: "POST" });
      if (!response.ok) throw new Error();
      window.location.replace("/admin/login");
    } catch {
      setLogoutError(true);
      setLoggingOut(false);
    }
  }

  return (
    <header className={styles.header}>
      <div className={styles.bar}>
        <span className={styles.brand}>offplan</span>
        <nav className={styles.nav} aria-label="后台导航">
          <Link className={styles.navLink} href="/admin" aria-current={pathname === "/admin" ? "page" : undefined}>
            排班周
          </Link>
          <Link
            className={styles.navLink}
            href="/admin/contract-end"
            aria-current={pathname === "/admin/contract-end" ? "page" : undefined}
          >
            断签统计
          </Link>
          <Link
            className={styles.navLink}
            href="/admin/feedback"
            aria-current={pathname === "/admin/feedback" ? "page" : undefined}
          >
            骑手反馈
          </Link>
          <Link className={styles.navLink} href="/admin/slot-attendance"
            aria-current={pathname === "/admin/slot-attendance" ? "page" : undefined}>
            时段达成明细
          </Link>
        </nav>
        <div className={styles.actions}>
          <button className={`${styles.action} ${styles.bellButton}`} type="button" aria-haspopup="dialog"
            aria-label={unread ? "更新公告，有未读更新" : "更新公告"} title="更新公告" onClick={openAnnouncement}>
            <svg className={styles.bell} width="16" height="16" viewBox="0 0 24 24" fill="none"
              stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4" />
            </svg>
            {unread && <span className={styles.unread} aria-hidden="true" />}
          </button>
          <button className={styles.action} type="button" aria-haspopup="dialog" disabled={loggingOut} onClick={openLogout}>
            退出
          </button>
        </div>
      </div>

      <dialog className={styles.dialog} ref={announcementDialog} aria-labelledby="admin-announcement-title"
        aria-describedby="admin-announcement-description"
        onClose={() => setAnnouncementOpen(false)}>
        <div className={styles.dialogHeading}>
          <h2 id="admin-announcement-title">{announcement.title}</h2>
          <button className={styles.action} type="button" onClick={() => announcementDialog.current?.close()}>关闭</button>
        </div>
        <article>
          <time className={styles.date} dateTime={announcement.date}>{announcement.date}</time>
          <p id="admin-announcement-description">使用手机端登录管理后台可以快速预览已排班和未排班人员，排班/取消排班等可由骑士长快速操作。</p>
          {announcementOpen && <ScheduleAnnouncementDemo />}
        </article>
      </dialog>

      <dialog className={`${styles.dialog} ${styles.confirm}`} ref={logoutDialog}
        aria-labelledby="admin-logout-title" aria-describedby="admin-logout-description"
        onCancel={(event) => { if (loggingOut) event.preventDefault(); }}>
        <h2 id="admin-logout-title">确认退出？</h2>
        <p id="admin-logout-description">退出后需要重新登录后台。</p>
        {logoutError && <p className={styles.error} role="alert">退出失败，请稍后重试。</p>}
        <div className={styles.confirmActions}>
          <button className={styles.secondary} type="button" disabled={loggingOut} onClick={() => logoutDialog.current?.close()}>
            取消
          </button>
          <button className={styles.primary} type="button" disabled={loggingOut} onClick={handleLogout}>
            {loggingOut ? "退出中…" : "确认退出"}
          </button>
        </div>
      </dialog>
    </header>
  );
}
