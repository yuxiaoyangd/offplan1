"use client";

import { useEffect, useMemo, useState, useRef, useCallback } from "react";
import { useRouter } from "next/navigation";
import * as XLSX from "xlsx";
import { buildDaysFromRange, formatWeekRange, getWeekStart, formatDateKey, isValidDateKey } from "@/lib/date";
import { supabase } from "@/lib/admin-supabase";
import { buildSlotSelection } from "@/lib/slot-rules";
import ImportWeekDialog from "./ImportWeekDialog";
import ScheduleDatePicker from "./ScheduleDatePicker";
import MobileScheduleAdmin, { MobileScheduleLoading, useMobileAdmin } from "./MobileScheduleAdmin";
import mobileStyles from "./MobileScheduleAdmin.module.css";
import type {
  ExportXlsData,
  RiderRow,
  RiderScheduleRow,
  ScheduleTeamRow,
  ScheduleWeekRow,
  TimeSlotRow,
} from "@/lib/types";

const DEFAULT_WEEKDAY_LIMIT = 5;
const DEFAULT_WEEKEND_LIMIT = 2;
const XLS_MIME_TYPE = "application/vnd.ms-excel";
const SCHEDULE_PAGE_SIZE = 1000;

function getTodayKey() {
  return formatDateKey(new Date());
}

type BulkActionType = "apply-default" | "apply-slot" | "set-rest" | "clear-rest" | "clear-schedules";
type QuickFilterKey = "random" | "unselected" | "noRest" | "incomplete";
type RiderStatus = {
  hasRest: boolean;
  missingDays: number;
  totalSelected: number;
  totalEntries: number;
  preferenceMode: RiderRow["rest_preference_mode"];
};

function areStringSetsEqual(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const value of a) {
    if (!b.has(value)) return false;
  }
  return true;
}

function uid(): string {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function getDefaultLimit(date: string) {
  const day = new Date(`${date}T00:00:00`).getDay();
  return day === 0 || day === 6 ? DEFAULT_WEEKEND_LIMIT : DEFAULT_WEEKDAY_LIMIT;
}

function createDraftWeek(): ScheduleWeekRow {
  const monday = getWeekStart();
  const sunday = new Date(monday);
  sunday.setDate(sunday.getDate() + 6);
  return {
    id: `draft-${uid()}`,
    name: "",
    start_date: formatDateKey(monday),
    end_date: formatDateKey(sunday),
    is_active: true,
    show_feedback_entry: false,
    required_slots: 1,
    default_slot_ids: null,
  };
}

function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("无法读取导出文件"));
    reader.onload = () => {
      const result = String(reader.result ?? "");
      const separatorIndex = result.indexOf(",");
      if (separatorIndex < 0) {
        reject(new Error("无法转换导出文件"));
        return;
      }
      resolve(result.slice(separatorIndex + 1));
    };
    reader.readAsDataURL(blob);
  });
}

async function fetchAllWeekSchedules(weekId: string): Promise<RiderScheduleRow[]> {
  const schedules: RiderScheduleRow[] = [];

  for (let from = 0; ; from += SCHEDULE_PAGE_SIZE) {
    const { data, error } = await supabase
      .from("rider_schedules")
      .select("*")
      .eq("week_id", weekId)
      .order("id", { ascending: true })
      .range(from, from + SCHEDULE_PAGE_SIZE - 1);

    if (error) throw error;

    const page = (data ?? []) as RiderScheduleRow[];
    schedules.push(...page);
    if (page.length < SCHEDULE_PAGE_SIZE) break;
  }

  return schedules;
}

export default function AdminPage() {
  const mobile = useMobileAdmin();
  return mobile ? <MobileScheduleAdmin /> : (
    <>
      <div className={mobileStyles.desktop}><DesktopAdmin /></div>
      <main className={`${mobileStyles.page} ${mobileStyles.initialLoading}`}>
        <h1>排班周</h1>
        <MobileScheduleLoading />
      </main>
    </>
  );
}

