"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { buildDaysFromRange, formatWeekRange } from "@/lib/date";
import { supabase } from "@/lib/supabase";
import { indexSlotAttendanceRules, slotTimeKey } from "@/lib/slot-attendance";
import { buildSlotSelection } from "@/lib/slot-rules";
import { compareSlotsByStartTime } from "@/lib/slot-order";
import type { RiderRow, RiderScheduleRow, ScheduleWeekRow, SlotAttendanceRule, TimeSlotRow } from "@/lib/types";

const STORAGE_KEY = "offplan.employeeInfo";
const CACHE_DURATION_MS = 24 * 60 * 60 * 1000;
const DEFAULT_WEEKDAY_LIMIT = 5;
const DEFAULT_WEEKEND_LIMIT = 2;
const SHOW_REST_MODE_CHOICE = false;

type RpcResult = {
  success?: boolean;
  message?: string;
  fullSlotId?: string;
};

type SubmittedDay = {
  key: string;
  label: string;
  rest: boolean;
  slotIds: string[];
};

function slotHoursLabel(slot: TimeSlotRow) {
  return `${slot.start_time.slice(0, 5)}–${slot.end_time.slice(0, 5)}`;
}

function AttendanceThresholds({ rule }: { rule: SlotAttendanceRule }) {
  return (
    <span className="slot-attendance-thresholds">
      <span className="slot-attendance-metric"><span>在线时间</span><b>大于 {rule.minimumMinutes} 分钟</b></span>
      <span className="slot-attendance-metric"><span>单量</span><b>大于 {rule.minimumOrders} 单</b></span>
    </span>
  );
}

function AttendanceNotice() {
  return <p className="attendance-notice"><strong>当天所排出勤时段需全部达标，否则将影响你后续参加小队！</strong></p>;
}

