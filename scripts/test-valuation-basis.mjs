// /api/valuations moves an older vendor snapshot's market cap and P/E to the latest close
// (bullrun-api's CurrentValuationService) and says so in basis / snapshotDate. On 2026-11-22
// get_stock_metrics showed BMW's market cap and P/E of the 2026-10-19 snapshot beside a price
// of 11-20 and dated the block 10-19. The tools must carry the basis, so an agent can say
// where the figures come from.
import assert from "node:assert/strict";
import http from "node:http";
import { after, before, test } from "node:test";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

const VALUATIONS = {
  // Moved from the vendor's 10-19 snapshot to the 11-20 close.
  BMW: { ticker: "BMW", tradeDate: "2026-11-20", marketCap: 31758740164.99, peRatio: 5.1066, dividendYield: 8.23,
    annualDividendPerShare: 4.4, snapshotDate: "2026-10-19", basis: "rolled-forward" },
  // Taken on the latest close: nothing to move.
  AAA: { ticker: "AAA", tradeDate: "2026-11-20", marketCap: 1e9, peRatio: 12.5, dividendYield: 1.5,
    annualDividendPerShare: 0.3, snapshotDate: "2026-11-20", basis: "snapshot" },
  // An API from before the basis existed.
  OLD: { ticker: "OLD", tradeDate: "2026-10-19", marketCap: 2e9, peRatio: 9, dividendYield: null, annualDividendPerShare: null },
};

const PE_HISTORY = {
  // Daily since 2016.
  AAA: { ticker: "AAA", from: "2016-05-10", to: "2026-11-20", days: 2650, daysWithoutPe: 23, current: 12.5, belowCurrentPct: 18.4, lowest: 9.91,
    lowerQuarter: 14, median: 17.2, upperQuarter: 22.05, highest: 42.7, years: [{ year: 2025, days: 250, median: 16.4 }, { year: 2026, days: 220, median: 13.1 }] },
  // A few snapshots of the last half year.
  BMW: { ticker: "BMW", from: "2026-05-16", to: "2026-11-20", days: 101, daysWithoutPe: 0, current: 5.1066, belowCurrentPct: 2, lowest: 5.05,
    lowerQuarter: 5.4, median: 5.6, upperQuarter: 6, highest: 6.9, years: [{ year: 2026, days: 101, median: 5.6 }] },
};

let upstream;

function respond(url) {
  if (url.pathname === "/api/ml-scores/summary") return { results: {} };
  const parts = url.pathname.split("/");
  const ticker = decodeURIComponent(parts[3] ?? "");
  if (!VALUATIONS[ticker]) return null;
  if (parts[2] === "stocks" && parts.length === 4) return { ticker, company: `Company ${ticker}`, exchange: "XETRA",
    currency: "EUR", sector: "Consumer Cyclical", industry: "Auto Manufacturers", country: "Germany", isin: null,
    primaryTicker: null, quoteType: "EQUITY" };
  if (parts[2] === "stocks" && parts[4] === "profile") return { ticker, longBusinessSummary: "Makes cars.", website: null };
  if (parts[2] === "valuations" && parts[4] === "pe-history") return PE_HISTORY[ticker] ?? { ticker, from: null, to: null, days: 0, daysWithoutPe: 4, years: [] };
  if (parts[2] === "valuations") return [VALUATIONS[ticker]];
  if (parts[2] === "prices") return [{ ticker, tradeDate: "2026-11-20", closePrice: 53.46, openPrice: 54.1,
    highPrice: 54.4, lowPrice: 53.2, volume: 1250000 }];
  if (parts[2] === "financials") return [];
  return null;
}

