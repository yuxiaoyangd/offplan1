"use client";

import { useEffect, useId, useState } from "react";
import { supabase } from "@/lib/admin-supabase";
import { unmatchedAttendanceSlots, type SlotAttendanceWindow } from "@/lib/slot-attendance";
import type { SlotAttendanceSnapshot, SlotAttendanceStandardRow } from "@/lib/types";

type Props = {
  slots: SlotAttendanceWindow[];
  current: SlotAttendanceSnapshot | null;
  choice: string;
  onChoiceChange: (choice: string) => void;
  disabled: boolean;
  labelAsPlaceholder?: boolean;
};

export default function WeekSlotAttendance({ slots, current, choice, onChoiceChange, disabled, labelAsPlaceholder = false }: Props) {
  const selectId = useId();
  const label = "选择时段达标标准";
  const [standards, setStandards] = useState<SlotAttendanceStandardRow[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [reload, setReload] = useState(0);
  const hasSlots = slots.length > 0;

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      const { data, error } = await supabase.from("slot_attendance_standards").select("id,name,rules")
        .order("name").order("id").abortSignal(controller.signal);
      if (controller.signal.aborted) return;
      setLoadError(Boolean(error));
      setStandards(data ?? []);
    }
    void load();
    return () => controller.abort();
  }, [reload]);

  const options = hasSlots ? (standards ?? []).map((standard) => ({
    ...standard,
    unmatched: unmatchedAttendanceSlots(slots, standard.rules),
  })) : [];
  const currentUnmatched = current ? unmatchedAttendanceSlots(slots, current.rules) : [];
  const savedOption = current && options.find((standard) =>
    standard.name === current.name && JSON.stringify(standard.rules) === JSON.stringify(current.rules));
  const selectedValue = hasSlots ? choice || savedOption?.id || (current || labelAsPlaceholder ? "" : "hidden") : "";

  return (
    <div className="week-attendance-field">
      <label className="config-field" htmlFor={selectId}>
        {!labelAsPlaceholder && <span>{label}</span>}
        <select className="clean-input"
          id={selectId} aria-label={labelAsPlaceholder ? label : undefined} value={selectedValue}
          disabled={disabled || !hasSlots || standards === null}
          onChange={(event) => onChoiceChange(event.target.value === savedOption?.id ? "" : event.target.value)}>
          {!hasSlots ? <option value="">请选择骑手时段意愿文档</option>
            : current && !savedOption ? <option value="" hidden>{current.name}</option>
            : !current && labelAsPlaceholder && <option value="" disabled hidden>{label}</option>}
          <option value="hidden">不展示明细</option>
          {options.map((standard) => (
            <option key={standard.id} value={standard.id} disabled={standard.unmatched.length > 0}>
              {standard.name}{standard.unmatched.length > 0 ? ` · 未匹配：${standard.unmatched.map((slot) => slot.name).join("、")}` : ""}
            </option>
          ))}
        </select>
      </label>
      {hasSlots && standards === null && <p className="section-help" role="status">标准加载中…</p>}
      {currentUnmatched.length > 0 && <p className="section-help">
        当前标准未匹配的班次：{currentUnmatched.map((slot) => slot.name).join("、")}
      </p>}
      {hasSlots && loadError && <p className="section-help" role="alert">
        时段达标标准加载失败。 <button className="btn-ghost btn-sm" type="button"
          disabled={disabled}
          onClick={() => { setLoadError(false); setReload((value) => value + 1); }}>重试</button>
      </p>}
    </div>
  );

}