function ScheduleConfirmation({ mode, restDate, slots, showAttendanceNotice, submitting, onCancel, onConfirm }: {
  mode: "random" | "specified" | "work_only";
  restDate: string | null;
  slots: TimeSlotRow[];
  showAttendanceNotice: boolean;
  submitting: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  return (
    <dialog className="confirm-card employee-confirm-card" ref={dialogRef} aria-labelledby="employee-confirm-title"
      onCancel={(event) => { event.preventDefault(); if (!submitting) onCancel(); }}>
      <header className="employee-confirm-header">
        <h3 id="employee-confirm-title">{mode === "work_only" ? "是否仅提交出勤时段，将不安排排休？" : mode === "random" ? "确认选择随机排休？" : "确认提交排班？"}</h3>
      </header>
      <div className="employee-confirm-body" tabIndex={0}>
        <div className="employee-confirm-rest">
          <span>休息日期</span>
          <strong>{mode === "random" ? "由管理员安排" : mode === "work_only" ? "不安排排休" : restDate ?? "已选择"}</strong>
        </div>
        <h4>{slots.length > 0 ? "出勤时段" : "无出勤时段"}</h4>
        {showAttendanceNotice && <AttendanceNotice />}
        {slots.length > 0 && (
          <ul className="employee-confirm-slots">
            {slots.map((slot) => (
              <li key={slot.id}>
                <strong>{slot.name}</strong>
                <span className="slot-hours">{slotHoursLabel(slot)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="confirm-actions">
        <button className="btn-secondary" type="button" onClick={onCancel} disabled={submitting} autoFocus>返回修改</button>
        <button className="btn-primary" type="button" onClick={onConfirm} disabled={submitting}>
          {submitting ? "提交中..." : "确定提交"}
        </button>
      </div>
    </dialog>
  );
}

function SubmittedSlotList({ slotIds, slotMap, rules }: {
  slotIds: string[];
  slotMap: Record<string, TimeSlotRow>;
  rules: ReadonlyMap<string, SlotAttendanceRule>;
}) {
  return (
    <ul className="submitted-slot-list">
      {slotIds.map((id) => {
        const slot = slotMap[id];
        const rule = slot && rules.get(slotTimeKey(slot.start_time, slot.end_time));
        return (
          <li key={id}>
            <div className="submitted-slot-heading">
              <strong>{slot?.name ?? "未知时段"}</strong>
              {slot && <span className="slot-hours">{slotHoursLabel(slot)}</span>}
            </div>
            {rule && <AttendanceThresholds rule={rule} />}
          </li>
        );
      })}
    </ul>
  );
}

function SubmittedScheduleSummary({ days, uniformSlotIds, slotMap, rules, showAttendanceNotice, workOnly }: {
  days: SubmittedDay[];
  uniformSlotIds: string[] | null;
  slotMap: Record<string, TimeSlotRow>;
  rules: ReadonlyMap<string, SlotAttendanceRule>;
  showAttendanceNotice: boolean;
  workOnly: boolean;
}) {
  const restDays = days.filter((day) => day.rest);
  const hasWorkSlots = days.some((day) => !day.rest && day.slotIds.length > 0);

  return (
    <div className="submitted-schedule-details">
      <div className="submitted-rest-day">
        <span>休息日期</span>
        <strong>{restDays.length > 0 ? restDays.map((day) => day.label).join("、") : workOnly ? "不安排排休" : "待管理员安排"}</strong>
      </div>
      <section className="submitted-attendance" aria-label="出勤时段">
        <h3>出勤时段</h3>
        {showAttendanceNotice && <AttendanceNotice />}
        {!hasWorkSlots ? <p className="submitted-empty">暂无出勤安排</p> : uniformSlotIds ? (
          <SubmittedSlotList slotIds={uniformSlotIds} slotMap={slotMap} rules={rules} />
        ) : (
          <div className="submitted-day-list">
            {days.filter((day) => !day.rest).map((day) => (
              <section className="submitted-day" key={day.key}>
                <h4>{day.label}</h4>
                {day.slotIds.length > 0 ? <SubmittedSlotList slotIds={day.slotIds} slotMap={slotMap} rules={rules} />
                  : <p className="submitted-empty">未安排</p>}
              </section>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

function isNetworkFailure(message: string, status?: number) {
  return status === 0 || /failed to fetch|fetch failed|load failed|network ?error|network request failed/i.test(message);
}

function getWeekLoadCode(stage: "W" | "S" | "L", message: string, status?: number, serviceCode?: string) {
  const reason = isNetworkFailure(message, status) ? "NET" : status && status > 0 ? `HTTP${status}` : "ERR";
  const detail = reason.startsWith("HTTP") && serviceCode && /^[a-z0-9]+$/i.test(serviceCode)
    ? `-${serviceCode.toUpperCase()}`
    : "";
  return `E-${stage}-${reason}${detail}-P`;
}

function RongbaoAd() {
  return (
    <a
      className="rongbao-ad"
      href="https://rongbao.yick.cc"
      target="_blank"
      rel="noreferrer"
      aria-label="了解茸宝宠物健康服务"
    >
      <span className="rongbao-ad-badge">推荐应用</span>
      <div className="rongbao-ad-mark">
        <img src="https://rongbao.yick.cc/rongbao.png" alt="茸宝" loading="lazy" />
      </div>
      <div className="rongbao-ad-copy">
        <span className="rongbao-ad-label">宠物健康管理</span>
        <strong>茸宝 · 更专业的宠物 AI 伴侣</strong>
        <p>健康咨询 · 营养建议 · 行为分析</p>
      </div>
      <span className="rongbao-ad-arrow" aria-hidden="true">›</span>
    </a>
  );
}

function getDefaultLimit(date: string) {
  const day = new Date(`${date}T00:00:00`).getDay();
  return day === 0 || day === 6 ? DEFAULT_WEEKEND_LIMIT : DEFAULT_WEEKDAY_LIMIT;
}

async function loadTeamRestAvailability(weekId: string, teamId: string) {
  const [limitsRes, teamRidersRes, teamRes] = await Promise.all([
    supabase.from("rest_day_limits").select("rest_date,max_slots").eq("week_id", weekId).eq("team_id", teamId),
    supabase.from("riders").select("rider_id").eq("week_id", weekId).eq("team_id", teamId),
    supabase.from("schedule_teams").select("name").eq("id", teamId).maybeSingle(),
  ]);
  const riderIds = (teamRidersRes.data ?? []).map((row) => row.rider_id);
  const restCountsRes = riderIds.length > 0
    ? await supabase
      .from("rider_schedules")
      .select("work_date")
      .eq("week_id", weekId)
      .in("rider_id", riderIds)
      .is("slot_id", null)
    : { data: [] as { work_date: string }[] };

  const limits = (limitsRes.data ?? []).reduce<Record<string, number>>((acc, row) => {
    acc[row.rest_date] = row.max_slots;
    return acc;
  }, {});
  const counts: Record<string, number> = {};
  for (const row of restCountsRes.data ?? []) {
    counts[row.work_date] = (counts[row.work_date] ?? 0) + 1;
  }

  return { limits, counts, teamName: teamRes.data?.name ?? "" };
}

export default function WeekSchedulePage() {
  const params = useParams();
  const weekId = params.id as string;

  const [week, setWeek] = useState<ScheduleWeekRow | null>(null);
  const [weekLoading, setWeekLoading] = useState(true);
  const [weekLoadCode, setWeekLoadCode] = useState<string | null>(null);
  const [rider, setRider] = useState<RiderRow | null>(null);
  const [draftName, setDraftName] = useState("");
  const [allSlots, setAllSlots] = useState<TimeSlotRow[]>([]);
  const [slotCounts, setSlotCounts] = useState<Record<string, number> | "error" | null>(null);
  const [schedules, setSchedules] = useState<RiderScheduleRow[]>([]);
  const [limits, setLimits] = useState<Record<string, number>>({});
  const [allRestCounts, setAllRestCounts] = useState<Record<string, number>>({});
  const [teamName, setTeamName] = useState("");
  const [submittingKey, setSubmittingKey] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [showNameGate, setShowNameGate] = useState(false);
  const [draftMode, setDraftMode] = useState<"random" | "specified" | null>(null);
  const [confirmationMode, setConfirmationMode] = useState<"random" | "specified" | "work_only" | null>(null);
  const [selectedRestDate, setSelectedRestDate] = useState("");
  const [uniformSlotIds, setUniformSlotIds] = useState<string[]>([]);
  const [schedulesLoaded, setSchedulesLoaded] = useState(false);
  const [initializedRiderId, setInitializedRiderId] = useState<string | null>(null);
  const previousPreferenceMode = useRef<RiderRow["rest_preference_mode"]>(null);

  const selectableSlots = useMemo(
    () => allSlots.filter((slot) => slot.is_selectable && slot.is_active).sort(compareSlotsByStartTime),
    [allSlots],
  );
  const attendanceRules = useMemo(
    () => indexSlotAttendanceRules(week?.slot_attendance_standard?.rules),
    [week?.slot_attendance_standard],
  );
  const requiredSlots = week?.required_slots ?? 1;
  const hasLimitedSlots = selectableSlots.some((slot) => slot.selection_limit != null);
  const slotCountsReady = !hasLimitedSlots || (slotCounts !== null && slotCounts !== "error");
  const fullSlotIds = useMemo(() => {
    if (!slotCounts || slotCounts === "error") return new Set<string>();
    return new Set(selectableSlots
      .filter((slot) => slot.selection_limit != null && (slotCounts[slot.id] ?? 0) >= slot.selection_limit)
      .map((slot) => slot.id));
  }, [selectableSlots, slotCounts]);
  const hasFullSelection = uniformSlotIds.some((id) => fullSlotIds.has(id));
  const mandatorySlotIds = useMemo(
    () => selectableSlots.filter((slot) => slot.is_required).map((slot) => slot.id),
    [selectableSlots],
  );
  const hasValidSlotSelection = slotCountsReady && uniformSlotIds.length === requiredSlots
    && !hasFullSelection
    && mandatorySlotIds.every((id) => uniformSlotIds.includes(id));
  const weekDays = useMemo(
    () => week ? buildDaysFromRange(week.start_date, week.end_date) : [],
    [week],
  );
  const existingRestDate = useMemo(
    () => schedules.find((entry) => entry.slot_id === null)?.work_date ?? "",
    [schedules],
  );
  const slotMap = useMemo(
    () => Object.fromEntries(allSlots.map((slot) => [slot.id, slot])),
    [allSlots],
  );
  const submittedDays = useMemo<SubmittedDay[]>(() => weekDays.map((day) => {
    const daySchedules = schedules.filter((entry) => entry.work_date === day.key);
    const slotIds = [...new Set(daySchedules
      .filter((entry) => entry.slot_id !== null && entry.is_selected === true)
      .map((entry) => entry.slot_id!))]
      .sort((a, b) => compareSlotsByStartTime(slotMap[a], slotMap[b]));
    return {
      key: day.key,
      label: `${day.weekdayLabel} · ${day.shortDate}`,
      rest: daySchedules.some((entry) => entry.slot_id === null),
      slotIds,
    };
  }), [weekDays, schedules, slotMap]);
  const uniformSubmittedSlotIds = useMemo(() => {
    const workDays = submittedDays.filter((day) => !day.rest);
    const first = workDays[0];
    if (!first?.slotIds.length || submittedDays.some((day) => !day.rest && day.slotIds.length === 0)) return null;
    return workDays.every((day) =>
      day.slotIds.length === first.slotIds.length
      && day.slotIds.every((id, index) => id === first.slotIds[index]),
    ) ? first.slotIds : null;
  }, [submittedDays]);
  const hasActualSchedule = schedules.some((entry) => entry.slot_id === null || entry.is_selected === true);

  const refreshSlotCounts = useCallback(async () => {
    if (!weekId) return;
    const { data, error } = await supabase.rpc("get_week_slot_selection_counts", { p_week_id: weekId });
    setSlotCounts((current) => error ? current ?? "error" : data ?? {});
  }, [weekId]);

  useEffect(() => {
    async function loadWeek() {
      setWeekLoading(true);
      setWeekLoadCode(null);
      setSlotCounts(null);
      try {
        const [weekRes, slotsRes] = await Promise.all([
          supabase.from("schedule_weeks").select("*").eq("id", weekId).maybeSingle(),
          supabase.from("time_slots").select("*").eq("week_id", weekId).order("sort_order"),
        ]);
        const failures = [
          weekRes.error ? { stage: "W" as const, error: weekRes.error, status: weekRes.status } : null,
          slotsRes.error ? { stage: "S" as const, error: slotsRes.error, status: slotsRes.status } : null,
        ].filter((failure) => failure !== null);
        if (failures.length > 0) {
          setWeek(null);
          setAllSlots([]);
          setWeekLoadCode(failures.map((failure) => getWeekLoadCode(
            failure.stage,
            failure.error.message,
            failure.status,
            failure.error.code,
          )).join(" / "));
          return;
        }

        const weekData = weekRes.data ?? null;
        if (weekData && !weekData.is_active) {
          setWeekLoadCode("E-W-INACTIVE");
          setWeek(null);
          setAllSlots([]);
        } else {
          setWeek(weekData);
          setAllSlots(slotsRes.data ?? []);
          if (!weekData) setWeekLoadCode("E-W-EMPTY");
        }
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        setWeek(null);
        setAllSlots([]);
        setWeekLoadCode(getWeekLoadCode("L", errorMessage));
      } finally {
        setWeekLoading(false);
      }
    }
    void loadWeek();
  }, [weekId]);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        const now = Date.now();
        if (parsed?.name && (!parsed.timestamp || now - parsed.timestamp < CACHE_DURATION_MS)) {
          setDraftName(parsed.name);
          setRider(parsed);
          return;
        }
        window.localStorage.removeItem(STORAGE_KEY);
      }
    } catch {
      window.localStorage.removeItem(STORAGE_KEY);
    }
    setShowNameGate(true);
  }, []);

  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage(null), 3000);
    return () => window.clearTimeout(timer);
  }, [message]);

  useEffect(() => {
    if (!week || !rider?.rider_id) {
      setSchedules([]);
      setSchedulesLoaded(false);
      return;
    }
    const riderId = rider.rider_id;

    async function load() {
      const [currentRiderRes, schedulesRes] = await Promise.all([
        supabase.from("riders").select("*").eq("week_id", week!.id).eq("rider_id", riderId).maybeSingle(),
        supabase.from("rider_schedules").select("*").eq("week_id", week!.id).eq("rider_id", riderId),
      ]);
      const currentRider = currentRiderRes.data as RiderRow | null;
      if (!currentRider) {
        setShowNameGate(true);
        return;
      }
      const availability = await loadTeamRestAvailability(week!.id, currentRider.team_id);
      setRider(currentRider);
      setSchedules((schedulesRes.data ?? []) as RiderScheduleRow[]);
      setLimits(availability.limits);
      setAllRestCounts(availability.counts);
      setTeamName(availability.teamName);
      setSchedulesLoaded(true);
    }
    void load();
  }, [week, rider?.rider_id]);

  useEffect(() => {
    if (!rider || !week || !schedulesLoaded || initializedRiderId === rider.rider_id) return;
    const selectableIds = new Set(selectableSlots.map((slot) => slot.id));
    const firstWorkDate = weekDays.find((day) =>
      schedules.some((entry) => entry.work_date === day.key && entry.slot_id !== null && entry.is_selected),
    )?.key;
    const savedSlots = firstWorkDate
      ? schedules
        .filter((entry) => entry.work_date === firstWorkDate && entry.slot_id && entry.is_selected && selectableIds.has(entry.slot_id))
        .map((entry) => entry.slot_id!)
      : [];
    setSelectedRestDate(existingRestDate);
    setUniformSlotIds(buildSlotSelection(selectableSlots, requiredSlots, savedSlots, week.default_slot_ids ?? []));
    setDraftMode(rider.rest_preference_mode === "specified" ? "specified" : null);
    setInitializedRiderId(rider.rider_id);
  }, [
    existingRestDate,
    initializedRiderId,
    requiredSlots,
    rider,
    schedules,
    schedulesLoaded,
    selectableSlots,
    week,
    weekDays,
  ]);

  // Apply rule updates to an open draft without resetting the rider's optional choices.
  useEffect(() => {
    setUniformSlotIds((current) => {
      const next = buildSlotSelection(selectableSlots, requiredSlots, current);
      return next.length === current.length && next.every((id, index) => id === current[index]) ? current : next;
    });
    setConfirmationMode(null);
  }, [selectableSlots, requiredSlots]);

  useEffect(() => {
    if (!hasFullSelection) return;
    setUniformSlotIds((current) => current.filter((id) => !fullSlotIds.has(id)));
    setConfirmationMode(null);
  }, [fullSlotIds, hasFullSelection]);

  useEffect(() => {
    const mode = rider?.rest_preference_mode ?? null;
    if (previousPreferenceMode.current && !mode) {
      setDraftMode(null);
      setSelectedRestDate("");
      setUniformSlotIds([]);
      setInitializedRiderId(null);
    }
    previousPreferenceMode.current = mode;
  }, [rider?.rest_preference_mode]);

  useEffect(() => {
    if (!schedulesLoaded || rider?.rest_preference_mode || !hasActualSchedule) return;
    setDraftMode(null);
    setConfirmationMode(null);
  }, [schedulesLoaded, rider?.rest_preference_mode, hasActualSchedule]);

  async function refreshRiderSchedules() {
    if (!week || !rider?.rider_id) return;
    const [schedulesRes, riderRes] = await Promise.all([
      supabase.from("rider_schedules").select("*").eq("week_id", week.id).eq("rider_id", rider.rider_id),
      supabase.from("riders").select("*").eq("week_id", week.id).eq("rider_id", rider.rider_id).maybeSingle(),
    ]);
    if (schedulesRes.error || riderRes.error) return;
    const currentRider = riderRes.data as RiderRow | null;
    setSchedules((schedulesRes.data ?? []) as RiderScheduleRow[]);
    if (currentRider) {
      const availability = await loadTeamRestAvailability(week.id, currentRider.team_id);
      setRider(currentRider);
      setLimits(availability.limits);
      setAllRestCounts(availability.counts);
      setTeamName(availability.teamName);
    }
    setSchedulesLoaded(true);
  }

  useEffect(() => {
    if (!week?.id || !rider?.rider_id) return;
    const riderId = rider.rider_id;
    let refreshTimer: number | null = null;
    const scheduleRefresh = () => {
      if (refreshTimer !== null) window.clearTimeout(refreshTimer);
      refreshTimer = window.setTimeout(() => {
        refreshTimer = null;
        void refreshRiderSchedules();
      }, 300);
    };
    const channel = supabase
      .channel(`rider-preference-${week.id}-${riderId}`)
      .on("postgres_changes", {
        event: "UPDATE", schema: "public", table: "schedule_weeks", filter: `id=eq.${week.id}`,
      }, async () => {
        const [weekRes, slotsRes] = await Promise.all([
          supabase.from("schedule_weeks").select("*").eq("id", week.id).maybeSingle(),
          supabase.from("time_slots").select("*").eq("week_id", week.id).order("sort_order"),
        ]);
        if (!weekRes.error && !slotsRes.error && weekRes.data) {
          setWeek(weekRes.data);
          setAllSlots(slotsRes.data ?? []);
        }
      })
      .on("postgres_changes", {
        event: "*", schema: "public", table: "time_slots", filter: `week_id=eq.${week.id}`,
      }, async () => {
        const { data, error } = await supabase.from("time_slots").select("*").eq("week_id", week.id).order("sort_order");
        if (!error) setAllSlots(data ?? []);
      })
      .on("postgres_changes", {
        event: "UPDATE",
        schema: "public",
        table: "riders",
        filter: `week_id=eq.${week.id}`,
      }, (payload) => {
        if ((payload.new as { rider_id?: string }).rider_id === riderId) {
          scheduleRefresh();
        }
      })
      .on("postgres_changes", {
        event: "INSERT",
        schema: "public",
        table: "rider_schedules",
        filter: `rider_id=eq.${riderId}`,
      }, scheduleRefresh)
      .on("postgres_changes", {
        event: "UPDATE",
        schema: "public",
        table: "rider_schedules",
        filter: `rider_id=eq.${riderId}`,
      }, scheduleRefresh)
      .on("postgres_changes", {
        event: "DELETE",
        schema: "public",
        table: "rider_schedules",
      }, (payload) => {
        const deletedRiderId = (payload.old as { rider_id?: string }).rider_id;
        if (!deletedRiderId || deletedRiderId === riderId) scheduleRefresh();
      })
      .subscribe();

    return () => {
      if (refreshTimer !== null) window.clearTimeout(refreshTimer);
      void supabase.removeChannel(channel);
    };
  }, [week?.id, rider?.rider_id]);

  const choosingSlots = Boolean(week && rider && !rider.rest_preference_mode && !hasActualSchedule && hasLimitedSlots);
  useEffect(() => {
    if (!choosingSlots) return;
    let timer: number | undefined;
    const queueRefresh = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void refreshSlotCounts(), 300);
    };
    const channel = supabase
      .channel(`slot-selection-counts-${weekId}`)
      .on("postgres_changes", {
        event: "INSERT", schema: "public", table: "rider_schedules", filter: `week_id=eq.${weekId}`,
      }, queueRefresh)
      .on("postgres_changes", {
        event: "UPDATE", schema: "public", table: "rider_schedules", filter: `week_id=eq.${weekId}`,
      }, queueRefresh)
      .on("postgres_changes", {
        event: "DELETE", schema: "public", table: "rider_schedules",
      }, queueRefresh)
      .on("postgres_changes", {
        event: "UPDATE", schema: "public", table: "time_slots", filter: `week_id=eq.${weekId}`,
      }, queueRefresh)
      .subscribe((status) => { if (status === "SUBSCRIBED") queueRefresh(); });
    void refreshSlotCounts();
    window.addEventListener("focus", queueRefresh);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", queueRefresh);
      void supabase.removeChannel(channel);
    };
  }, [choosingSlots, refreshSlotCounts, weekId]);

  async function saveEmployeeName() {
    const trimmed = draftName.trim();
    if (!trimmed) {
      setMessage("请填写姓名或骑手 ID");
      return;
    }
    setSubmittingKey("name");

    const idResult = await supabase
      .from("riders")
      .select("*")
      .eq("week_id", weekId)
      .eq("rider_id", trimmed)
      .maybeSingle();

    let currentRider = idResult.data as RiderRow | null;
    if (!idResult.error && !currentRider) {
      const nameResult = await supabase
        .from("riders")
        .select("*")
        .eq("week_id", weekId)
        .ilike("name", trimmed)
        .limit(2);

      if (nameResult.error) {
        setSubmittingKey(null);
        setMessage("校验失败，请稍后重试");
        return;
      }
      if ((nameResult.data?.length ?? 0) > 1) {
        setSubmittingKey(null);
        setMessage(`当前排班周存在多位“${trimmed}”，请输入骑手 ID`);
        return;
      }
      currentRider = (nameResult.data?.[0] as RiderRow | undefined) ?? null;
    }
    setSubmittingKey(null);

    if (idResult.error) {
      setMessage("校验失败，请稍后重试");
      return;
    }
    if (!currentRider) {
      setMessage(`“${trimmed}”不是当前排班周的骑手姓名或骑手 ID，请联系管理员`);
      return;
    }
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({
      rider_id: currentRider.rider_id,
      name: currentRider.name,
      timestamp: Date.now(),
    }));
    setInitializedRiderId(null);
    setRider(currentRider);
    setShowNameGate(false);
    setMessage(`欢迎，${currentRider.name}`);
  }

  function toggleUniformSlot(slotId: string) {
    if (fullSlotIds.has(slotId)) return;
    if (mandatorySlotIds.includes(slotId)) {
      setMessage("该时段为必选时段，不可取消");
      return;
    }
    setUniformSlotIds((current) => {
      if (current.includes(slotId)) return current.filter((id) => id !== slotId);
      if (current.length >= requiredSlots) {
        setMessage(`请选择${requiredSlots}个时段`);
        return current;
      }
      return [...current, slotId];
    });
  }

  function validateSlotSelection() {
    if (hasValidSlotSelection) return true;
    if (!slotCountsReady) {
      setMessage(slotCounts === "error" ? "时段加载失败，请重试" : "时段加载中，请稍候");
      return false;
    }
    if (hasFullSelection) {
      setMessage("所选时段已满，请重新选择");
      return false;
    }
    setMessage(uniformSlotIds.length !== requiredSlots
      ? `请选择${requiredSlots}个时段`
      : "请选择全部必选时段");
    return false;
  }

  function requestRandomConfirmation() {
    if (!validateSlotSelection()) return;
    setConfirmationMode("random");
  }

  async function submitRandomPreference() {
    if (!week || !rider) return;
    if (!validateSlotSelection()) { setConfirmationMode(null); return; }
    setSubmittingKey("random");
    const { data, error } = await supabase.rpc("choose_random_rest_preference", {
      p_rider_id: rider.rider_id,
      p_week_id: week.id,
      p_slot_ids: uniformSlotIds,
    });
    setSubmittingKey(null);
    setConfirmationMode(null);
    const result = data as RpcResult | null;
    if (error || result?.success === false) {
      setMessage(error?.message ?? result?.message ?? "提交失败");
      if (result?.fullSlotId) void refreshSlotCounts();
      return;
    }
    await refreshRiderSchedules();
    setMessage("已选择随机排休，等待管理员安排");
  }

  async function submitSpecifiedSchedule() {
    if (!week || !rider) return;
    if (!validateSlotSelection()) { setConfirmationMode(null); return; }
    const workOnly = confirmationMode === "work_only";
    setSubmittingKey(confirmationMode);
    const { data, error } = await supabase.rpc("submit_specified_schedule", {
      p_rider_id: rider.rider_id,
      p_week_id: week.id,
      p_rest_date: workOnly ? null : selectedRestDate,
      p_slot_ids: uniformSlotIds,
    });
    setSubmittingKey(null);
    setConfirmationMode(null);
    const result = data as RpcResult | null;
    if (result?.message === "该日期排休名额已满" && !workOnly) {
      setSelectedRestDate("");
      setConfirmationMode("work_only");
      setMessage("排休名额已满，可仅提交出勤时段");
      return;
    }
    if (error || result?.success === false) {
      setMessage(error?.message ?? result?.message ?? "提交失败");
      if (result?.fullSlotId) void refreshSlotCounts();
      return;
    }
    await refreshRiderSchedules();
    setMessage(workOnly ? "出勤时段已提交" : "排班已提交");
  }

  function requestSpecifiedConfirmation() {
    if (!validateSlotSelection()) return;
    setConfirmationMode(selectedRestDate ? "specified" : "work_only");
  }

  if (weekLoading) {
    return (
      <main className="page-container">
        <div className="loading-spinner"><div className="spinner" /><span>加载中...</span></div>
      </main>
    );
  }

  if (!week) {
    return (
      <main className="page-container">
        <div className="empty-state" role="alert">
          {weekLoadCode === "E-W-INACTIVE"
            ? <span>排班周已关闭</span>
            : <code className="schedule-link-hint">{weekLoadCode ?? "E-L-ERR"}</code>}
        </div>
      </main>
    );
  }

  const mode = rider?.rest_preference_mode;
  const activeDraftMode = draftMode ?? (SHOW_REST_MODE_CHOICE ? null : "specified");
  const showAdminScheduleResult = Boolean(rider && schedulesLoaded && !mode && hasActualSchedule);
  const selectedRestDay = weekDays.find((day) => day.key === selectedRestDate);
  const selectedRestLabel = selectedRestDay ? `${selectedRestDay.weekdayLabel} · ${selectedRestDay.shortDate}` : null;
  const selectedSlots = selectableSlots.filter((slot) => uniformSlotIds.includes(slot.id));
  const showAttendanceNotice = Boolean(week.slot_attendance_standard);
  const hasFixedSubmit = Boolean(
    rider
    && schedulesLoaded
    && !mode
    && !hasActualSchedule
    && activeDraftMode !== null,
  );
  const noRestQuota = Object.keys(limits).length > 0 && Object.values(limits).every((v) => v === 0);
  const visibleSlots = selectableSlots.filter((slot) => !fullSlotIds.has(slot.id));
  let slotOptions;
  if (!slotCountsReady) {
    slotOptions = slotCounts === "error" ? (
      <button className="btn-ghost btn-sm" type="button" onClick={() => void refreshSlotCounts()}>
        时段加载失败，点击重试
      </button>
    ) : <p className="section-help" role="status">时段加载中…</p>;
  } else {
    slotOptions = (
      <>
        <div className="uniform-slot-grid">
          {visibleSlots.map((slot) => (
            <button
              key={slot.id}
              className={`uniform-slot ${uniformSlotIds.includes(slot.id) ? "active" : ""}`}
              type="button"
              aria-pressed={uniformSlotIds.includes(slot.id)}
              aria-disabled={slot.is_required}
              onClick={() => toggleUniformSlot(slot.id)}
            >
              <strong>{slot.name}</strong>
              <span>{slot.start_time.slice(0, 5)}-{slot.end_time.slice(0, 5)}</span>
              {slot.is_required ? <span className="required-slot-badge">必选</span> : null}
            </button>
          ))}
        </div>
        {fullSlotIds.size > 0 && visibleSlots.length < requiredSlots ? (
          <p className="section-help" role="status">当前可选时段不足，请联系管理员。</p>
        ) : null}
      </>
    );
  }

  return (
    <main className={`page-container employee-page ${hasFixedSubmit ? "with-fixed-submit" : ""}`}>
      {confirmationMode && !showAdminScheduleResult && (
        <ScheduleConfirmation mode={confirmationMode} restDate={selectedRestLabel} slots={selectedSlots}
          showAttendanceNotice={showAttendanceNotice}
          submitting={submittingKey === confirmationMode} onCancel={() => setConfirmationMode(null)}
          onConfirm={confirmationMode === "random" ? submitRandomPreference : submitSpecifiedSchedule} />
      )}

      {showNameGate ? (
        <div className="welcome-overlay">
          <section className="welcome-card">
            <h2>填写姓名或 ID</h2>
            <p>如有同名需输入骑手 ID</p>
            <div className="input-group">
              <input
                className="clean-input"
                value={draftName}
                onChange={(event) => setDraftName(event.target.value)}
                onKeyDown={(event) => { if (event.key === "Enter") void saveEmployeeName(); }}
                placeholder="姓名或骑手 ID"
              />
              <button className="btn-primary" type="button" onClick={saveEmployeeName} disabled={submittingKey === "name"}>
                {submittingKey === "name" ? "校验中..." : "确认身份"}
              </button>
            </div>
          </section>
        </div>
      ) : null}

      <header className="page-header employee-header">
        <div className="employee-header-line">
          <strong>{rider?.name ?? "排班系统"}</strong>
          <span>·</span>
          <span>{formatWeekRange(week.start_date, week.end_date)}</span>
          {teamName ? <><span>·</span><span className="employee-team-name">{teamName}</span></> : null}
        </div>
      </header>

      {message ? <div className="toast-pill">{message}</div> : null}

      {rider && schedulesLoaded && (mode || showAdminScheduleResult) ? (
        <>
          <section className="submitted-schedule" aria-label="本周排班">
            <header className="submitted-schedule-heading">
              <h2>本周排班</h2>
              <span className="result-mark">{mode ? "已提交" : "已排班"}</span>
            </header>
            <SubmittedScheduleSummary days={submittedDays} uniformSlotIds={uniformSubmittedSlotIds}
              slotMap={slotMap} rules={attendanceRules} showAttendanceNotice={showAttendanceNotice}
              workOnly={mode === "work_only"} />
          </section>
          {week.show_feedback_entry ? <Link className="employee-feedback-link" href="/feedback">
            <svg className="employee-feedback-icon" xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3" y="5" width="18" height="14" rx="2" />
              <polyline points="3 7 12 13 21 7" />
            </svg>
            骑手投诉或建议
          </Link> : null}
        </>
      ) : null}

      {SHOW_REST_MODE_CHOICE && rider && schedulesLoaded && !mode && !hasActualSchedule && !activeDraftMode ? (
        <section className="random-choice-panel">
          <h2>是否随机排休？</h2>
          <p>选择随机排休，随机安排一天休息</p>
          <button className="random-choice-primary" type="button" onClick={() => setDraftMode("random")}>
            随机排休
          </button>
          {!noRestQuota ? (
            <button className="random-choice-secondary" type="button" onClick={() => setDraftMode("specified")}>
              不随机，我要指定排休
            </button>
          ) : null}
        </section>
      ) : null}

      {rider && schedulesLoaded && !mode && !hasActualSchedule && activeDraftMode === "random" ? (
        <section className="specified-workflow">
          <div className="workflow-section">
            <div className="section-title-row">
              <div>
                <span className="section-step">1</span>
                <h2>出勤时段</h2>
              </div>
              <span className={hasValidSlotSelection ? "selection-ok" : "selection-count"}>
                {uniformSlotIds.length}/{requiredSlots}
              </span>
            </div>
            {slotOptions}
          </div>
        </section>
      ) : null}

      {rider && schedulesLoaded && !mode && !hasActualSchedule && activeDraftMode === "specified" ? (
        <section className="specified-workflow">
          <div className="workflow-section">
            <div className="section-title-row">
              <div>
                <span className="section-step">1</span>
                <h2>出勤时段</h2>
              </div>
              <span className={hasValidSlotSelection ? "selection-ok" : "selection-count"}>
                {uniformSlotIds.length}/{requiredSlots}
              </span>
            </div>
            {slotOptions}
          </div>

          <div className="workflow-section">
            <div className="section-title-row">
              <div>
                <span className="section-step">2</span>
                <h2>休息日期</h2>
              </div>
              {selectedRestDate ? <span className="selection-ok">已选择</span> : <span className="selection-count">未选择</span>}
            </div>
            <div className="rest-date-grid">
              {weekDays.map((day) => {
                const ownExistingRest = existingRestDate === day.key ? 1 : 0;
                const remaining = Math.max(
                  0,
                  (limits[day.key] ?? getDefaultLimit(day.key)) - (allRestCounts[day.key] ?? 0) + ownExistingRest,
                );
                const selected = selectedRestDate === day.key;
                const full = remaining <= 0 && !selected;
                return (
                  <button
                    key={day.key}
                    className={`rest-date-option ${selected ? "active" : ""}`}
                    type="button"
                    disabled={full}
                    aria-pressed={selected}
                    onClick={() => setSelectedRestDate(day.key)}
                  >
                    <span>{day.weekdayLabel}</span>
                    <strong>{day.shortDate}</strong>
                    <small className={full ? "full" : ""}>{full ? "名额已满" : `剩余 ${remaining}`}</small>
                  </button>
                );
              })}
            </div>
          </div>
        </section>
      ) : rider && !schedulesLoaded ? (
        <div className="empty-state">加载排班数据中...</div>
      ) : null}

      {hasFixedSubmit && (
        <div className="fixed-submit-bar">
          <div className="fixed-submit-summary">
            <strong>已选 {uniformSlotIds.length}/{requiredSlots} 个时段</strong>
            {activeDraftMode === "specified" && (
              <span>{selectedRestLabel ? `排休 ${selectedRestLabel}` : "未选排休日"}</span>
            )}
          </div>
          <button className="btn-primary submit-preference" type="button"
            onClick={activeDraftMode === "random" ? requestRandomConfirmation : requestSpecifiedConfirmation}
            disabled={submittingKey === activeDraftMode}>
            {submittingKey === activeDraftMode ? "提交中..." : "确定提交"}
          </button>
        </div>
      )}
    </main>
  );
}