before(async () => {
  upstream = http.createServer((req, res) => {
    const body = respond(new URL(req.url, "http://stub"));
    res.writeHead(body == null ? 404 : 200, { "content-type": "application/json" });
    res.end(JSON.stringify(body ?? { error: "not found" }));
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  process.env.BULLRUN_API_BASE = `http://127.0.0.1:${upstream.address().port}`;
});

after(async () => {
  upstream.closeAllConnections();
  await new Promise((resolve) => upstream.close(resolve));
});

async function call(file, register, name, args) {
  const server = new McpServer({ name: "valuation-basis-test", version: "1" });
  (await import(`../dist/tools/${file}.js`))[register](server);
  const client = new Client({ name: "valuation-basis-client", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const result = await client.callTool({ name, arguments: args });
    assert.equal(result.isError, undefined, result.content?.[0]?.text);
    return result.structuredContent ?? JSON.parse(result.content[0].text);
  } finally {
    await client.close();
    await server.close();
  }
}

test("get_stock_metrics dates a rolled-forward valuation at the close and names its snapshot", async () => {
  const data = await call("getStockMetrics", "registerGetStockMetrics", "get_stock_metrics", { ticker: "BMW" });
  assert.equal(data.valuation.date, "2026-11-20", "the close the market cap and P/E are at, as latestPrice's");
  assert.equal(data.valuation.date, data.latestPrice.date);
  assert.equal(data.valuation.basis, "rolled-forward");
  assert.equal(data.valuation.snapshotDate, "2026-10-19");
  assert.equal(data.valuation.marketCap, 31758740164.99);
  assert.equal(data.valuation.peRatio, 5.1066);
  assert.equal(data.valuation.dividendYieldPct, 8.23);
});

test("get_stock_metrics marks a snapshot taken on the latest close and adds no snapshot date", async () => {
  const data = await call("getStockMetrics", "registerGetStockMetrics", "get_stock_metrics", { ticker: "AAA" });
  assert.equal(data.valuation.basis, "snapshot");
  assert.equal("snapshotDate" in data.valuation, false);
});

test("get_stock_metrics adds nothing when the API gives no basis", async () => {
  const data = await call("getStockMetrics", "registerGetStockMetrics", "get_stock_metrics", { ticker: "OLD" });
  assert.equal(data.valuation.date, "2026-10-19");
  assert.equal("basis" in data.valuation, false);
  assert.equal("snapshotDate" in data.valuation, false);
});

test("compare_stocks carries the basis next to asOfDate", async () => {
  const data = await call("compareStocks", "registerCompareStocks", "compare_stocks",
    { tickers: ["BMW", "AAA", "OLD"], include: ["valuation"] });
  const rows = Object.fromEntries(data.rows.map(row => [row.ticker, row.valuation.latest]));
  assert.deepEqual(
    { asOfDate: rows.BMW.asOfDate, basis: rows.BMW.basis, snapshotDate: rows.BMW.snapshotDate, peRatio: rows.BMW.peRatio },
    { asOfDate: "2026-11-20", basis: "rolled-forward", snapshotDate: "2026-10-19", peRatio: 5.1066 });
  assert.equal(rows.AAA.basis, "snapshot");
  assert.equal("snapshotDate" in rows.AAA, false);
  assert.equal("basis" in rows.OLD, false);
  assert.match(data.methodology.multiples, /latest close/);
});

test("today's P/E is set against the company's own past, and a short past says so", async () => {
  const metrics = (ticker) => call("getStockMetrics", "registerGetStockMetrics", "get_stock_metrics", { ticker });
  const long = await metrics("AAA");
  assert.deepEqual(long.peHistory, { since: "2016-05-10", until: "2026-11-20", days: 2650, daysWithoutPe: 23, lowest: 9.91, lowerQuarter: 14, median: 17.2,
    upperQuarter: 22.05, highest: 42.7, daysBelowTodaysPePct: 18.4, medianByYear: { 2025: 16.4, 2026: 13.1 } });
  assert.doesNotMatch(long.warnings.join(" "), /P\/E history/);
  const short = await metrics("BMW");
  assert.equal(short.peHistory.median, 5.6);
  assert.equal("daysBelowTodaysPePct" in short.peHistory, false);
  assert.match(short.warnings.join(" "), /P\/E history of BMW is short: 101 days since 2026-05-16/);
  assert.equal((await metrics("OLD")).peHistory, null);
});
