const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const source = fs.readFileSync(path.join(__dirname, "../lib/slot-rules.ts"), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;
const moduleExports = {};
new Function("exports", compiled)(moduleExports);
const { buildSlotSelection } = moduleExports;

function slot(id, overrides = {}) {
  return {
    id, week_id: "week", name: id, start_time: "10:00", end_time: "12:00",
    sort_order: 0, is_selectable: true, is_active: true, is_required: false, ...overrides,
  };
}

test("mandatory slots displace defaults within the daily total", () => {
  const slots = [slot("lunch", { is_required: true }), slot("dinner", { is_required: true }), slot("morning"), slot("night")];
  assert.deepEqual(buildSlotSelection(slots, 3, [], ["morning", "night"]), ["lunch", "dinner", "morning"]);
});

test("new mandatory slots take priority over an already full draft", () => {
  const slots = [slot("lunch", { is_required: true }), slot("morning"), slot("night")];
  assert.deepEqual(buildSlotSelection(slots, 2, ["morning", "night"]), ["lunch", "morning"]);
});

test("valid rider choices survive rule updates and precede defaults", () => {
  const slots = [slot("lunch", { is_required: true }), slot("morning"), slot("night")];
  assert.deepEqual(buildSlotSelection(slots, 3, ["night"], ["morning"]), ["lunch", "night", "morning"]);
  assert.deepEqual(buildSlotSelection(slots, 3, ["night"]), ["lunch", "night"]);
});

test("inactive, unavailable, stale and duplicate choices are excluded", () => {
  const slots = [slot("lunch", { is_required: true }), slot("closed", { is_selectable: false }), slot("inactive", { is_active: false }), slot("night")];
  assert.deepEqual(buildSlotSelection(slots, 3, ["closed", "inactive", "deleted", "night", "night"], ["lunch", "night"]), ["lunch", "night"]);
});

test("all slots being mandatory requires no optional selection", () => {
  assert.deepEqual(buildSlotSelection([slot("lunch", { is_required: true })], 1), ["lunch"]);
});

test("disabling the mandatory flag leaves the choice available for the rider", () => {
  assert.deepEqual(buildSlotSelection([slot("lunch"), slot("night")], 2, ["lunch", "night"]), ["lunch", "night"]);
});

test("zero slots and no mandatory rules preserve the existing zero-slot mode", () => {
  assert.deepEqual(buildSlotSelection([slot("lunch")], 0, ["lunch"], ["lunch"]), []);
});

test("an invalid mandatory count stays visible instead of silently dropping a required slot", () => {
  assert.deepEqual(buildSlotSelection([slot("lunch", { is_required: true }), slot("dinner", { is_required: true })], 1), ["lunch", "dinner"]);
});
