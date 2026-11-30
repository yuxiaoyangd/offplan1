import type { TimeSlotRow } from "./types";

/** Mandatory slots take priority; preserve the rider's remaining choices before defaults. */
export function buildSlotSelection(
  slots: TimeSlotRow[],
  requiredCount: number,
  preferredIds: string[] = [],
  defaultIds: string[] = [],
): string[] {
  const available = slots.filter((slot) => slot.is_active && slot.is_selectable)
    .sort((a, b) => a.sort_order - b.sort_order);
  const availableIds = new Set(available.map((slot) => slot.id));
  const mandatoryIds = available.filter((slot) => slot.is_required).map((slot) => slot.id);
  const result = [...mandatoryIds];
  for (const id of [...preferredIds, ...defaultIds]) {
    if (result.length >= requiredCount) break;
    if (availableIds.has(id) && !result.includes(id)) result.push(id);
  }
  return result;
}
