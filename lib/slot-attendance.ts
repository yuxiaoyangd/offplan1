import type { SlotAttendanceRule } from "./types";

export const SLOT_START_TIME_PATTERN = "(?:[01][0-9]|2[0-3]):[0-5][0-9]";
export const SLOT_END_TIME_PATTERN = `(?:${SLOT_START_TIME_PATTERN}|24:00)`;

function minuteTime(time: string) {
  const match = /^(\d{1,2}):(\d{2})(?::00(?:\.0+)?)?$/.exec(time);
  return match ? `${match[1].padStart(2, "0")}:${match[2]}` : time;
}

export function slotTimeKey(startTime: string, endTime: string) {
  const end = minuteTime(endTime);
  return `${minuteTime(startTime)}-${end === "00:00" ? "24:00" : end}`;
}

export function indexSlotAttendanceRules(rules: SlotAttendanceRule[] = []) {
  return new Map(rules.map((rule) => [slotTimeKey(rule.startTime, rule.endTime), rule]));
}

export type SlotAttendanceWindow = Pick<SlotAttendanceRule, "name" | "startTime" | "endTime">;

export function unmatchedAttendanceSlots(slots: SlotAttendanceWindow[], rules: SlotAttendanceRule[]) {
  const byTime = indexSlotAttendanceRules(rules);
  return slots.filter((slot) => !byTime.has(slotTimeKey(slot.startTime, slot.endTime)));
}
