"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { supabase } from "@/lib/admin-supabase";
import { SLOT_END_TIME_PATTERN, SLOT_START_TIME_PATTERN, slotTimeKey } from "@/lib/slot-attendance";
import type { SlotAttendanceRule, SlotAttendanceStandardRow } from "@/lib/types";
import styles from "./page.module.css";

type RuleDraft = Omit<SlotAttendanceRule, "minimumMinutes" | "minimumOrders"> & {
  key: number;
  minimumMinutes: string;
  minimumOrders: string;
};

type StandardDraft = { id?: string; name: string; rules: RuleDraft[] };

const blankRule: RuleDraft = { key: 0, name: "", startTime: "", endTime: "", minimumMinutes: "", minimumOrders: "" };

export default function SlotAttendancePage() {
  const [standards, setStandards] = useState<SlotAttendanceStandardRow[] | null>(null);
  const [draft, setDraft] = useState<StandardDraft | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function loadStandards() {
    setError("");
    const result = await supabase.from("slot_attendance_standards").select("id,name,rules").order("name").order("id");
    if (result.error) setError(`时段达成明细加载失败：${result.error.message}`);
    else setStandards(result.data);
  }

  useEffect(() => { void loadStandards(); }, []);

  function edit(standard?: SlotAttendanceStandardRow) {
    setError("");
    setNotice("");
    setDraft(standard ? {
      id: standard.id,
      name: standard.name,
      rules: standard.rules.map((rule, key) => ({
        ...rule,
        key,
        minimumMinutes: String(rule.minimumMinutes),
        minimumOrders: String(rule.minimumOrders),
      })),
    } : { name: "", rules: [blankRule] });
  }

  function editRule(key: number, field: Exclude<keyof RuleDraft, "key">, value: string) {
    setDraft((current) => current && {
      ...current,
      rules: current.rules.map((rule) => rule.key === key ? { ...rule, [field]: value } : rule),
    });
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || pending) return;
    const name = draft.name.trim();
    const rules: SlotAttendanceRule[] = draft.rules.map((rule) => ({
      name: rule.name.trim(), startTime: rule.startTime, endTime: rule.endTime,
      minimumMinutes: Number(rule.minimumMinutes), minimumOrders: Number(rule.minimumOrders),
    }));
    if (!name || rules.some((rule) => !rule.name)) {
      setError("请填写标准名称和各时段的名称。");
      return;
    }
    if (new Set(rules.map((rule) => slotTimeKey(rule.startTime, rule.endTime))).size !== rules.length) {
      setError("同一套标准里，起止时间相同的时段只能填写一次。");
      return;
    }

    setPending(true);
    setError("");
    const table = supabase.from("slot_attendance_standards");
    const request = draft.id ? table.update({ name, rules }).eq("id", draft.id) : table.insert({ name, rules });
    const result = await request.select("id,name,rules").single();
    setPending(false);
    if (result.error) {
      setError(`保存失败：${result.error.message}`);
      return;
    }
    const saved: SlotAttendanceStandardRow = result.data;
    setStandards((current) => [...(current ?? []).filter((item) => item.id !== saved.id), saved]
      .sort((a, b) => a.name.localeCompare(b.name, "zh-CN")));
    setDraft(null);
    setNotice("标准已保存。");
  }

  async function remove(standard: SlotAttendanceStandardRow) {
    if (pending || !window.confirm(`删除「${standard.name}」？已使用该标准的排班周会保留当时的要求。`)) return;
    setPending(true);
    setError("");
    setNotice("");
    const result = await supabase.from("slot_attendance_standards").delete().eq("id", standard.id);
    setPending(false);
    if (result.error) setError(`删除失败：${result.error.message}`);
    else {
      setStandards((current) => current?.filter((item) => item.id !== standard.id) ?? []);
      setNotice("标准已删除。");
    }
  }

  return (
    <main className={`page-container admin-page ${styles.page}`}>
      <header className="page-header">
        <div className="page-header-back-row">
          <Link href="/admin" className="btn-ghost btn-sm">← 排班周</Link>
          <h1>时段达成明细</h1>
        </div>
      </header>
      {error && <p className={styles.error} role="alert">{error}</p>}
      {notice && <p className={styles.notice} role="status">{notice}</p>}
      {draft ? (
        <form className="admin-section" onSubmit={(event) => void save(event)}>
          <fieldset className={styles.editor} disabled={pending}>
            <legend>{draft.id ? "编辑标准" : "新增标准"}</legend>
            <label className="config-field">
              <span>标准名称</span>
              <input className="clean-input" required value={draft.name}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
            </label>
            <div className={styles.rows}>
              {draft.rules.map((rule, index) => (
                <div className={styles.rule} key={rule.key} role="group" aria-label={`第 ${index + 1} 个时段`}>
                  <label>时段名称<input className="clean-input" required value={rule.name}
                    onChange={(event) => editRule(rule.key, "name", event.target.value)} /></label>
                  <label>开始时间<input className="clean-input" required placeholder="07:00"
                    pattern={SLOT_START_TIME_PATTERN} value={rule.startTime}
                    onChange={(event) => editRule(rule.key, "startTime", event.target.value)} /></label>
                  <label>结束时间<input className="clean-input" required placeholder="24:00"
                    pattern={SLOT_END_TIME_PATTERN} value={rule.endTime}
                    onChange={(event) => editRule(rule.key, "endTime", event.target.value)} /></label>
                  <label>在线分钟<input className="clean-input" type="number" min={0} max={1440} required value={rule.minimumMinutes}
                    onChange={(event) => editRule(rule.key, "minimumMinutes", event.target.value)} /></label>
                  <label>最低单量<input className="clean-input" type="number" min={0} max={2147483647} required value={rule.minimumOrders}
                    onChange={(event) => editRule(rule.key, "minimumOrders", event.target.value)} /></label>
                  <button className="btn-ghost btn-sm btn-danger" type="button" disabled={draft.rules.length === 1}
                    aria-label={`移除第 ${index + 1} 个时段`}
                    onClick={() => setDraft({ ...draft, rules: draft.rules.filter((item) => item.key !== rule.key) })}>移除</button>
                </div>
              ))}
            </div>
            <button className="btn-secondary btn-sm" type="button" onClick={() => setDraft({
              ...draft, rules: [...draft.rules, { ...blankRule, key: Math.max(...draft.rules.map((rule) => rule.key)) + 1 }],
            })}>新增时段</button>
            <div className={styles.actions}>
              <button className="btn-ghost" type="button" onClick={() => { setDraft(null); setError(""); }}>取消</button>
              <button className="btn-primary" type="submit">{pending ? "保存中…" : "保存标准"}</button>
            </div>
          </fieldset>
        </form>
      ) : (
        <section className="admin-section">
          <div className="section-header">
            <h2>达标标准</h2>
            <button className="btn-primary btn-sm" type="button" disabled={pending || !standards} onClick={() => edit()}>新增标准</button>
          </div>
          {standards === null ? (
            error ? <button className="btn-ghost" type="button" onClick={() => void loadStandards()}>重新加载</button>
              : <p className={styles.statusText} role="status">标准加载中…</p>
          ) : standards.length === 0 ? <p className={styles.statusText}>暂无达标标准。</p> : (
            <ul className={styles.standards}>
              {standards.map((standard) => (
                <li key={standard.id}>
                  <div><strong>{standard.name}</strong><span>{standard.rules.length} 个时段</span></div>
                  <div className={styles.actions}>
                    <button className="btn-secondary btn-sm" type="button" disabled={pending} onClick={() => edit(standard)}>编辑</button>
                    <button className="btn-ghost btn-sm btn-danger" type="button" disabled={pending}
                      onClick={() => void remove(standard)}>删除</button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </main>
  );
}
