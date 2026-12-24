import assert from "node:assert/strict";
import { test } from "node:test";
import { dividendWarning, quotedBars } from "../dist/tools/priceDividends.js";

// Nestle on 24 December 2026: stored 74.7767, quoted 77.83 a year earlier.
const nestle = { dividends: [{ exDate: "2026-04-20", amount: 3.1, factor: 0.960769424552856 }], completeFrom: "2021-10-01" };
const first = { date: "2025-12-23", close: 74.7767 }, last = { date: "2026-12-23", close: 86.81 };

test("a change across an ex-date names the dividend and the change of the price alone", () => {
  const warning = dividendWarning(nestle, first, last, "CHF");
  assert.match(warning, /2026-04-20 CHF 3\.1\b/);
  assert.match(warning, /from 77\.83 on 2025-12-23 to 86\.81 on 2026-12-23: \+11\.54% for the price alone/);
});

test("nothing is said when no dividend lies inside the window or nothing is known", () => {
  assert.equal(dividendWarning(nestle, { date: "2026-04-20", close: 76.8 }, last, "CHF"), null);
  assert.equal(dividendWarning({ dividends: [], completeFrom: "2021-10-01" }, first, last, "USD"), null);
  assert.equal(dividendWarning(null, first, last, "CHF"), null);
  assert.equal(dividendWarning(nestle, null, null, "CHF"), null);
});

test("an unconfirmed amount or an older gap gives no figure", () => {
  const ubs = { dividends: [{ exDate: "2026-04-21", amount: null, factor: null }], completeFrom: "2026-04-21" };
  for (const known of [ubs, { ...nestle, completeFrom: "2026-02-01" }]) {
    const warning = dividendWarning(known, first, last, "CHF");
    assert.match(warning, /cannot be stated with certainty/);
    assert.doesNotMatch(warning, /%/);
  }
});

test("a factor without an amount gives the change of the price alone, not a figure for the dividend", () => {
  const ubs = { dividends: [{ exDate: "2026-04-21", amount: null, factor: 0.9677 }], completeFrom: "2021-10-01" };
  const warning = dividendWarning(ubs, { date: "2025-12-23", close: 35.75 }, { date: "2026-12-23", close: 37.8 }, "CHF");
  assert.match(warning, /include the dividend: 2026-04-21\./);
  assert.match(warning, /\+2\.32% for the price alone/);
});

test("returns are measured on the prices as quoted", () => {
  const rows = [{ tradeDate: "2025-12-23", closePrice: 74.7767, highPrice: null }, { tradeDate: "2026-04-20", closePrice: 76.8 }];
  assert.deepEqual(quotedBars(nestle, rows).map(r => r.closePrice), [77.83, 76.8]);
  assert.equal(quotedBars(nestle, rows)[0].highPrice, null);
  assert.equal(quotedBars(null, rows), rows);
  assert.equal(quotedBars({ dividends: [{ exDate: "2026-04-20", amount: null, factor: null }] }, rows), rows);
});
