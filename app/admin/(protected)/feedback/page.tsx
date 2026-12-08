"use client";

import { useEffect, useState } from "react";
import { supabase } from "@/lib/admin-supabase";
import styles from "./page.module.css";

const PAGE_SIZE = 20;
const SCORES = [1, 2, 3, 4, 5];
const dateFormat = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  dateStyle: "medium",
  timeStyle: "short",
});

type RatingColumn = "income_satisfaction" | "management_satisfaction";
type FeedbackRow = Record<RatingColumn, number> & {
  id: string;
  city: string;
  other_feedback: string | null;
  rider_name: string | null;
  created_at: string;
};

async function averageRating(column: RatingColumn, signal: AbortSignal) {
  const counts = await Promise.all(SCORES.map(async (score) => {
    const { count, error } = await supabase
      .from("rider_feedback")
      .select("id", { count: "exact", head: true })
      .eq(column, score)
      .abortSignal(signal);
    if (error || count === null) throw new Error("读取评分失败");
    return { score, count };
  }));

  const total = counts.reduce((sum, { count }) => sum + count, 0);
  if (total === 0) return "—";
  return (counts.reduce((sum, { score, count }) => sum + score * count, 0) / total).toFixed(2);
}

export default function AdminFeedbackPage() {
  const [page, setPage] = useState(0);
  const [reload, setReload] = useState(0);
  const [summary, setSummary] = useState<{ income: string; management: string } | "error" | null>(null);
  const [details, setDetails] = useState<{ rows: FeedbackRow[]; total: number } | "error" | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    Promise.all([averageRating("income_satisfaction", signal), averageRating("management_satisfaction", signal)])
      .then(([income, management]) => {
        if (!signal.aborted) setSummary({ income, management });
      })
      .catch(() => {
        if (!signal.aborted) setSummary("error");
      });
    return () => controller.abort();
  }, [reload]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function loadDetails() {
      const start = page * PAGE_SIZE;
      try {
        const { data, count, error } = await supabase
          .from("rider_feedback")
          .select("id, city, income_satisfaction, management_satisfaction, other_feedback, rider_name, created_at", { count: "exact" })
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .range(start, start + PAGE_SIZE - 1)
          .abortSignal(signal);
        if (error || count === null) throw new Error("读取反馈失败");
        if (!signal.aborted) setDetails({ rows: data, total: count });
      } catch {
        if (!signal.aborted) setDetails("error");
      }
    }
    void loadDetails();
    return () => controller.abort();
  }, [page, reload]);

  function changePage(nextPage: number) {
    setDetails(null);
    setPage(nextPage);
  }

  function retry() {
    setPage(0);
    setSummary(null);
    setDetails(null);
    setReload((value) => value + 1);
  }

  return (
    <main className={styles.page}>
      <h1>骑手反馈</h1>
      <section aria-label="满意度评分">
        {summary === "error" ? <p role="alert">满意度评分加载失败。</p> : (
          <dl className={styles.summary} aria-busy={!summary}>
            <div>
              <dt>收益满意度均分</dt>
              <dd>{summary?.income ?? "加载中…"}{summary && summary.income !== "—" && <small> / 5</small>}</dd>
            </div>
            <div>
              <dt>管理满意度均分</dt>
              <dd>{summary?.management ?? "加载中…"}{summary && summary.management !== "—" && <small> / 5</small>}</dd>
            </div>
          </dl>
        )}
      </section>
      <section className={styles.details} aria-labelledby="feedback-details-heading" aria-busy={details === null}>
        <div className={styles.detailsHeading}>
          <h2 id="feedback-details-heading">反馈明细</h2>
          {details && details !== "error" && <span>共 {details.total} 条</span>}
        </div>
        {details === null && <p role="status">正在加载反馈…</p>}
        {details === "error" && <p role="alert">反馈明细加载失败。</p>}
        {details && details !== "error" && (details.rows.length === 0 ? <p>暂无反馈。</p> : (
          <>
            <div className={styles.tableWrap}>
              <table className={styles.table} aria-labelledby="feedback-details-heading">
                <thead>
                  <tr>
                    <th scope="col">提交时间</th>
                    <th scope="col">城市</th>
                    <th scope="col">骑手</th>
                    <th scope="col">收益评分</th>
                    <th scope="col">管理评分</th>
                    <th scope="col">留言</th>
                  </tr>
                </thead>
                <tbody>
                  {details.rows.map((row) => (
                    <tr key={row.id}>
                      <td><time dateTime={row.created_at}>{dateFormat.format(new Date(row.created_at))}</time></td>
                      <td>{row.city}</td>
                      <td>{row.rider_name || "匿名"}</td>
                      <td>{row.income_satisfaction} / 5</td>
                      <td>{row.management_satisfaction} / 5</td>
                      <td>{row.other_feedback || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {details.total > PAGE_SIZE && (
              <div className={styles.pagination}>
                <button type="button" onClick={() => changePage(page - 1)} disabled={page === 0}>上一页</button>
                <span>第 {page + 1} / {Math.ceil(details.total / PAGE_SIZE)} 页</span>
                <button type="button" onClick={() => changePage(page + 1)} disabled={(page + 1) * PAGE_SIZE >= details.total}>下一页</button>
              </div>
            )}
          </>
        ))}
      </section>
      {(summary === "error" || details === "error") && (
        <button className={styles.retry} type="button" onClick={retry}>重新加载</button>
      )}
    </main>
  );
}
