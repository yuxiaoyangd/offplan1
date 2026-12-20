import type { TimeSlotRow } from "./types";

type SlotOrder = Pick<TimeSlotRow, "start_time" | "sort_order">;

function startSeconds(slot: SlotOrder) {
  const [hours, minutes, seconds = 0] = slot.start_time.split(":").map(Number);
  return hours * 3600 + minutes * 60 + seconds;
}

/** Rider lists follow the calendar day, with midnight slots before breakfast. */
export function compareSlotsByStartTime(a?: SlotOrder, b?: SlotOrder): number {
  if (!a) return b ? 1 : 0;
  if (!b) return -1;
  return startSeconds(a) - startSeconds(b) || a.sort_order - b.sort_order;
}