function DesktopAdmin() {
  const router = useRouter();
  const [weeks, setWeeks] = useState<ScheduleWeekRow[]>([]);
  const [loadingWeeks, setLoadingWeeks] = useState(true);
  const [activeWeek, setActiveWeek] = useState<ScheduleWeekRow | null>(null);
  const [riderMap, setRiderMap] = useState<Record<string, RiderRow>>({});
  const [teams, setTeams] = useState<ScheduleTeamRow[]>([]);
  const [teamCountsByWeek, setTeamCountsByWeek] = useState<Record<string, number>>({});
  const [importedWeekIds, setImportedWeekIds] = useState<Set<string>>(() => new Set());
  const [slots, setSlots] = useState<TimeSlotRow[]>([]);
  const [schedules, setSchedules] = useState<RiderScheduleRow[]>([]);
  const [limits, setLimits] = useState<Record<string, number>>({});
  const [overviewLoading, setOverviewLoading] = useState(false);
  const [loadedOverviewWeekId, setLoadedOverviewWeekId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const [selectedRiderIds, setSelectedRiderIds] = useState<Set<string>>(() => new Set());
  const [quickFilter, setQuickFilter] = useState<QuickFilterKey | null>(null);
  const [bulkRestDate, setBulkRestDate] = useState("");
  const [bulkLoading, setBulkLoading] = useState(false);
  const [pendingAction, setPendingAction] = useState<BulkActionType | null>(null);
  const [showAdvancedTools, setShowAdvancedTools] = useState(false);
  const [showCompleteConfirm, setShowCompleteConfirm] = useState(false);
  const [showClearSchedulesConfirm, setShowClearSchedulesConfirm] = useState(false);
  const [showApplySlotConfirm, setShowApplySlotConfirm] = useState(false);
  const [completeLoading, setCompleteLoading] = useState(false);

  const [savingWeekId, setSavingWeekId] = useState<string | null>(null);
  const [showPendingOnly, setShowPendingOnly] = useState(false);
  const [applySlotIds, setApplySlotIds] = useState<string[]>([]);
  const [searchText, setSearchText] = useState("");
  const [groupFilter, setGroupFilter] = useState("");
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newWeekName, setNewWeekName] = useState("");
  const [newWeekStart, setNewWeekStart] = useState("");
  const [newWeekEnd, setNewWeekEnd] = useState("");
  const [newShowFeedbackEntry, setNewShowFeedbackEntry] = useState(false);
  const [showFeedbackPreview, setShowFeedbackPreview] = useState(false);
  const [creating, setCreating] = useState(false);
  const [importWeek, setImportWeek] = useState<ScheduleWeekRow | null>(null);
  const [exportingWeekId, setExportingWeekId] = useState<string | null>(null);
  const [exportChoiceWeek, setExportChoiceWeek] = useState<ScheduleWeekRow | null>(null);
  const masterSelectRef = useRef<HTMLInputElement | null>(null);
  const activeWeekIdRef = useRef<string | null>(null);
  const overviewRequestRef = useRef(0);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState<string | null>(null);

  activeWeekIdRef.current = activeWeek?.id ?? null;

  const weekDays = useMemo(() => {
    if (!activeWeek) return [];
    return buildDaysFromRange(activeWeek.start_date, activeWeek.end_date);
  }, [activeWeek]);

  const deleteTargetWeek = useMemo(
    () => weeks.find((week) => week.id === showDeleteConfirm) ?? null,
    [showDeleteConfirm, weeks],
  );

  const weekRiders = useMemo(() => {
    if (!activeWeek) return [];
    // 显示所有导入的骑手，而不仅仅是有排班数据的
    return Object.values(riderMap).sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
  }, [activeWeek, riderMap]);

  const slotMap = useMemo(() => {
    const map: Record<string, TimeSlotRow> = {};
    for (const slot of slots) map[slot.id] = slot;
    return map;
  }, [slots]);

  const applicableSlots = useMemo(() => slots.filter((s) => s.is_active).sort((a, b) => a.sort_order - b.sort_order), [slots]);
  const activeSlotIds = useMemo(() => new Set(applicableSlots.map((slot) => slot.id)), [applicableSlots]);

  const namesWithShifts = useMemo(() => new Set(schedules.map((s) => s.rider_id)), [schedules]);

  const scheduleByRider = useMemo(() => {
    const map = new Map<string, Map<string, RiderScheduleRow[]>>();
    for (const entry of schedules) {
      const riderMap = map.get(entry.rider_id) ?? new Map<string, RiderScheduleRow[]>();
      const dayList = riderMap.get(entry.work_date) ?? [];
      dayList.push(entry);
      riderMap.set(entry.work_date, dayList);
      map.set(entry.rider_id, riderMap);
    }
    return map;
  }, [schedules]);

  const riderStatusMap = useMemo<Record<string, RiderStatus>>(() => {
    const result: Record<string, RiderStatus> = {};
    const dayKeys = weekDays.map((day) => day.key);
    for (const rider of weekRiders) {
      const riderDayMap = scheduleByRider.get(rider.rider_id);
      let hasRest = false;
      let missingDays = 0;
      let totalSelected = 0;
      for (const dayKey of dayKeys) {
        const entries = riderDayMap?.get(dayKey) ?? [];
        const restEntry = entries.find((item) => item.slot_id === null);
        if (restEntry) hasRest = true;
        const selectedCount = entries.filter(
          (item) => item.slot_id !== null && item.is_selected && activeSlotIds.has(item.slot_id),
        ).length;
        totalSelected += selectedCount;
        if (!restEntry && selectedCount < (activeWeek?.required_slots ?? 0)) {
          missingDays += 1;
        }
      }
      result[rider.rider_id] = {
        hasRest,
        missingDays,
        totalSelected,
        totalEntries: dayKeys.length,
        preferenceMode: rider.rest_preference_mode,
      };
    }
    return result;
  }, [activeWeek?.required_slots, scheduleByRider, activeSlotIds, weekDays, weekRiders]);

  const groups = useMemo(() => {
    return teams.map((team) => ({ id: team.id, name: team.name }));
  }, [teams]);

  const restedRiderCount = useMemo(
    () => weekRiders.filter((rider) => riderStatusMap[rider.rider_id]?.hasRest).length,
    [riderStatusMap, weekRiders],
  );

  const pendingRestRiderCount = useMemo(
    () => weekRiders.filter((rider) => rider.is_active
      && rider.rest_preference_mode !== "work_only"
      && !riderStatusMap[rider.rider_id]?.hasRest).length,
    [riderStatusMap, weekRiders],
  );

  const availableRestSlotCount = useMemo(() => {
    const usedByTeamAndDay = new Map<string, number>();
    for (const schedule of schedules) {
      if (schedule.slot_id !== null) continue;
      const teamId = riderMap[schedule.rider_id]?.team_id;
      if (!teamId) continue;
      const key = `${teamId}:${schedule.work_date}`;
      usedByTeamAndDay.set(key, (usedByTeamAndDay.get(key) ?? 0) + 1);
    }
    return teams.reduce((total, team) => total + weekDays.reduce((teamTotal, day) => {
      const key = `${team.id}:${day.key}`;
      const limit = limits[key] ?? getDefaultLimit(day.key);
      return teamTotal + Math.max(0, limit - (usedByTeamAndDay.get(key) ?? 0));
    }, 0), 0);
  }, [limits, riderMap, schedules, teams, weekDays]);

  const configuredRestSlotCount = useMemo(
    () => Object.values(limits).reduce((total, limit) => total + limit, 0),
    [limits],
  );

  const dailySlotSelectionRates = useMemo(() => {
    const validRiderIds = new Set(weekRiders.map((rider) => rider.rider_id));
    const validDayKeys = new Set(weekDays.map((day) => day.key));
    const selectedRidersByDayAndSlot = new Map<string, Set<string>>();
    for (const schedule of schedules) {
      if (!schedule.slot_id || !schedule.is_selected || !validDayKeys.has(schedule.work_date)
        || !activeSlotIds.has(schedule.slot_id) || !validRiderIds.has(schedule.rider_id)) continue;
      const key = `${schedule.work_date}:${schedule.slot_id}`;
      const riderIds = selectedRidersByDayAndSlot.get(key) ?? new Set<string>();
      riderIds.add(schedule.rider_id);
      selectedRidersByDayAndSlot.set(key, riderIds);
    }

    return weekDays.map((day) => ({
      date: day.key,
      shortDate: day.shortDate,
      weekdayLabel: day.weekdayLabel,
      slots: applicableSlots.map((slot) => {
        const selectedCount = selectedRidersByDayAndSlot.get(`${day.key}:${slot.id}`)?.size ?? 0;
        const rateValue = weekRiders.length > 0 ? (selectedCount / weekRiders.length) * 100 : 0;
        const rate = rateValue.toFixed(1).replace(/\.0$/, "");
        return { id: slot.id, name: slot.name, selectedCount, rate };
      }),
    }));
  }, [schedules, activeSlotIds, applicableSlots, weekDays, weekRiders]);

  const autoFillMissingRiderIds = useMemo(() => {
    const result = new Set<string>();
    const requiredSlots = activeWeek?.required_slots ?? 0;
    for (const rider of weekRiders) {
      const riderDayMap = scheduleByRider.get(rider.rider_id);
      for (const day of weekDays) {
        const entries = riderDayMap?.get(day.key) ?? [];
        if (entries.some((entry) => entry.slot_id === null)) continue;
        const selectedCount = entries.filter((entry) =>
          entry.slot_id !== null && entry.is_selected && activeSlotIds.has(entry.slot_id),
        ).length;
        if (selectedCount < requiredSlots) {
          result.add(rider.rider_id);
          break;
        }
      }
    }
    return result;
  }, [activeWeek?.required_slots, scheduleByRider, activeSlotIds, weekDays, weekRiders]);

  const teamAutoFillCounts = useMemo(() => teams.map((team) => ({
    id: team.id,
    name: team.name,
    riderCount: weekRiders.filter((rider) => {
      if (rider.team_id !== team.id) return false;
      const status = riderStatusMap[rider.rider_id];
      return !status || !status.hasRest || autoFillMissingRiderIds.has(rider.rider_id);
    }).length,
  })), [autoFillMissingRiderIds, riderStatusMap, teams, weekRiders]);

  const defaultAutoFillSlotNames = useMemo(() => {
    if (!activeWeek) return [];
    return buildSlotSelection(slots, activeWeek.required_slots ?? 0, [], activeWeek.default_slot_ids ?? [])
      .map((id) => slotMap[id]?.name).filter(Boolean);
  }, [activeWeek, slots, slotMap]);

  const restCounts = useMemo(() => {
    const counts: Record<string, { used: number; limit: number }> = {};
    const visibleTeams = groupFilter
      ? teams.filter((team) => team.id === groupFilter)
      : teams;
    for (const day of weekDays) {
      const used = schedules.filter((schedule) => {
        if (schedule.work_date !== day.key || schedule.slot_id !== null) return false;
        if (!groupFilter) return true;
        return riderMap[schedule.rider_id]?.team_id === groupFilter;
      }).length;
      const limit = visibleTeams.length > 0
        ? visibleTeams.reduce(
          (total, team) => total + (limits[`${team.id}:${day.key}`] ?? getDefaultLimit(day.key)),
          0,
        )
        : getDefaultLimit(day.key);
      counts[day.key] = { used, limit };
    }
    return counts;
  }, [groupFilter, limits, riderMap, schedules, teams, weekDays]);
  const restRateRiderCount = groupFilter
    ? weekRiders.filter((rider) => rider.team_id === groupFilter).length
    : weekRiders.length;

  const requestSummaries = useMemo(() => {
    const schedulesByRider = new Map<string, RiderScheduleRow[]>();
    for (const schedule of schedules) {
      const list = schedulesByRider.get(schedule.rider_id) ?? [];
      list.push(schedule);
      schedulesByRider.set(schedule.rider_id, list);
    }

    return weekRiders
      .sort((a, b) => a.name.localeCompare(b.name, "zh-CN"))
      .map((rider) => {
        const riderSchedules = schedulesByRider.get(rider.rider_id) ?? [];
        const shiftsByDate = new Map<string, RiderScheduleRow[]>();
        for (const schedule of riderSchedules) {
          const list = shiftsByDate.get(schedule.work_date) ?? [];
          list.push(schedule);
          shiftsByDate.set(schedule.work_date, list);
        }

        const dayTexts = weekDays.map((day) => {
          const dayShifts = shiftsByDate.get(day.key);
          if (!dayShifts || dayShifts.length === 0) return `${day.weekdayLabel} 未生成`;

          const restEntry = dayShifts.find((shift) => shift.slot_id === null);
          if (restEntry) return `${day.weekdayLabel} 排休`;

          const selectedSlots = dayShifts
            .filter((shift) => shift.is_selected === true && shift.slot_id !== null)
            .map((shift) => (slotMap[shift.slot_id!] ? slotMap[shift.slot_id!].name : "?"));

          if (selectedSlots.length === 0) return `${day.weekdayLabel} 未选`;

          return `${day.weekdayLabel} ${selectedSlots.join("、")}`;
        });

        return { riderId: rider.rider_id, riderName: rider.name, dayTexts };
      });
  }, [riderMap, schedules, slotMap, weekDays, weekRiders]);

  const riderIdsByFilter = useMemo<Record<QuickFilterKey, string[]>>(() => {
    const result: Record<QuickFilterKey, string[]> = {
      random: [],
      unselected: [],
      noRest: [],
      incomplete: [],
    };
    for (const rider of weekRiders) {
      const status = riderStatusMap[rider.rider_id];
      if (!status) continue;
      if (status.preferenceMode === "random" && !status.hasRest) {
        result.random.push(rider.rider_id);
      }
      if (!status.preferenceMode && !status.hasRest) {
        result.unselected.push(rider.rider_id);
      }
      if (!status.hasRest && status.preferenceMode !== "work_only") {
        result.noRest.push(rider.rider_id);
      }
      if (status.missingDays > 0) {
        result.incomplete.push(rider.rider_id);
      }
    }
    return result;
  }, [weekRiders, riderStatusMap]);

  const filteredRequestSummaries = useMemo(() => {
    let items = requestSummaries;
    if (searchText.trim()) {
      const keywords = searchText
        .trim()
        .split(/[\s,，、]+/)
        .map((keyword) => keyword.toLowerCase())
        .filter(Boolean);
      items = items.filter((item) => {
        const riderName = item.riderName.toLowerCase();
        return keywords.some((keyword) => riderName.includes(keyword));
      });
    }
    if (groupFilter) {
      items = items.filter((item) => riderMap[item.riderId]?.team_id === groupFilter);
    }
    if (showPendingOnly) {
      items = items.filter((item) => (riderStatusMap[item.riderId]?.missingDays ?? 0) > 0);
    }
    if (quickFilter) {
      const filterIds = new Set(riderIdsByFilter[quickFilter]);
      items = items.filter((item) => filterIds.has(item.riderId));
    }
    return items;
  }, [requestSummaries, searchText, groupFilter, showPendingOnly, quickFilter, riderIdsByFilter, riderMap, riderStatusMap]);

  const applyQuickFilter = useCallback((filter: QuickFilterKey | null) => {
    setQuickFilter((prev) => {
      const nextFilter = prev === filter ? null : filter;
      const targetIds = nextFilter ? riderIdsByFilter[nextFilter] : [];
      setSelectedRiderIds(new Set(targetIds));
      if (masterSelectRef.current) {
        masterSelectRef.current.indeterminate = false;
        masterSelectRef.current.checked = targetIds.length > 0;
      }
      return nextFilter;
    });
  }, [riderIdsByFilter]);

  const toggleRiderSelection = useCallback((riderId: string) => {
    setSelectedRiderIds((prev) => {
      const next = new Set(prev);
      if (next.has(riderId)) {
        next.delete(riderId);
      } else {
        next.add(riderId);
      }
      if (masterSelectRef.current) {
        const totalRows = filteredRequestSummaries.length;
        masterSelectRef.current.checked = next.size === totalRows && totalRows > 0;
        masterSelectRef.current.indeterminate = next.size > 0 && next.size < totalRows;
      }
      return next;
    });
  }, [filteredRequestSummaries.length]);

  const resetSelection = useCallback(() => {
    setSelectedRiderIds(new Set());
    setPendingAction(null);
    if (masterSelectRef.current) {
      masterSelectRef.current.checked = false;
      masterSelectRef.current.indeterminate = false;
    }
  }, []);

  useEffect(() => {
    if (!masterSelectRef.current) return;
    const totalRows = filteredRequestSummaries.length;
    masterSelectRef.current.checked = selectedRiderIds.size > 0 && selectedRiderIds.size === totalRows && totalRows > 0;
    masterSelectRef.current.indeterminate = selectedRiderIds.size > 0 && selectedRiderIds.size < totalRows;
  }, [filteredRequestSummaries.length, selectedRiderIds]);

  useEffect(() => {
    setShowAdvancedTools(false);
  }, [activeWeek?.id]);

  const refreshOverviewAfterWrite = useCallback(async (weekId: string) => {
    const [latestSchedules, ridersRes, limitsRes] = await Promise.all([
      fetchAllWeekSchedules(weekId),
      supabase.from("riders").select("*").eq("week_id", weekId),
      supabase.from("rest_day_limits").select("team_id,rest_date,max_slots").eq("week_id", weekId),
    ]);
    if (ridersRes.error || limitsRes.error) throw ridersRes.error ?? limitsRes.error;
    if (activeWeekIdRef.current !== weekId) return;
    setSchedules(latestSchedules);
    setRiderMap((ridersRes.data ?? []).reduce<Record<string, RiderRow>>((acc, rider) => {
      acc[rider.rider_id] = rider;
      return acc;
    }, {}));
    setLimits((limitsRes.data ?? []).reduce<Record<string, number>>((acc, row) => {
      acc[`${row.team_id}:${row.rest_date}`] = row.max_slots;
      return acc;
    }, {}));
  }, []);

  const handleBulkAction = useCallback(async (action: BulkActionType) => {
    if (!activeWeek) return;
    const riderIds = Array.from(selectedRiderIds);
    if (riderIds.length === 0) {
      setMessage("请选择至少一位骑手");
      return;
    }
    if (action === "set-rest" && !bulkRestDate) {
      setMessage("请选择排休日期");
      return;
    }
    setBulkLoading(true);
    setMessage(null);
    setPendingAction(action);
    try {
      let responseMessage = "操作已完成";
      if (action === "apply-default") {
        const { error, data } = await supabase.rpc("bulk_apply_default_slots", {
          p_week_id: activeWeek.id,
          p_rider_ids: riderIds,
        });
        if (error) throw error;
        if (data?.processed !== undefined) {
          responseMessage = `已套用默认时段（${data.processed}人）`;
        }
      } else if (action === "apply-slot") {
        if (applySlotIds.length === 0) { setMessage("请选择要套用的时段"); setBulkLoading(false); setPendingAction(null); return; }
        const { error, data } = await supabase.rpc("bulk_apply_slot", {
          p_week_id: activeWeek.id,
          p_rider_ids: riderIds,
          p_slot_ids: applySlotIds,
        });
        if (error) throw error;
        const slotNames = applySlotIds.map((slotId) => slotMap[slotId]?.name).filter(Boolean);
        if (data?.processed !== undefined) {
          responseMessage = `已套用「${slotNames.join("、")}」${data.processed} 天${data.skipped > 0 ? `，跳过 ${data.skipped} 个排休日` : ""}`;
        }
      } else if (action === "set-rest") {
        const { error, data } = await supabase.rpc("bulk_set_rider_rest", {
          p_week_id: activeWeek.id,
          p_rider_ids: riderIds,
          p_work_date: bulkRestDate,
        });
        if (error) throw error;
        if (data?.failed?.length) {
          const successCount = data.processed ?? (riderIds.length - data.failed.length);
          responseMessage = `成功 ${successCount} 人，${data.failed.length} 人未处理（名额不足或已有排休）`;
        } else {
          responseMessage = `已安排排休（${data?.processed ?? riderIds.length}人）`;
        }
      } else if (action === "clear-rest") {
        const { error, data } = await supabase.rpc("bulk_clear_rider_rest", {
          p_week_id: activeWeek.id,
          p_rider_ids: riderIds,
          p_work_date: bulkRestDate || null,
        });
        if (error) throw error;
        if (data?.removed !== undefined) {
          responseMessage = `已取消排休 ${data.removed} 条`;
        }
      } else if (action === "clear-schedules") {
        const { error, data } = await supabase.rpc("bulk_clear_rider_schedules", {
          p_week_id: activeWeek.id,
          p_rider_ids: riderIds,
        });
        if (error) throw error;
        if (data?.removed !== undefined) {
          responseMessage = `已清空排班 ${data.removed} 条，骑手可重新选择`;
        }
      }
      try {
        await refreshOverviewAfterWrite(activeWeek.id);
      } catch (err: unknown) {
        responseMessage += `，但页面刷新失败：${err instanceof Error ? err.message : "未知错误"}`;
      }
      setMessage(responseMessage);
      resetSelection();
    } catch (err: unknown) {
      setMessage(err instanceof Error ? err.message : "批量操作失败");
    } finally {
      setBulkLoading(false);
      setPendingAction(null);
      setBulkRestDate("");
    }
  }, [activeWeek, bulkRestDate, resetSelection, selectedRiderIds, applySlotIds, slotMap, refreshOverviewAfterWrite]);

  function requestClearSchedules() {
    if (selectedRiderIds.size === 0) {
      setMessage("请选择至少一位骑手");
      return;
    }
    setShowClearSchedulesConfirm(true);
  }

  async function confirmClearSchedules() {
    await handleBulkAction("clear-schedules");
    setShowClearSchedulesConfirm(false);
  }

  function requestCompleteWeek() {
    if (!activeWeek) return;
    if (weekRiders.length === 0) {
      setMessage("当前排班周没有骑手，请先导入数据");
      return;
    }
    const hasMissingSchedules = weekRiders.some((rider) => {
      const status = riderStatusMap[rider.rider_id];
      return !status || !status.hasRest || autoFillMissingRiderIds.has(rider.rider_id);
    });
    if (!hasMissingSchedules) {
      setMessage("当前排班已完成，没有缺失了");
      return;
    }
    const autoFillSlots = buildSlotSelection(slots, activeWeek.required_slots ?? 0, [], activeWeek.default_slot_ids ?? []);
    if ((activeWeek.required_slots ?? 0) > autoFillSlots.length) {
      setMessage("必选和默认时段不足，请先到“编辑配置”中完善时段配置");
      return;
    }
    setShowCompleteConfirm(true);
  }

  async function handleCompleteWeek() {
    if (!activeWeek || completeLoading) return;
    setCompleteLoading(true);
    setMessage(null);
    const { data, error } = await supabase.rpc("complete_week_schedules", {
      p_week_id: activeWeek.id,
    });
    setCompleteLoading(false);
    setShowCompleteConfirm(false);

    if (error || data?.success === false) {
      setMessage(error?.message ?? data?.message ?? "自动补全排班失败");
      return;
    }

    try {
      await refreshOverviewAfterWrite(activeWeek.id);
    } catch (err: unknown) {
      setMessage(`排班已补全，但总览刷新失败：${err instanceof Error ? err.message : "未知错误"}`);
      return;
    }

    const unassigned = Number(data?.restUnassigned ?? 0);
    const summary = `已安排排休 ${Number(data?.restAssigned ?? 0)} 人，补充 ${Number(data?.slotsAdded ?? 0)} 个时段`;
    setMessage(unassigned > 0 ? `${summary}；仍有 ${unassigned} 人因名额不足未安排排休` : summary);
  }

  async function handleXlsExport(week: ScheduleWeekRow) {
    setExportingWeekId(week.id);
    setMessage(null);
    try {
      const { data, error } = await supabase.rpc("export_xls_week", { p_week_id: week.id });
      if (error) {
        setMessage(`导出失败：${error.message}`);
        return;
      }
      if (!data) {
        setMessage("导出失败：未获取到数据");
        return;
      }

      const payload = data as ExportXlsData;
      const toArray = (value: unknown): (string | number | null)[] => (Array.isArray(value) ? value : []);
      const header = toArray(payload.header);
      const slotColSet = new Set(payload.slotColumnIndexes.map((index) => Number(index)));
      const numericIdColSet = new Set(
        header
          .map((cell, index) => ({ label: String(cell ?? "").trim(), index }))
          .filter(({ label }) => label === "管理组ID" || label === "骑手ID")
          .map(({ index }) => index),
      );
      const headerDateIndex = header.findIndex((cell) => String(cell ?? "").trim() === "日期");
      const dateColumnIndex = Number.isInteger(payload.dateColumnIndex)
        ? Number(payload.dateColumnIndex)
        : (headerDateIndex >= 0 ? headerDateIndex : 4);
      const rows = (Array.isArray(payload.rows) ? payload.rows : []).map(toArray);
      const aoa = [header, ...rows].map((row) =>
        row.map((cell, ci) => {
          if (cell == null) return "";
          if (slotColSet.has(ci) && typeof cell === "string" && (cell === "0" || cell === "1")) return Number(cell);
          if (numericIdColSet.has(ci)) {
            const idText = String(cell).trim();
            const idNumber = Number(idText);
            if (/^\d+$/.test(idText) && Number.isSafeInteger(idNumber)) return idNumber;
          }
          if (ci === dateColumnIndex) {
            const digits = String(cell).trim().replace(/\D/g, "");
            if (digits.length === 8) return Number(digits);
          }
          return cell;
        })
      );

      const worksheet = XLSX.utils.aoa_to_sheet(aoa);
      worksheet["!cols"] = header.map((_, columnIndex) => {
        if (columnIndex === 0) return { wch: 12 };
        if (columnIndex === 1) return { wch: 22 };
        if (columnIndex === 2) return { wch: 14 };
        if (columnIndex === 3) return { wch: 9 };
        if (columnIndex === dateColumnIndex) return { wch: 14 };
        if (columnIndex < (payload.baseColumns ?? 6)) return { wch: 9 };
        return { wch: 35 };
      });
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, worksheet, "骑手班次");

      const fileName = `${week.name || formatWeekRange(week.start_date, week.end_date)}-排班.xls`;
      const sourceBytes = XLSX.write(workbook, { bookType: "xls", type: "array" }) as ArrayBuffer;
      const fallbackBlob = new Blob([sourceBytes], { type: XLS_MIME_TYPE });

      try {
        const sourceBase64 = await blobToBase64(fallbackBlob);
        const compatibleResponse = await fetch("/api/export-xls", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            weekId: week.id,
            fileName,
            sourceBase64,
          }),
        });

        if (!compatibleResponse.ok) {
          throw new Error("兼容文件生成失败");
        }

        const compatibleBlob = await compatibleResponse.blob();
        downloadBlob(compatibleBlob, fileName);
        setMessage("导出成功，可直接上传至排班系统。");
      } catch {
        downloadBlob(fallbackBlob, fileName);
        setMessage("文件已导出，但不能保证直接上传。请将出勤结果复制到系统原文档后再上传。");
      }
    } catch (err: unknown) {
      setMessage(`导出失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally {
      setExportingWeekId(null);
    }
  }

  function requestApplySlot() {
    if (selectedRiderIds.size === 0) {
      setMessage("请选择至少一位骑手");
      return;
    }
    if (applySlotIds.length === 0) {
      setMessage("请选择要套用的时段");
      return;
    }
    setShowApplySlotConfirm(true);
  }

  async function confirmApplySlot() {
    await handleBulkAction("apply-slot");
    setShowApplySlotConfirm(false);
  }

  async function handleRestPreviewExport(week: ScheduleWeekRow) {
    setExportingWeekId(week.id);
    setMessage(null);
    try {
      const [ridersRes, weekSchedules, slotsRes, teamsRes] = await Promise.all([
        supabase.from("riders").select("rider_id,name,team_id").eq("week_id", week.id),
        fetchAllWeekSchedules(week.id),
        supabase.from("time_slots").select("id,name,sort_order").eq("week_id", week.id).order("sort_order"),
        supabase.from("schedule_teams").select("id,name").eq("week_id", week.id).order("name"),
      ]);
      const requestError = ridersRes.error ?? slotsRes.error ?? teamsRes.error;
      if (requestError) throw requestError;

      const riders = (ridersRes.data ?? []) as Pick<RiderRow, "rider_id" | "name" | "team_id">[];
      const weekSlots = (slotsRes.data ?? []) as Pick<TimeSlotRow, "id" | "name" | "sort_order">[];
      const weekTeams = (teamsRes.data ?? []) as Pick<ScheduleTeamRow, "id" | "name">[];
      const riderMap = new Map(riders.map((rider) => [rider.rider_id, rider]));
      const nameCounts = riders.reduce<Map<string, number>>((counts, rider) => {
        counts.set(rider.name, (counts.get(rider.name) ?? 0) + 1);
        return counts;
      }, new Map());
      const riderLabel = (rider: Pick<RiderRow, "rider_id" | "name">) =>
        (nameCounts.get(rider.name) ?? 0) > 1 ? `${rider.name}（${rider.rider_id}）` : rider.name;
      const days = buildDaysFromRange(week.start_date, week.end_date);
      const byTeamAndDay = new Map<string, Set<string>>();
      const selectedSlotIdsByRider = new Map<string, Set<string>>();
      const scheduledRiderIds = new Set<string>();
      const restedRiderIds = new Set<string>();

      for (const schedule of weekSchedules) {
        const rider = riderMap.get(schedule.rider_id);
        if (!rider) continue;
        if (schedule.slot_id === null) {
          restedRiderIds.add(schedule.rider_id);
          const key = `${rider.team_id}:${schedule.work_date}`;
          const riderIds = byTeamAndDay.get(key) ?? new Set<string>();
          riderIds.add(schedule.rider_id);
          byTeamAndDay.set(key, riderIds);
        } else if (schedule.is_selected) {
          scheduledRiderIds.add(schedule.rider_id);
          const slotIds = selectedSlotIdsByRider.get(schedule.rider_id) ?? new Set<string>();
          slotIds.add(schedule.slot_id);
          selectedSlotIdsByRider.set(schedule.rider_id, slotIds);
        }
      }

      const sortedLabels = (riderIds: Iterable<string>) => Array.from(riderIds)
        .map((riderId) => riderMap.get(riderId))
        .filter((rider): rider is Pick<RiderRow, "rider_id" | "name" | "team_id"> => Boolean(rider))
        .map(riderLabel)
        .sort((a, b) => a.localeCompare(b, "zh-CN"));
      const ridersText = (riderIds: Iterable<string>) => {
        const values = sortedLabels(riderIds);
        return values.length > 0 ? values.join("、") : "无";
      };
      const teamIdsWithRiders = new Set(riders.map((rider) => rider.team_id));
      const knownTeamIds = new Set(weekTeams.map((team) => team.id));
      const teamSections: Pick<ScheduleTeamRow, "id" | "name">[] = [
        ...weekTeams.filter((team) => teamIdsWithRiders.has(team.id)),
        ...Array.from(teamIdsWithRiders)
          .filter((teamId) => !knownTeamIds.has(teamId))
          .map((teamId) => ({ id: teamId, name: "未命名小队" })),
      ];
      const lines = [
        "排休表预览",
        `排班周：${week.name || formatWeekRange(week.start_date, week.end_date)}`,
        `${week.start_date} ~ ${week.end_date}`,
        ...teamSections.flatMap((team) => {
          const teamRiders = riders.filter((rider) => rider.team_id === team.id);
          const slotGroups = new Map<string, { slotIds: string[]; riderIds: Set<string> }>();
          for (const rider of teamRiders) {
            const selectedSlotIds = selectedSlotIdsByRider.get(rider.rider_id);
            if (!selectedSlotIds?.size) continue;
            const slotIds = weekSlots.filter((slot) => selectedSlotIds.has(slot.id)).map((slot) => slot.id);
            const key = slotIds.join("|");
            const group = slotGroups.get(key) ?? { slotIds, riderIds: new Set<string>() };
            group.riderIds.add(rider.rider_id);
            slotGroups.set(key, group);
          }
          const sortedSlotGroups = Array.from(slotGroups.values()).sort((a, b) => {
            const commonLength = Math.min(a.slotIds.length, b.slotIds.length);
            for (let index = 0; index < commonLength; index += 1) {
              const aOrder = weekSlots.findIndex((slot) => slot.id === a.slotIds[index]);
              const bOrder = weekSlots.findIndex((slot) => slot.id === b.slotIds[index]);
              if (aOrder !== bOrder) return aOrder - bOrder;
            }
            return a.slotIds.length - b.slotIds.length;
          });
          const unscheduledRiderIds = teamRiders
            .filter((rider) => !scheduledRiderIds.has(rider.rider_id) && !restedRiderIds.has(rider.rider_id))
            .map((rider) => rider.rider_id);
          const unrestedRiderIds = teamRiders
            .filter((rider) => !restedRiderIds.has(rider.rider_id))
            .map((rider) => rider.rider_id);
          return [
            "",
            `【小队：${team.name}】`,
            `骑手人数：${teamRiders.length}人`,
            "",
            "休息日",
            ...days.map((day) => {
              const riderIds = byTeamAndDay.get(`${team.id}:${day.key}`) ?? new Set<string>();
              return `${day.weekdayLabel}（${riderIds.size}人）：${ridersText(riderIds)}`;
            }),
            "",
            "出勤时段",
            ...(sortedSlotGroups.length > 0
              ? sortedSlotGroups.map((group) => {
                const slotNames = group.slotIds
                  .map((slotId) => weekSlots.find((slot) => slot.id === slotId)?.name)
                  .filter(Boolean)
                  .join("、");
                return `${slotNames}（${group.riderIds.size}人）：${ridersText(group.riderIds)}`;
              })
              : ["无（0人）：无"]),
            "",
            "未完成项目",
            `暂未排班（${unscheduledRiderIds.length}人）：${ridersText(unscheduledRiderIds)}`,
            `暂未排休（${unrestedRiderIds.length}人）：${ridersText(unrestedRiderIds)}`,
          ];
        }),
      ];
      const blob = new Blob([`\uFEFF${lines.join("\r\n")}`], { type: "text/plain;charset=utf-8" });
      const fileName = `${week.name || formatWeekRange(week.start_date, week.end_date)}-排休表预览.txt`;
      downloadBlob(blob, fileName);
      setMessage("排休表预览已导出");
    } catch (err: unknown) {
      setMessage(`导出失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally {
      setExportingWeekId(null);
    }
  }

  useEffect(() => {
    async function load() {
      setLoadingWeeks(true);
      const [weeksRes, teamsRes, snapshotsRes] = await Promise.all([
        supabase.from("schedule_weeks").select("*").order("created_at", { ascending: false }),
        supabase.from("schedule_teams").select("week_id"),
        supabase.from("week_import_snapshots").select("week_id"),
      ]);
      if (weeksRes.data) {
        const upcomingWeeks = weeksRes.data.filter((week) => week.start_date >= getTodayKey());
        setWeeks(upcomingWeeks);
        const savedWeekId = typeof window !== "undefined" ? localStorage.getItem("admin-selected-week-id") : null;
        const savedWeek = savedWeekId ? upcomingWeeks.find((w) => w.id === savedWeekId) : null;
        setActiveWeek(savedWeek ?? upcomingWeeks.find((w) => w.is_active) ?? upcomingWeeks[0] ?? null);
      }
      if (teamsRes.data) {
        setTeamCountsByWeek(teamsRes.data.reduce<Record<string, number>>((counts, team) => {
          counts[team.week_id] = (counts[team.week_id] ?? 0) + 1;
          return counts;
        }, {}));
      }
      if (snapshotsRes.data) {
        setImportedWeekIds(new Set(snapshotsRes.data.map((snapshot) => snapshot.week_id)));
      }
      setLoadingWeeks(false);
    }
    void load();
  }, []);

  useEffect(() => {
    const requestId = ++overviewRequestRef.current;
    let cancelled = false;

    resetSelection();
    setQuickFilter(null);
    setShowPendingOnly(false);
    setSearchText("");
    setGroupFilter("");
    setApplySlotIds([]);
    setBulkRestDate("");
    setLoadedOverviewWeekId(null);

    if (!activeWeek) {
      setSlots([]);
      setSchedules([]);
      setLimits({});
      setRiderMap({});
      setTeams([]);
      setOverviewLoading(false);
      return () => { cancelled = true; };
    }

    setOverviewLoading(true);
    const curWeek = activeWeek;
    async function loadWeek() {
      try {
        const [slotsRes, weekSchedules, limitsRes, ridersRes, teamsRes] = await Promise.all([
          supabase.from("time_slots").select("*").eq("week_id", curWeek.id).order("sort_order"),
          fetchAllWeekSchedules(curWeek.id),
          supabase.from("rest_day_limits").select("team_id,rest_date,max_slots").eq("week_id", curWeek.id),
          supabase.from("riders").select("*").eq("week_id", curWeek.id),
          supabase.from("schedule_teams").select("*").eq("week_id", curWeek.id).order("name"),
        ]);
        if (cancelled || requestId !== overviewRequestRef.current || activeWeekIdRef.current !== curWeek.id) return;

        const loadError = slotsRes.error ?? limitsRes.error ?? ridersRes.error ?? teamsRes.error;
        if (loadError) throw loadError;

        setSlots(slotsRes.data ?? []);
        setSchedules(weekSchedules);
        setLimits((limitsRes.data ?? []).reduce<Record<string, number>>((acc, row) => {
            acc[`${row.team_id}:${row.rest_date}`] = row.max_slots;
            return acc;
          }, {}));
        setRiderMap((ridersRes.data ?? []).reduce<Record<string, RiderRow>>((acc, r) => { acc[r.rider_id] = r; return acc; }, {}));
        setTeams(teamsRes.data ?? []);
        setLoadedOverviewWeekId(curWeek.id);
        setOverviewLoading(false);
      } catch (err: unknown) {
        if (cancelled || requestId !== overviewRequestRef.current || activeWeekIdRef.current !== curWeek.id) return;
        setOverviewLoading(false);
        setMessage(`排班总览加载失败：${err instanceof Error ? err.message : "未知错误"}`);
      }
    }
    void loadWeek();
    return () => { cancelled = true; };
  }, [activeWeek, resetSelection]);

  useEffect(() => {
    if (!message) return;
    const t = window.setTimeout(() => setMessage(null), 3000);
    return () => window.clearTimeout(t);
  }, [message]);

  useEffect(() => {
    let scheduleRefreshTimer: number | null = null;

    function refreshWeekSchedules() {
      if (!activeWeek) return;
      if (scheduleRefreshTimer !== null) window.clearTimeout(scheduleRefreshTimer);

      scheduleRefreshTimer = window.setTimeout(async () => {
        try {
          const data = await fetchAllWeekSchedules(activeWeek.id);
          if (activeWeekIdRef.current === activeWeek.id) setSchedules(data);
        } catch (err: unknown) {
          if (activeWeekIdRef.current === activeWeek.id) {
            setMessage(`排班总览刷新失败：${err instanceof Error ? err.message : "未知错误"}`);
          }
        }
      }, 300);
    }

    const channel = supabase
      .channel(`admin-sync-${activeWeek?.id ?? "none"}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "schedule_weeks" }, async () => {
        const { data } = await supabase.from("schedule_weeks").select("*").order("created_at", { ascending: false });
        if (data) {
          const upcomingWeeks = data.filter((week) => week.start_date >= getTodayKey());
          setWeeks(upcomingWeeks);
          setActiveWeek((cur) => upcomingWeeks.find((w) => w.id === cur?.id) ?? upcomingWeeks.find((w) => w.is_active) ?? upcomingWeeks[0] ?? null);
        }
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "time_slots" }, async () => {
        if (!activeWeek) return;
        const { data } = await supabase.from("time_slots").select("*").eq("week_id", activeWeek.id).order("sort_order");
        if (data && activeWeekIdRef.current === activeWeek.id) setSlots(data);
      })
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "rider_schedules", filter: activeWeek ? `week_id=eq.${activeWeek.id}` : undefined }, refreshWeekSchedules)
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "rider_schedules", filter: activeWeek ? `week_id=eq.${activeWeek.id}` : undefined }, refreshWeekSchedules)
      .on("postgres_changes", { event: "DELETE", schema: "public", table: "rider_schedules" }, (payload) => {
        const deletedWeekId = (payload.old as { week_id?: string }).week_id;
        if (!deletedWeekId || deletedWeekId === activeWeek?.id) refreshWeekSchedules();
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "rest_day_limits", filter: activeWeek ? `week_id=eq.${activeWeek.id}` : undefined }, async () => {
        if (!activeWeek) return;
        const { data } = await supabase.from("rest_day_limits").select("team_id,rest_date,max_slots").eq("week_id", activeWeek.id);
        if (data && activeWeekIdRef.current === activeWeek.id) setLimits(data.reduce<Record<string, number>>((acc, row) => {
          acc[`${row.team_id}:${row.rest_date}`] = row.max_slots;
          return acc;
        }, {}));
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "riders", filter: activeWeek ? `week_id=eq.${activeWeek.id}` : undefined }, async () => {
        if (!activeWeek) return;
        const { data } = await supabase.from("riders").select("*").eq("week_id", activeWeek.id);
        if (data && activeWeekIdRef.current === activeWeek.id) setRiderMap(data.reduce<Record<string, RiderRow>>((acc, r) => { acc[r.rider_id] = r; return acc; }, {}));
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "schedule_teams", filter: activeWeek ? `week_id=eq.${activeWeek.id}` : undefined }, async () => {
        if (!activeWeek) return;
        const { data } = await supabase.from("schedule_teams").select("*").eq("week_id", activeWeek.id).order("name");
        if (data && activeWeekIdRef.current === activeWeek.id) {
          setTeams(data);
          setTeamCountsByWeek((current) => ({ ...current, [activeWeek.id]: data.length }));
        }
      })
      .subscribe();
    // Snapshots are private after login is enabled; refresh their status through
    // the authenticated backend instead of an anonymous realtime subscription.
    const snapshotRefreshTimer = window.setInterval(async () => {
      if (document.visibilityState !== "visible") return;
      const { data } = await supabase.from("week_import_snapshots").select("week_id");
      if (data) setImportedWeekIds(new Set(data.map((snapshot) => snapshot.week_id)));
    }, 30_000);
    return () => {
      if (scheduleRefreshTimer !== null) window.clearTimeout(scheduleRefreshTimer);
      window.clearInterval(snapshotRefreshTimer);
      void supabase.removeChannel(channel);
    };
  }, [activeWeek]);

  async function saveWeek(week: ScheduleWeekRow) {
    if (!week.start_date || !week.end_date) { setMessage("请完整填写起止日期。"); return; }
    setSavingWeekId(week.id);
    setMessage(null);
    const isDraft = week.id.startsWith("draft-");
    const payload = {
      ...(isDraft ? {} : { id: week.id }),
      start_date: week.start_date,
      end_date: week.end_date,
      is_active: week.is_active,
      show_feedback_entry: week.show_feedback_entry ?? false,
      required_slots: week.required_slots ?? 1,
      default_slot_ids: week.default_slot_ids,
    };
    const { data, error } = await supabase.from("schedule_weeks").upsert(payload).select("id").single();
    if (error) { setSavingWeekId(null); setMessage(error.message); return; }
    const newWeekId = data?.id ?? week.id;

    if (isDraft) {
      const sourceWeek = weeks.filter((w) => !w.id.startsWith("draft-")).sort((a, b) => b.end_date.localeCompare(a.end_date))[0];
      if (sourceWeek) {
        const { data: hasSlots } = await supabase.from("time_slots").select("id").eq("week_id", sourceWeek.id).limit(1).maybeSingle();
        if (hasSlots) {
          await supabase.rpc("clone_week_slots", { p_source_week_id: sourceWeek.id, p_target_week_id: newWeekId });
        }
      }
      setWeeks((cur) => cur.filter((w) => w.id !== week.id));
    }

    setSavingWeekId(null);
    setMessage("排休周已保存。");
  }

  async function deleteWeek(weekId: string) {
    setSavingWeekId(weekId);
    setMessage(null);
    if (weekId.startsWith("draft-")) {
      const remainingWeeks = weeks.filter((week) => week.id !== weekId);
      setWeeks(remainingWeeks);
      if (activeWeek?.id === weekId) {
        const nextWeek = remainingWeeks.find((week) => week.is_active) ?? remainingWeeks[0] ?? null;
        setActiveWeek(nextWeek);
        if (nextWeek) localStorage.setItem("admin-selected-week-id", nextWeek.id);
        else localStorage.removeItem("admin-selected-week-id");
      }
      setSavingWeekId(null);
      setShowDeleteConfirm(null);
      return;
    }
    const { data: importSnapshot, error: snapshotError } = await supabase
      .from("week_import_snapshots")
      .select("original_file_path")
      .eq("week_id", weekId)
      .maybeSingle();
    if (snapshotError) {
      setSavingWeekId(null);
      setMessage(snapshotError.message);
      return;
    }

    const originalFilePath = typeof importSnapshot?.original_file_path === "string"
      ? importSnapshot.original_file_path
      : null;
    if (originalFilePath) {
      const { error: fileError } = await supabase.storage
        .from("xls-templates")
        .remove([originalFilePath]);
      if (fileError) {
        setSavingWeekId(null);
        setMessage(`原始 XLS 删除失败：${fileError.message}`);
        return;
      }
    }

    await supabase.from("rest_day_limits").delete().eq("week_id", weekId);
    const { error } = await supabase.from("schedule_weeks").delete().eq("id", weekId);
    setSavingWeekId(null);
    if (error) { setMessage(error.message); return; }
    const remainingWeeks = weeks.filter((week) => week.id !== weekId);
    setWeeks(remainingWeeks);
    setImportedWeekIds((current) => {
      const next = new Set(current);
      next.delete(weekId);
      return next;
    });
    setTeamCountsByWeek((current) => {
      const next = { ...current };
      delete next[weekId];
      return next;
    });
    if (activeWeek?.id === weekId) {
      const nextWeek = remainingWeeks.find((week) => week.is_active) ?? remainingWeeks[0] ?? null;
      setActiveWeek(nextWeek);
      if (nextWeek) localStorage.setItem("admin-selected-week-id", nextWeek.id);
      else localStorage.removeItem("admin-selected-week-id");
    }
    setShowDeleteConfirm(null);
    setMessage("排休周已删除。");
  }

  async function handleCreateWeek() {
    const startDate = newWeekStart.trim();
    const endDate = newWeekEnd.trim();
    if (!newWeekName.trim() || !startDate || !endDate) {
      setMessage("请填写完整的名称和日期");
      return;
    }
    if (!isValidDateKey(startDate)) {
      setMessage("请输入有效的开始日期，格式为 YYYY-MM-DD");
      return;
    }
    if (!isValidDateKey(endDate)) {
      setMessage("请输入有效的结束日期，格式为 YYYY-MM-DD");
      return;
    }
    if (endDate < startDate) {
      setMessage("结束日期不能早于开始日期");
      return;
    }
    setCreating(true);
    setMessage(null);
    const { data, error } = await supabase.from("schedule_weeks").insert({
      name: newWeekName.trim(),
      start_date: startDate,
      end_date: endDate,
      is_active: true,
      show_feedback_entry: newShowFeedbackEntry,
      required_slots: 1,
    }).select().single();
    setCreating(false);
    if (error) {
      setMessage(error.message);
      return;
    }
    if (data) {
      const isHistorical = data.start_date < getTodayKey();
      if (!isHistorical) {
        setWeeks((cur) => [data, ...cur]);
      }
      setShowCreateModal(false);
      setNewWeekName("");
      setNewWeekStart("");
      setNewWeekEnd("");
      setNewShowFeedbackEntry(false);
      setMessage(isHistorical ? "排班周已创建，可在历史排班中查看" : "排休周已创建，点击编辑配置进行详细设置");
    }
  }

  const overviewReady = Boolean(
    activeWeek
    && !overviewLoading
    && loadedOverviewWeekId === activeWeek.id,
  );

  return (
    <main className="page-container admin-page">
      {importWeek ? (
        <ImportWeekDialog
          week={importWeek}
          onClose={() => setImportWeek(null)}
          onImported={(importMessage, attendance) => {
            setMessage(importMessage);
            setImportedWeekIds((current) => new Set(current).add(importWeek.id));
            setWeeks((current) => current.map((week) => week.id === importWeek.id
              ? { ...week, slot_attendance_standard: attendance } : week));
            setImportWeek(null);
            if (activeWeek?.id === importWeek.id) {
              setOverviewLoading(true);
              setLoadedOverviewWeekId(null);
              setActiveWeek({ ...activeWeek, slot_attendance_standard: attendance });
            }
          }}
        />
      ) : null}
      {exportingWeekId ? (
        <div className="export-overlay" role="dialog" aria-modal="true" aria-labelledby="export-progress-title">
          <div className="export-progress">
            <div className="spinner" aria-hidden="true" />
            <strong id="export-progress-title">正在导出 XLS</strong>
            <span>正在整理排班数据并生成文件，请稍候</span>
          </div>
        </div>
      ) : null}
      {exportChoiceWeek ? (
        <div className="overlay" onClick={() => setExportChoiceWeek(null)}>
          <div
            className="export-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="export-choice-title"
            onClick={(event) => event.stopPropagation()}
          >
            <header className="export-dialog-header">
              <div>
                <h2 id="export-choice-title">导出内容</h2>
                <p>{exportChoiceWeek.name || formatWeekRange(exportChoiceWeek.start_date, exportChoiceWeek.end_date)}</p>
              </div>
              <button className="icon-button" type="button" aria-label="关闭" title="关闭" onClick={() => setExportChoiceWeek(null)}>×</button>
            </header>
            <div className="export-dialog-body">
              <button
                className="export-choice-button"
                type="button"
                onClick={() => {
                  const week = exportChoiceWeek;
                  setExportChoiceWeek(null);
                  void handleRestPreviewExport(week);
                }}
              >
                <span className="export-choice-icon" aria-hidden="true">
                  <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                    <polyline points="14 2 14 8 20 8" />
                    <line x1="8" y1="13" x2="16" y2="13" />
                    <line x1="8" y1="17" x2="16" y2="17" />
                  </svg>
                </span>
                <span className="export-choice-copy">
                  <strong>排休表预览</strong>
                  <span>下载排休、时段及未完成项目汇总</span>
                </span>
                <span className="export-choice-arrow" aria-hidden="true">
                  <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="9 18 15 12 9 6" />
                  </svg>
                </span>
              </button>
              <button
                className="export-choice-button"
                type="button"
                onClick={() => {
                  const week = exportChoiceWeek;
                  setExportChoiceWeek(null);
                  void handleXlsExport(week);
                }}
              >
                <span className="export-choice-icon" aria-hidden="true">
                  <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="3" y="3" width="18" height="18" rx="2" />
                    <line x1="3" y1="9" x2="21" y2="9" />
                    <line x1="3" y1="15" x2="21" y2="15" />
                    <line x1="9" y1="3" x2="9" y2="21" />
                    <line x1="15" y1="3" x2="15" y2="21" />
                  </svg>
                </span>
                <span className="export-choice-copy">
                  <strong>骑手时段意愿</strong>
                  <span>下载原有骑手时段意愿 XLS</span>
                </span>
                <span className="export-choice-arrow" aria-hidden="true">
                  <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="9 18 15 12 9 6" />
                  </svg>
                </span>
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {message ? <div className="toast-pill">{message}</div> : null}

      {/* 排班周配置 */}
      <section className="admin-section">
        <div className="section-header">
          <div>
            <h2>排班周配置</h2>
            <p>点击卡片切换排班总览</p>
          </div>
          <div className="section-header-actions">
            <button className="history-entry" type="button" onClick={() => router.push("/admin/history")}>历史排班</button>
            <button className="btn-primary btn-sm" type="button" onClick={() => setShowCreateModal(true)}>+ 新增一周</button>
          </div>
        </div>
        {loadingWeeks ? (
          <div className="loading-spinner"><div className="spinner" /><span>加载中...</span></div>
        ) : weeks.length === 0 ? (
          <div className="empty-state">暂无当前排班周，开始日期早于今天的排班周请前往历史排班查看。</div>
        ) : (
          <div className="config-grid">
            {weeks.map((week) => (
              <div
                className={`config-card week-config-card ${activeWeek?.id === week.id ? "active-card" : ""}`}
                key={week.id}
                onClick={(e) => {
                  if (!(e.target as HTMLElement).closest("button") && !(e.target as HTMLElement).closest("input")) {
                    if (activeWeek?.id !== week.id) {
                      setOverviewLoading(true);
                      setLoadedOverviewWeekId(null);
                    }
                    setActiveWeek(week);
                    localStorage.setItem("admin-selected-week-id", week.id);
                  }
                }}
              >
                <button
                  className="btn-ghost btn-danger card-delete-btn"
                  type="button"
                  disabled={savingWeekId === week.id}
                  onClick={(e) => { e.stopPropagation(); setShowDeleteConfirm(week.id); }}
                >
                  删除
                </button>
                <div className="input-group admin-week-card-head">
                  <strong className="card-title">{week.name || formatWeekRange(week.start_date, week.end_date)}</strong>
                  <span className="card-subtitle">
                    {week.start_date} ~ {week.end_date}
                  </span>
                  <span className="week-meta-line">
                    {teamCountsByWeek[week.id] ?? 1} 个小队
                  </span>
                </div>
                <div className="card-link-row">
                  <span className="card-link">
                    {typeof window !== "undefined" ? `${window.location.origin}/week/${week.id}` : `/week/${week.id}`}
                  </span>
                  <button
                    className="btn-ghost card-copy-btn"
                    type="button"
                    onClick={(e) => { e.stopPropagation(); void navigator.clipboard.writeText(`${window.location.origin}/week/${week.id}`); setMessage("链接已复制"); }}
                    title="复制"
                  >
                    复制
                  </button>
                </div>
                <div className="week-card-actions">
                  <button
                    className="btn-primary btn-sm"
                    type="button"
                    onClick={(e) => { e.stopPropagation(); router.push(`/admin/${week.id}`); }}
                  >
                    编辑配置
                  </button>
                  {importedWeekIds.has(week.id) ? (
                    <button
                      className="btn-ghost btn-sm btn-export"
                      type="button"
                      disabled={exportingWeekId === week.id}
                      onClick={(e) => { e.stopPropagation(); setExportChoiceWeek(week); }}
                    >
                      {exportingWeekId === week.id ? (
                        <>
                          <span className="mini-spinner" aria-hidden="true" />
                          导出中...
                        </>
                      ) : (
                        <>
                          <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                            <polyline points="7 10 12 15 17 10" />
                            <line x1="12" y1="15" x2="12" y2="3" />
                          </svg>
                          导出
                        </>
                      )}
                    </button>
                  ) : (
                    <button
                      className="btn-ghost btn-sm"
                      type="button"
                      onClick={(e) => { e.stopPropagation(); setImportWeek(week); }}
                    >
                      导入数据
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 排班总览 */}
      {activeWeek ? (
        <section className="admin-section">
          <div className="section-header overview-section-header">
            <div>
              <h2>排班总览</h2>
              <p>{formatWeekRange(activeWeek.start_date, activeWeek.end_date)}</p>
            </div>
            {overviewReady ? (
              <div className="overview-summary-panel">
                <div className="overview-quick-stats">
                  <div className="overview-stat">
                    <span>已排班</span>
                    <strong>{namesWithShifts.size}/{weekRiders.length}</strong>
                  </div>
                  <div className="overview-stat">
                    <span>已排休</span>
                    <strong>{restedRiderCount}/{weekRiders.length}</strong>
                  </div>
                  <div className={`overview-stat ${configuredRestSlotCount === weekRiders.length ? "" : "mismatch"}`}>
                    <span>已配置休息名额</span>
                    <strong>{configuredRestSlotCount}/{weekRiders.length}</strong>
                  </div>
                </div>
              </div>
            ) : <span className="overview-header-loading">加载中...</span>}
          </div>
          {!overviewReady ? (
            <div className="overview-loading" role="status" aria-live="polite">
              <div className="spinner" aria-hidden="true" />
              <span>正在加载该排班周的总览</span>
            </div>
          ) : (
            <>
          {weekRiders.length === 0 ? <p className="admin-empty-note">暂无骑手名单，请导入 XLS</p> : null}

          {requestSummaries.length > 0 ? (
            <>
              <div className={`bulk-panel ${showAdvancedTools ? "expanded" : "collapsed"}`}>
                <div className="bulk-panel-top">
                  <div className="bulk-panel-label">
                    <strong>排班工具</strong>
                    <span>筛选与批量处理</span>
                  </div>
                  <div className="admin-tools-actions">
                    <button
                      className="btn-primary btn-sm"
                      type="button"
                      onClick={requestCompleteWeek}
                      disabled={completeLoading}
                    >
                      {completeLoading ? "处理中..." : "自动补全排班"}
                    </button>
                    <button
                      className="btn-secondary btn-sm"
                      type="button"
                      aria-expanded={showAdvancedTools}
                      onClick={() => setShowAdvancedTools((current) => !current)}
                    >
                      {showAdvancedTools ? "收起" : "展开更多"}
                    </button>
                  </div>
                </div>

                <div className="filter-chips">
                    {([
                      { key: "random", label: "随机待安排" },
                      { key: "unselected", label: "未选择待安排" },
                      { key: "noRest", label: "缺排休" },
                      { key: "incomplete", label: "时段不足" },
                    ] as { key: QuickFilterKey; label: string }[]).map(({ key, label }) => (
                      <button
                        key={key}
                        className={`chip ${quickFilter === key ? "chip-active" : ""}`}
                        type="button"
                        onClick={() => applyQuickFilter(key)}
                      >
                        {label}
                        <small className="chip-count">（{riderIdsByFilter[key].length}）</small>
                      </button>
                    ))}
                </div>

                <div className="filter-bar">
                  <input
                    className="filter-input"
                    type="text"
                    placeholder="搜索骑手姓名（支持多个姓名）..."
                    value={searchText}
                    onChange={(e) => setSearchText(e.target.value)}
                  />
                  <select
                    className="filter-select"
                    value={groupFilter}
                    onChange={(e) => setGroupFilter(e.target.value)}
                  >
                    <option value="">全部组别</option>
                    {groups.map((g) => (
                      <option key={g.id} value={g.id}>{g.name}</option>
                    ))}
                  </select>
                  <label className="admin-filter-toggle">
                    <input
                      type="checkbox"
                      checked={showPendingOnly}
                      onChange={(event) => setShowPendingOnly(event.target.checked)}
                    />
                    只看未完成
                    <span>（{weekRiders.filter((rider) => (riderStatusMap[rider.rider_id]?.missingDays ?? 0) > 0).length}）</span>
                  </label>
                  {(searchText || groupFilter || showPendingOnly || quickFilter) ? (
                    <button className="btn-ghost btn-sm" type="button" onClick={() => { setSearchText(""); setGroupFilter(""); setShowPendingOnly(false); setQuickFilter(null); }}>
                      清除筛选
                    </button>
                  ) : null}
                  <span className="admin-filter-count">
                    筛选 {filteredRequestSummaries.length}/{requestSummaries.length} 人
                  </span>
                </div>

                <div className="bulk-actions-grid">
                  <div className="bulk-action-card">
                    <div>
                      <h4>套用指定时段</h4>
                      <p>虚线边框为未开启时段，骑手端不可选，管理端可以套用。</p>
                    </div>
                    {applicableSlots.length > 0 && (
                      <div className="inline-input inline-input-chips">
                        {applicableSlots.map((slot) => (
                          <button
                            key={slot.id}
                            className={`chip ${applySlotIds.includes(slot.id) ? "chip-active" : ""} ${!slot.is_selectable ? "chip-unselectable" : ""}`}
                            type="button"
                            onClick={() => setApplySlotIds((current) => current.includes(slot.id)
                              ? current.filter((id) => id !== slot.id)
                              : [...current, slot.id])}
                          >
                            {slot.name}
                          </button>
                        ))}
                      </div>
                    )}
                    <footer>
                      <div className="bulk-meta">{applySlotIds.length > 0
                        ? `已选：${applySlotIds.map((id) => slotMap[id]?.name).filter(Boolean).join("、")}`
                        : "请选择时段"}</div>
                      <button
                        className="btn-primary btn-sm"
                        type="button"
                        onClick={requestApplySlot}
                        disabled={bulkLoading || applySlotIds.length === 0}
                      >
                        {pendingAction === "apply-slot" ? "处理中..." : "套用"}
                      </button>
                    </footer>
                  </div>
                  <div className="bulk-action-card">
                    <div>
                      <h4>批量设为排休</h4>
                      <p>指定日期，一键为选中骑手安排排休</p>
                    </div>
                    <div className="inline-input">
                      <input type="date" value={bulkRestDate} onChange={(e) => setBulkRestDate(e.target.value)} />
                      <span className="bulk-note">先选择日期再执行</span>
                    </div>
                    <footer>
                      <div className="bulk-meta">名额会自动校验</div>
                      <button
                        className="btn-primary btn-sm"
                        type="button"
                        onClick={() => void handleBulkAction("set-rest")}
                        disabled={bulkLoading || !bulkRestDate}
                      >
                        {pendingAction === "set-rest" ? "处理中..." : "安排排休"}
                      </button>
                    </footer>
                  </div>
                  <div className="bulk-action-card">
                    <div>
                      <h4>取消排休</h4>
                      <p>清除选中骑手的排休记录，可选特定日期或整周</p>
                    </div>
                    <div className="inline-input">
                      <input type="date" value={bulkRestDate} onChange={(e) => setBulkRestDate(e.target.value)} placeholder="可选" />
                      <span className="bulk-note">留空 = 清除整周排休</span>
                    </div>
                    <footer>
                      <div className="bulk-meta">批量快速恢复出勤</div>
                      <button
                        className="btn-secondary btn-sm"
                        type="button"
                        onClick={() => void handleBulkAction("clear-rest")}
                        disabled={bulkLoading}
                      >
                        {pendingAction === "clear-rest" ? "处理中..." : "取消排休"}
                      </button>
                    </footer>
                  </div>
                  <div className="bulk-action-card">
                    <div>
                      <h4>清空排班</h4>
                      <p>移除选中骑手本周所有排班记录，并重置提交状态</p>
                    </div>
                    <footer>
                      <div className="bulk-meta">骑手可重新选择</div>
                      <button
                        className="btn-secondary btn-sm"
                        type="button"
                        onClick={requestClearSchedules}
                        disabled={bulkLoading}
                      >
                        {pendingAction === "clear-schedules" ? "处理中..." : "清空排班"}
                      </button>
                    </footer>
                  </div>
                </div>
              </div>

              {filteredRequestSummaries.length > 0 ? (
              <div className="table-wrapper">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th>
                        <input
                          ref={masterSelectRef}
                          type="checkbox"
                          onChange={(e) => {
                            if (e.target.checked) {
                              const allIds = filteredRequestSummaries.map((item) => item.riderId);
                              setSelectedRiderIds(new Set(allIds));
                            } else {
                              resetSelection();
                            }
                          }}
                        />
                      </th>
                      <th>骑手 ({filteredRequestSummaries.length}人)</th>
                      {weekDays.map((day) => {
                      const rc = restCounts[day.key] ?? { used: 0, limit: 0 };
                      const full = rc.used >= rc.limit;
                      const staffingRate = restRateRiderCount > 0
                        ? (((restRateRiderCount - rc.limit) / restRateRiderCount) * 100).toFixed(2)
                        : "0.00";
                      const dayRates = dailySlotSelectionRates.find((item) => item.date === day.key);
                      const topSlots = dayRates
                        ? [...dayRates.slots].sort((a, b) => b.selectedCount - a.selectedCount).slice(0, 2)
                        : [];
                      return (
                        <th key={day.key} className="day-header">
                          <span className="day-header-date-line">
                            <span className="day-header-label">{day.weekdayLabel}</span>
                            <span className="day-header-date">{day.shortDate}</span>
                          </span>
                          <span className="day-header-metrics">
                            <span>排 {staffingRate}%</span>
                            <span>休 <strong className={full ? "rest-full" : ""}>{rc.used}/{rc.limit}</strong></span>
                          </span>
                          {topSlots.length > 0 ? (
                            <span className="day-header-slot-rates" aria-label="当日已选时段占比前两名">
                              {topSlots.map((slot) => (
                                <span key={slot.id} aria-label={`${slot.name} ${slot.rate}%`}>
                                  {Array.from(slot.name.trim())[0] ?? "-"}{slot.rate}%
                                </span>
                              ))}
                            </span>
                          ) : null}
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {filteredRequestSummaries.map((item) => {
                    const status = riderStatusMap[item.riderId];
                    const isSelected = selectedRiderIds.has(item.riderId);
                    return (
                      <tr key={item.riderId} className={isSelected ? "is-selected" : undefined}>
                        <td>
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => toggleRiderSelection(item.riderId)}
                          />
                        </td>
                        <td>
                          <div className="rider-cell">
                            <span className="rider-name">{item.riderName}</span>
                            <span className="rider-team-label">{item.riderId}</span>
                            <span className="rider-team-label">
                              {teams.find((team) => team.id === riderMap[item.riderId]?.team_id)?.name ?? "默认小队"}
                            </span>
                            {status ? (
                              <div className="rider-status">
                                <span className={`rider-status-badge mode-${status.preferenceMode === "random" ? "random" : status.preferenceMode === "specified" ? "specified" : "none"}`}>
                                  {status.preferenceMode === "random"
                                    ? status.hasRest ? "随机·已安排" : "随机·待安排"
                                    : status.preferenceMode === "specified"
                                      ? "指定排休"
                                      : status.preferenceMode === "work_only"
                                        ? "仅提交出勤"
                                        : "尚未选择"}
                                </span>
                                <span className={`rider-status-badge ${status.hasRest ? "has-rest" : "no-rest"}`}>
                                  {status.hasRest ? "已有排休" : status.preferenceMode === "work_only" ? "不排休" : "缺排休"}
                                </span>
                                <span className="rider-slots">
                                  {status.totalSelected}/{status.totalEntries * (activeWeek?.required_slots ?? 0)} 时段
                                </span>
                              </div>
                            ) : null}
                          </div>
                        </td>
                        {item.dayTexts.map((text, i) => {
                          const state = text.substring(text.indexOf(" ") + 1);
                          let cls = "work";
                          if (state === "排休") cls = "rest";
                          if (state === "未生成" || state === "未选") cls = "missing";
                          return (
                            <td key={i}>
                              {cls === "work" ? (
                                <div className="shift-badges" title={state}>
                                  {state.split("、").map((slotName, slotIndex) => (
                                    <span className="status-badge work" key={`${slotName}-${slotIndex}`}>{slotName}</span>
                                  ))}
                                </div>
                              ) : (
                                <span className={`status-badge ${cls}`}>{state}</span>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
                </table>
              </div>
            ) : (
              <div className="empty-state">未找到匹配的骑手</div>
            )}
            </>
          ) : null}
            </>
          )}
        </section>
      ) : null}

      {showCompleteConfirm && (
        <div className="overlay" onClick={() => { if (!completeLoading) setShowCompleteConfirm(false); }}>
          <div className="confirm-card" onClick={(event) => event.stopPropagation()}>
            <h2>确认自动补全排班</h2>
            <p className="complete-confirm-copy">
              系统会保留已提交的出勤时段和排休信息，并按当前配置完成剩余排班。
            </p>
            <p className="complete-confirm-copy">
              补全时段（必选优先）：{defaultAutoFillSlotNames.length > 0 ? defaultAutoFillSlotNames.join("、") : "未配置"}
            </p>
            <p className="complete-confirm-copy">
              默认排休人数：{pendingRestRiderCount} 人 · 可排名额：{availableRestSlotCount} 人
            </p>
            <div className="complete-team-summary">
              <span className="team-autofill-title">自动补全</span>
              <div className="team-autofill-items">
                {teamAutoFillCounts.map((team) => (
                  <span key={team.id}><strong>{team.name}</strong> {team.riderCount} 人</span>
                ))}
              </div>
            </div>
            <div className="card-actions-row">
              <button className="btn-ghost" type="button" onClick={() => setShowCompleteConfirm(false)} disabled={completeLoading}>取消</button>
              <button className="btn-primary" type="button" onClick={() => void handleCompleteWeek()} disabled={completeLoading}>
                {completeLoading ? "处理中..." : "确认补全"}
              </button>
            </div>
          </div>
        </div>
      )}

      {showClearSchedulesConfirm && (
        <div
          className="overlay"
          onClick={() => {
            if (!bulkLoading) setShowClearSchedulesConfirm(false);
          }}
        >
          <div className="confirm-card" onClick={(event) => event.stopPropagation()}>
            <h2>确认清空排班</h2>
            <p className="complete-confirm-copy">
              确定清空已选 {selectedRiderIds.size} 位骑手的本周排班吗？排休和出勤时段都将被删除，提交状态将重置，骑手可以重新选择。此操作无法撤销。
            </p>
            <div className="card-actions-row">
              <button
                className="btn-ghost"
                type="button"
                onClick={() => setShowClearSchedulesConfirm(false)}
                disabled={bulkLoading}
              >
                取消
              </button>
              <button
                className="btn-primary btn-danger"
                type="button"
                onClick={() => void confirmClearSchedules()}
                disabled={bulkLoading}
              >
                {pendingAction === "clear-schedules" ? "清空中..." : "确认清空"}
              </button>
            </div>
          </div>
        </div>
      )}

      {showApplySlotConfirm && (
        <div
          className="overlay"
          onClick={() => {
            if (!bulkLoading) setShowApplySlotConfirm(false);
          }}
        >
          <div className="confirm-card" onClick={(event) => event.stopPropagation()}>
            <h2>确认套用指定时段</h2>
            <p className="complete-confirm-copy">
              已选 {selectedRiderIds.size} 位骑手：{Array.from(selectedRiderIds).map((riderId) => riderMap[riderId]?.name ?? riderId).join("、")}
            </p>
            <p className="complete-confirm-copy">
              将把非排休日的原有出勤时段替换为：{applySlotIds.map((slotId) => slotMap[slotId]?.name).filter(Boolean).join("、")}。
            </p>
            <p className="complete-confirm-copy">排休日保持不动。</p>
            <div className="card-actions-row">
              <button
                className="btn-ghost"
                type="button"
                onClick={() => setShowApplySlotConfirm(false)}
                disabled={bulkLoading}
              >
                取消
              </button>
              <button
                className="btn-primary"
                type="button"
                onClick={() => void confirmApplySlot()}
                disabled={bulkLoading}
              >
                {pendingAction === "apply-slot" ? "套用中..." : "确认套用"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 删除确认弹窗 */}
      {showDeleteConfirm && (
        <div
          className="overlay"
          onClick={() => {
            if (savingWeekId !== showDeleteConfirm) setShowDeleteConfirm(null);
          }}
        >
          <div className="confirm-card" onClick={(e) => e.stopPropagation()}>
            <h2>确认删除</h2>
            <div className="delete-week-target">
              <strong>{deleteTargetWeek?.name.trim() || "未命名排班周"}</strong>
              {deleteTargetWeek ? (
                <span>{deleteTargetWeek.start_date} ~ {deleteTargetWeek.end_date}</span>
              ) : null}
            </div>
            <p className="delete-week-warning">删除后将无法恢复，确定要删除这个排班周吗？</p>
            <div className="card-actions-row">
              <button
                className="btn-ghost"
                type="button"
                onClick={() => setShowDeleteConfirm(null)}
                disabled={savingWeekId === showDeleteConfirm}
              >
                取消
              </button>
              <button
                className="btn-primary btn-danger"
                type="button"
                onClick={() => deleteWeek(showDeleteConfirm)}
                disabled={savingWeekId === showDeleteConfirm}
              >
                {savingWeekId === showDeleteConfirm ? "删除中..." : "确认删除"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 创建周弹窗 */}
      {showCreateModal && (
        <div className="overlay" onClick={() => setShowCreateModal(false)}>
          <div className="confirm-card create-week-dialog" onClick={(e) => e.stopPropagation()}>
            <h2>创建排班周</h2>
            <div className="input-group">
              <label>排班名称</label>
              <input
                className="clean-input"
                type="text"
                value={newWeekName}
                onChange={(e) => setNewWeekName(e.target.value)}
                placeholder="例如：第一周、A队排班等"
                autoFocus
              />
            </div>
            <div className="input-group">
              <label htmlFor="create-week-start">开始日期</label>
              <ScheduleDatePicker id="create-week-start" label="开始日期" value={newWeekStart} onChange={setNewWeekStart} />
            </div>
            <div className="input-group">
              <label htmlFor="create-week-end">结束日期</label>
              <ScheduleDatePicker
                id="create-week-end"
                label="结束日期"
                value={newWeekEnd}
                minDate={newWeekStart.trim()}
                onChange={setNewWeekEnd}
              />
            </div>
            <label className="switch-label week-feedback-setting" title="开启后，骑手提交排休成功后可以看到“骑手投诉或建议”入口">
              <input type="checkbox" checked={newShowFeedbackEntry} onChange={(e) => setNewShowFeedbackEntry(e.target.checked)} />
              显示投诉或建议入口
              <button className="config-info-wrap" type="button" aria-label="查看骑手提交成功页面示例"
                onClick={(event) => { event.preventDefault(); event.stopPropagation(); setShowFeedbackPreview(true); }}>
                <span className="config-info-icon" aria-hidden="true">i</span>
              </button>
            </label>
            <div className="card-actions-row create-week-actions">
              <button className="btn-ghost" type="button" onClick={() => setShowCreateModal(false)}>取消</button>
              <button className="btn-primary" type="button" onClick={handleCreateWeek} disabled={creating}>
                {creating ? "创建中..." : "创建"}
              </button>
            </div>
          </div>
        </div>
      )}
      {showFeedbackPreview ? (
        <div className="feedback-preview-overlay" role="dialog" aria-modal="true" aria-label="骑手提交成功页面示例" onClick={() => setShowFeedbackPreview(false)}>
          <div className="feedback-preview-card" onClick={(event) => event.stopPropagation()}>
            <button className="feedback-preview-close" type="button" aria-label="关闭示例图片" onClick={() => setShowFeedbackPreview(false)}>×</button>
            <img src="/images/feedback-example.png" alt="骑手提交成功页面示例" />
          </div>
        </div>
      ) : null}
    </main>
  );
}
