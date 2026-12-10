"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { supabase } from "@/lib/admin-supabase";
import { buildDaysFromRange, formatDateKey, formatWeekRange, getWeekdayLabel, parseDateKey } from "@/lib/date";
import { buildSlotSelection } from "@/lib/slot-rules";
import type { RestDayLimitRow, RiderRow, RiderScheduleRow, ScheduleTeamRow, TimeSlotRow } from "@/lib/types";
import styles from "./MobileScheduleAdmin.module.css";

const mobileQuery = "(max-width: 767px)";
const pageSize = 1000;

function subscribe(onChange: () => void) {
  const query = window.matchMedia(mobileQuery);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

export function useMobileAdmin() {
  return useSyncExternalStore(subscribe, () => window.matchMedia(mobileQuery).matches, () => false);
}

type Week = { id: string; name: string; start_date: string; end_date: string; required_slots: number; default_slot_ids: string[] | null };

type WeekData = {
  riders: RiderRow[];
  teams: ScheduleTeamRow[];
  slots: TimeSlotRow[];
  schedules: RiderScheduleRow[];
  restLimits: RestDayLimitRow[];
};

async function readAll<T>(read: (from: number, to: number) => PromiseLike<{
  data: T[] | null;
  error: { message: string } | null;
}>) {
  const rows: T[] = [];
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await read(offset, offset + pageSize - 1);
    if (error) throw new Error(error.message);
    rows.push(...(data ?? []));
    if (!data || data.length < pageSize) return rows;
  }
}

function weekName(week: Week) {
  return week.name.trim() || formatWeekRange(week.start_date, week.end_date);
}

function restDateLabel(date: string) {
  const day = parseDateKey(date);
  return `${day.getMonth() + 1}月${day.getDate()}日 ${getWeekdayLabel(date)}`;
}

export function MobileScheduleLoading({ overview = false }: { overview?: boolean }) {
  return (
    <div className={overview ? "overview-loading" : "loading-spinner"} role="status">
      <div className="spinner" aria-hidden="true" />
      <span>{overview ? "正在加载该排班周的名单" : "加载中..."}</span>
    </div>
  );
}

export default function MobileScheduleAdmin() {
  const [weeks, setWeeks] = useState<Week[] | null>(null);
  const [week, setWeek] = useState<Week | null>(null);
  const [weekData, setWeekData] = useState<WeekData | null>(null);
  const [rider, setRider] = useState<RiderRow | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;

    async function load() {
      try {
        if (!week) {
          const today = formatDateKey(new Date());
          const rows = await readAll<Week>((from, to) => supabase.from("schedule_weeks")
            .select("id,name,start_date,end_date,required_slots,default_slot_ids")
            .gte("start_date", today)
            .order("start_date", { ascending: false }).order("id").range(from, to).abortSignal(signal));
          if (!signal.aborted) setWeeks(rows);
          return;
        }

        const id = week.id;
        const [riders, teams, slots, schedules, restLimits] = await Promise.all([
          readAll<RiderRow>((from, to) => supabase.from("riders").select("*").eq("week_id", id)
            .order("name").order("rider_id").range(from, to).abortSignal(signal)),
          readAll<ScheduleTeamRow>((from, to) => supabase.from("schedule_teams").select("*").eq("week_id", id)
            .order("name").order("id").range(from, to).abortSignal(signal)),
          readAll<TimeSlotRow>((from, to) => supabase.from("time_slots").select("*").eq("week_id", id)
            .order("sort_order").order("id").range(from, to).abortSignal(signal)),
          readAll<RiderScheduleRow>((from, to) => supabase.from("rider_schedules").select("*").eq("week_id", id)
            .order("id").range(from, to).abortSignal(signal)),
          readAll<RestDayLimitRow>((from, to) => supabase.from("rest_day_limits").select("*").eq("week_id", id)
            .order("team_id").order("rest_date").range(from, to).abortSignal(signal)),
        ]);
        if (!signal.aborted) setWeekData({ riders, teams, slots, schedules, restLimits });
      } catch {
        if (!signal.aborted) setError(week ? "名单加载失败，请重试。" : "排班周加载失败，请重试。");
      }
    }

    void load();
    return () => controller.abort();
  }, [week, retry]);

  function openWeek(nextWeek: Week | null) {
    setError("");
    setNotice("");
    setWeekData(null);
    setWeek(nextWeek);
  }

  function refresh() {
    setError("");
    setRetry((value) => value + 1);
  }

  return (
    <main className={styles.page}>
      {week ? (
        <div className={styles.weekHeading}>
          <button className={styles.back} type="button" onClick={() => openWeek(null)}>‹ 排班周</button>
          <h1>{weekName(week)}</h1>
        </div>
      ) : (
        <div className={styles.weekHeading}>
          <h1>排班周</h1>
          <Link className="btn-ghost btn-sm" href="/admin/slot-attendance">时段达成明细</Link>
        </div>
      )}
      {notice && <p className={styles.notice} role="status">{notice}</p>}
      {error ? (
        <div className={styles.card}>
          <p role="alert">{error}</p>
          <button type="button" onClick={refresh}>重试</button>
        </div>
      ) : week ? (
        weekData ? <RiderList data={weekData} onSelect={setRider} /> : <MobileScheduleLoading overview />
      ) : weeks ? (
        weeks.length ? <ul className={styles.weeks}>
          {weeks.map((item) => <li key={item.id}>
            <button type="button" onClick={() => openWeek(item)}>{weekName(item)} <span aria-hidden="true">›</span></button>
          </li>)}
        </ul> : <p>暂无今天或之后开始的排班周</p>
      ) : <MobileScheduleLoading />}
      {week && weekData && rider && (
        <RiderDialog
          week={week}
          rider={rider}
          data={weekData}
          onClose={() => setRider(null)}
          onSaved={(message) => {
            setRider(null);
            setNotice(message);
            setWeekData(null);
            refresh();
          }}
        />
      )}
    </main>
  );
}

