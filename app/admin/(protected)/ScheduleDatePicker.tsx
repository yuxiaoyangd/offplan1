"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { formatDateKey, getWeekStart, isValidDateKey, parseDateKey } from "@/lib/date";
import styles from "./ScheduleDatePicker.module.css";

const weekdayLabels = ["一", "二", "三", "四", "五", "六", "日"];
const arrowOffsets: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };

function addDays(date: Date, days: number) {
  const result = new Date(date);
  result.setDate(result.getDate() + days);
  return result;
}

type Props = {
  id: string;
  label: string;
  value: string;
  minDate?: string;
  onChange: (value: string) => void;
};

export default function ScheduleDatePicker({ id, label, value, minDate = "", onChange }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const focusDay = useRef(false);
  const [calendarDate, setCalendarDate] = useState<Date | null>(null);

  const today = new Date();
  const selected = value.trim();
  const minimum = isValidDateKey(minDate) ? minDate : "";
  const todayKey = formatDateKey(today);
  const nextMonday = addDays(getWeekStart(today), 7);
  const nextWeekStart = formatDateKey(nextMonday);
  const nextWeekEnd = formatDateKey(addDays(nextMonday, 6));
  const activeDate = calendarDate ?? today;
  const activeKey = formatDateKey(activeDate);
  const monthStart = new Date(activeDate);
  monthStart.setDate(1);
  const firstDay = getWeekStart(monthStart);
  const days = calendarDate ? Array.from({ length: 42 }, (_, index) => addDays(firstDay, index)) : [];

  function isSelectable(key: string) {
    return key >= minimum && isValidDateKey(key);
  }

  useEffect(() => {
    if (!calendarDate || !focusDay.current || !dialog.current) return;
    focusDay.current = false;
    if (!dialog.current.open) dialog.current.showModal();
    dialog.current.querySelector<HTMLButtonElement>('button[tabindex="0"]')?.focus();
  }, [calendarDate]);

  function openCalendar() {
    trigger.current?.focus();
    focusDay.current = true;
    const initial = isSelectable(selected) ? selected : minimum;
    setCalendarDate(initial ? parseDateKey(initial) : new Date());
  }

  function changeMonth(offset: number) {
    const date = new Date(monthStart);
    date.setMonth(date.getMonth() + offset);
    const key = formatDateKey(date);
    if (isValidDateKey(key)) setCalendarDate(key < minimum ? parseDateKey(minimum) : date);
  }

  function moveDay(event: KeyboardEvent<HTMLButtonElement>) {
    const offset = arrowOffsets[event.key];
    if (offset === undefined) return;
    event.preventDefault();
    const date = addDays(activeDate, offset);
    if (!isSelectable(formatDateKey(date))) return;
    focusDay.current = true;
    setCalendarDate(date);
  }

  return (
    <div className={styles.field}>
      <input id={id} className="clean-input" type="text" placeholder="YYYY-MM-DD" autoComplete="off"
        value={value} onChange={(event) => onChange(event.target.value)} />
      <button ref={trigger} className={styles.trigger} type="button" aria-label={`打开${label}日历`}
        aria-haspopup="dialog" aria-controls={`${id}-calendar`} onClick={openCalendar}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3.5" y="5.5" width="17" height="15" rx="2" />
          <path d="M7.5 3.5v4m9-4v4m-13 3h17" />
        </svg>
      </button>
      <dialog ref={dialog} id={`${id}-calendar`} className={styles.calendar} aria-label={`选择${label}`}
        onClick={(event) => { if (event.target === event.currentTarget) dialog.current?.close(); }}>
        <div className={styles.body}>
          <div className={styles.header}>
            <button type="button" aria-label="上个月" disabled={!isSelectable(formatDateKey(addDays(monthStart, -1)))}
              onClick={() => changeMonth(-1)}>‹</button>
            <span aria-live="polite">{activeDate.getFullYear()} 年 {activeDate.getMonth() + 1} 月</span>
            <button type="button" aria-label="下个月" onClick={() => changeMonth(1)}>›</button>
          </div>
          <div className={styles.grid}>
            {weekdayLabels.map((day) => <span key={day} className={styles.weekday}>周{day}</span>)}
            {days.map((day, index) => {
              const key = formatDateKey(day);
              const selectable = isSelectable(key);
              return (
                <button key={key} type="button" tabIndex={key === activeKey ? 0 : -1}
                  aria-label={`${key} 周${weekdayLabels[index % 7]}`} aria-current={key === todayKey ? "date" : undefined}
                  aria-pressed={selectable && key === selected} data-next-week={key >= nextWeekStart && key <= nextWeekEnd}
                  data-outside-month={day.getMonth() !== activeDate.getMonth()}
                  disabled={!selectable} onKeyDown={moveDay} onClick={() => {
                    onChange(key);
                    dialog.current?.close();
                  }}>
                  {day.getDate()}
                </button>
              );
            })}
          </div>
        </div>
      </dialog>
    </div>
  );
}
