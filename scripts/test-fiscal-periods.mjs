import assert from "node:assert/strict";
import { test } from "node:test";
import { labelQuarter, quarterLabels } from "../dist/tools/fiscalPeriods.js";

const year = (fiscalYear, revenue) => ({ fiscalYear, fiscalQuarter: 0, revenue });
const quarter = (fiscalYear, fiscalQuarter, revenue) => ({ fiscalYear, fiscalQuarter, revenue });

// NVIDIA as stored on 2026-12-24, in billions: fiscal years end in January, quarters are calendar.
const NVIDIA = [year(2026, 215.938), year(2025, 130.497),
  quarter(2026, 4, 115.8), quarter(2026, 3, 96.2), quarter(2026, 2, 81.6), quarter(2026, 1, 68.127),
  quarter(2025, 4, 57.006), quarter(2025, 3, 46.743), quarter(2025, 2, 44.062), quarter(2025, 1, 39.331)];

test("calendar quarters become the company's fiscal quarters", () => {
  const labels = quarterLabels(NVIDIA);
  assert.equal(labels.basis, "calendar");
  assert.equal(labels.warning, null);
  assert.deepEqual(labelQuarter(2026, 4, labels), { period: "FY2027 Q3", fiscalYear: 2027, fiscalQuarter: 3, calendarQuarter: "2026 Q4" });
  assert.equal(labelQuarter(2026, 1, labels).period, "FY2026 Q4");
  assert.equal(labelQuarter(2025, 2, labels).period, "FY2026 Q1");
  assert.deepEqual(labelQuarter(2026, 0, labels), { period: "FY2026", fiscalYear: 2026, fiscalQuarter: 0 });
});

test("a September year end maps July to September to the fourth quarter", () => {
  const labels = quarterLabels([year(2025, 416.161), quarter(2025, 3, 102.466), quarter(2025, 2, 94.036), quarter(2025, 1, 95.359), quarter(2024, 4, 124.3)]);
  assert.equal(labels.basis, "calendar");
  assert.equal(labelQuarter(2026, 3, labels).period, "FY2026 Q4");
  assert.equal(labelQuarter(2025, 4, labels).period, "FY2026 Q1");
});

test("a December year end, or quarters already labelled fiscally, stay as they are", () => {
  const labels = quarterLabels([year(2025, 100), quarter(2025, 1, 22), quarter(2025, 2, 24), quarter(2025, 3, 26), quarter(2025, 4, 28)]);
  assert.equal(labels.basis, "fiscal");
  assert.deepEqual(labelQuarter(2025, 4, labels), { period: "FY2025 Q4", fiscalYear: 2025, fiscalQuarter: 4 });
});

test("quarters under two labellings are left alone", () => {
  // Toyota's New York page: 13,525.4 and 12,597.3 each appear twice.
  const labels = quarterLabels([year(2026, 50685), quarter(2027, 2, 13437.1), quarter(2027, 1, 13525.4),
    quarter(2026, 4, 12597.3), quarter(2026, 3, 13456.9), quarter(2026, 2, 13525.4), quarter(2026, 1, 12597.3)]);
  assert.equal(labels.basis, "unknown");
  assert.match(labels.warning, /same quarter's revenue is stored under two quarter labels/);
  assert.equal(labelQuarter(2027, 2, labels).period, "FY2027 Q2");
});

test("a quarter that has not ended yet cannot carry a calendar label", () => {
  const quarters = [quarter(2025, 2, 20), quarter(2025, 3, 21), quarter(2025, 4, 23), quarter(2026, 1, 26)];
  const rows = [year(2026, 90), ...quarters, quarter(2027, 2, 31)];
  assert.equal(quarterLabels(rows, new Date("2026-12-24")).basis, "unknown");
  assert.equal(quarterLabels(rows, new Date("2027-05-01")).basis, "calendar");
});

test("the newest years decide, and a sum that is only close does not count", () => {
  const older = [year(2024, 90), quarter(2023, 2, 20), quarter(2023, 3, 21), quarter(2023, 4, 23), quarter(2024, 1, 26)];
  assert.equal(quarterLabels(older).basis, "calendar");
  const newer = [year(2025, 120), quarter(2024, 2, 27), quarter(2024, 3, 28), quarter(2024, 4, 30), quarter(2025, 1, 34)];
  const labels = quarterLabels([...older, ...newer]);
  assert.equal(labels.basis, "unknown", "119 is not 120");
});

test("two year ends that fit equally well settle nothing", () => {
  const flat = [year(2025, 1000), ...[1, 2, 3, 4].map(q => quarter(2025, q, 250 + q / 100)), quarter(2024, 4, 250.02), quarter(2024, 3, 250.06)];
  assert.equal(quarterLabels(flat).basis, "unknown");
});

test("without a complete year the labels are called unchecked, and annual-only data says nothing", () => {
  assert.match(quarterLabels([year(2025, 100), quarter(2025, 4, 28)]).warning, /could not be checked/);
  assert.equal(quarterLabels([year(2025, 100)]).warning, null);
});