function RiderList({ data, onSelect }: { data: WeekData; onSelect: (rider: RiderRow) => void }) {
  // Match the desktop overview: any recorded schedule counts as scheduled.
  const scheduled = new Set(data.schedules.map((entry) => entry.rider_id));
  const teams = new Map(data.teams.map((team) => [team.id, team.name]));

  return [false, true].map((hasSchedule) => {
    const groups = new Map<string, RiderRow[]>();
    for (const rider of data.riders) {
      if (scheduled.has(rider.rider_id) !== hasSchedule) continue;
      const teamId = teams.has(rider.team_id) ? rider.team_id : "";
      const group = groups.get(teamId) ?? [];
      group.push(rider);
      groups.set(teamId, group);
    }

    const count = [...groups.values()].reduce((total, group) => total + group.length, 0);
    return (
      <section key={String(hasSchedule)} className={styles.group} data-scheduled={hasSchedule}>
        <h2>{hasSchedule ? "已排班" : "未排班"} <span>{count} 人</span></h2>
        {count > 0 ? (
          <div className={styles.teamList}>
            {[...teams.keys(), ""].map((teamId) => {
              const group = groups.get(teamId);
              if (!group) return null;
              return (
                <div className={styles.team} key={teamId}>
                  <h3>{teams.get(teamId) ?? "未分组"}</h3>
                  <div className={styles.names}>
                    {group.map((rider) => (
                      <button key={rider.rider_id} type="button" onClick={() => onSelect(rider)}>
                        {rider.name.trim() || rider.rider_id}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        ) : <p className={styles.emptyGroup}>暂无骑手</p>}
      </section>
    );
  });
}

function RiderDialog({ week, rider, data, onClose, onSaved }: {
  week: Week;
  rider: RiderRow;
  data: WeekData;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [pending, setPending] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [error, setError] = useState("");
  const { slots } = data;
  const schedules = data.schedules.filter((entry) => entry.rider_id === rider.rider_id);
  const available = slots.filter((slot) => slot.is_active && slot.is_selectable);
  const [restDate, setRestDate] = useState("");
  const canChooseRest = schedules.length === 0;
  const restDates = [...new Set(schedules
    .filter((entry) => entry.slot_id === null)
    .map((entry) => entry.work_date))].sort();
  const workDates = [...new Set(schedules.filter((entry) => entry.is_selected && entry.slot_id).map((entry) => entry.work_date))].sort();
  const [selected, setSelected] = useState(() => buildSlotSelection(
    slots, week.required_slots,
    schedules.flatMap((entry) => entry.work_date === workDates[0] && entry.is_selected && entry.slot_id ? [entry.slot_id] : []),
    week.default_slot_ids ?? [],
  ));
  const canCancel = schedules.length > 0 || Boolean(rider.preference_submitted_at || rider.rest_preference_mode);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  async function submit(clear: boolean) {
    setPending(true);
    setError("");
    try {
      if (!clear && restDate) {
        const { data, error } = await supabase.rpc("submit_specified_schedule", {
          p_week_id: week.id,
          p_rider_id: rider.rider_id,
          p_rest_date: restDate,
          p_slot_ids: selected,
        });
        if (error || !data?.success) throw new Error(error?.message ?? data?.message ?? "保存排班失败，请重试。");
        onSaved(`已保存排班，排休 ${restDateLabel(restDate)}。`);
        return;
      }

      const target = { p_week_id: week.id, p_rider_ids: [rider.rider_id] };
      const { data, error } = clear
        ? await supabase.rpc("bulk_clear_rider_schedules", target)
        : await supabase.rpc("bulk_apply_slot", { ...target, p_slot_ids: selected });
      if (error || !data?.success) throw new Error(error?.message ?? data?.message ?? "操作失败，请重试。");
      onSaved(clear ? "已取消该骑手本周的排班。" : data.processed === 0 ? "该骑手本周没有可套用时段的出勤日。" : "已保存出勤时段。");
    } catch (error) {
      setError(error instanceof Error ? error.message : "操作失败，请重试。");
      setPending(false);
    }
  }

  return (
    <dialog ref={dialog} className={styles.dialog} aria-labelledby="mobile-rider-title" onCancel={(event) => {
      event.preventDefault();
      if (!pending) onClose();
    }}>
      <header className={styles.dialogHeading}>
        <h2 id="mobile-rider-title">{rider.name.trim() || rider.rider_id}</h2>
        <button type="button" disabled={pending} onClick={onClose}>关闭</button>
      </header>
      <div className={styles.dialogBody}>
        {confirmClear ? <p>取消后会清空该骑手本周的出勤、排休和提交状态。</p> : (
          <>
            <div className={styles.slotsHeading}>
              <h3>统一出勤时段</h3>
              <span aria-label={`已选 ${selected.length} 个，需选 ${week.required_slots} 个`}>{selected.length}/{week.required_slots}</span>
            </div>
            <p>应用到本周非休息日</p>
            <div className={styles.slots}>
              {available.map((slot) => {
                const checked = selected.includes(slot.id);
                return (
                  <button key={slot.id} type="button" aria-pressed={checked}
                    disabled={pending || slot.is_required || (!checked && selected.length >= week.required_slots)}
                    onClick={() => setSelected((current) => checked ? current.filter((id) => id !== slot.id) : [...current, slot.id])}>
                    <strong>{slot.name}{slot.is_required ? " · 必选" : ""}</strong>
                    <span>{slot.start_time.slice(0, 5)}–{slot.end_time.slice(0, 5)}</span>
                  </button>
                );
              })}
            </div>
            {available.length === 0 && <p>本周暂无可选时段。</p>}
            <RestDateOptions
              week={week}
              teamId={rider.team_id}
              data={data}
              selectedDate={restDate}
              restDates={restDates}
              readOnly={!canChooseRest}
              pending={pending}
              onSelect={(date) => {
                setRestDate(restDate === date ? "" : date);
                setError("");
              }}
            />
          </>
        )}
      </div>
      <footer className={styles.dialogFooter}>
        {pending && <p role="status">正在处理…</p>}
        {error && <p role="alert">{error}</p>}
        <div className={styles.actions}>
          {confirmClear ? (
            <>
              <button type="button" disabled={pending} onClick={() => { setConfirmClear(false); setError(""); }}>返回</button>
              <button type="button" className={styles.danger} disabled={pending} onClick={() => void submit(true)}>确认取消排班</button>
            </>
          ) : (
            <>
              {canCancel && <button type="button" className={styles.danger} disabled={pending}
                onClick={() => { setConfirmClear(true); setError(""); }}>取消排班</button>}
              <button type="button" className={styles.primary}
                disabled={pending || selected.length !== week.required_slots || (!restDate && selected.length === 0)}
                onClick={() => void submit(false)}>{restDate ? "保存排班" : "保存出勤时段"}</button>
            </>
          )}
        </div>
      </footer>
    </dialog>
  );
}

function RestDateOptions({ week, teamId, data, selectedDate, restDates, readOnly, pending, onSelect }: {
  week: Week;
  teamId: string;
  data: WeekData;
  selectedDate: string;
  restDates: string[];
  readOnly: boolean;
  pending: boolean;
  onSelect: (date: string) => void;
}) {
  const teamRiderIds = new Set(data.riders.filter((rider) => rider.team_id === teamId).map((rider) => rider.rider_id));
  const limits = new Map(data.restLimits.filter((limit) => limit.team_id === teamId)
    .map((limit) => [limit.rest_date, limit.max_slots]));
  const usedByDate = new Map<string, number>();
  for (const entry of data.schedules) {
    if (entry.slot_id === null && teamRiderIds.has(entry.rider_id)) {
      usedByDate.set(entry.work_date, (usedByDate.get(entry.work_date) ?? 0) + 1);
    }
  }

  return (
    <section className={styles.restPick} aria-labelledby="mobile-rest-heading">
      <h3 id="mobile-rest-heading">{readOnly ? "排休日期" : "指定排休日期"}</h3>
      <div className={styles.restOptions}>
        {buildDaysFromRange(week.start_date, week.end_date).map((day) => {
          const limit = limits.get(day.key) ?? (day.isWeekend ? 2 : 5);
          const remaining = Math.max(0, limit - (usedByDate.get(day.key) ?? 0));
          const isRestDay = restDates.includes(day.key);
          const dayDetails = <>
            <span>{day.weekdayLabel}</span>
            <strong>{day.shortDate}</strong>
            {isRestDay && <strong>排休</strong>}
            <small>{remaining === 0 ? "名额已满" : `剩余 ${remaining}`}</small>
          </>;
          if (readOnly) {
            return <div key={day.key} className={styles.restCard} data-rest-day={isRestDay}>{dayDetails}</div>;
          }
          return (
            <button key={day.key} type="button" disabled={pending || remaining === 0}
              aria-pressed={selectedDate === day.key} onClick={() => onSelect(day.key)}>
              {dayDetails}
            </button>
          );
        })}
      </div>
    </section>
  );
}
