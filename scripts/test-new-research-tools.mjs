import assert from "node:assert/strict";
import http from "node:http";
import { after, before, beforeEach, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

let upstream, createMcpServer, clearCache, answers = {}, requests = [];
const YEAR = new Date().getUTCFullYear();
const stock = (ticker, company, extra = {}) => ({ ticker, company, exchange: "NASDAQ", currency: "USD", country: "United States",
  sector: "Technology", isin: null, primaryTicker: null, quoteType: "EQUITY", lifecycleStatus: "ACTIVE", ...extra });
const holding = (holdingSymbol, holdingName, weightPct, extra = {}) => ({ holdingSymbol, holdingName, weightPct, asOfDate: "2026-10-08",
  source: "ISSUER_TEST", holdingSector: "Technology", holdingCountry: "United States", currency: "USD", ...extra });
const fund = (ticker, rows, expenseRatio = 0.002) => {
  answers[`/api/stocks/${ticker}`] = stock(ticker, `${ticker} fund`, { quoteType: "ETF" });
  answers[`/api/etfs/${ticker}/holdings`] = rows.map(row => ({ ticker, ...row }));
  answers[`/api/etfs/${ticker}/profile`] = { ticker, expenseRatio, holdingsCount: rows.length };
};

before(async () => {
  upstream = http.createServer((req, res) => {
    const url = new URL(req.url, "http://stub");
    if (url.pathname !== "/api/analytics/mcp-tools") requests.push(url.pathname + url.search);
    const answer = answers[url.pathname];
    res.writeHead(answer == null ? 404 : 200, { "content-type": "application/json" });
    res.end(JSON.stringify(answer ?? {}));
  });
  await new Promise(resolve => upstream.listen(0, "127.0.0.1", resolve));
  process.env.BULLRUN_API_BASE = `http://127.0.0.1:${upstream.address().port}`;
  process.env.MCP_HEAVY_TOOL_PER_MINUTE = "100";
  ({ createMcpServer } = await import("../dist/mcpServer.js"));
  ({ clearEtfPublicReadCache: clearCache } = await import("../dist/tools/etfPublicReads.js"));
});
beforeEach(() => { answers = {}; requests = []; clearCache(); });
after(async () => { upstream.closeAllConnections(); await new Promise(resolve => upstream.close(resolve)); });

async function call(name, args) {
  const server = createMcpServer({ researchOnly: true });
  const client = new Client({ name: "new-tools-test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  try {
    const result = await client.callTool({ name, arguments: args });
    return { error: result.isError === true, text: result.content[0].text, data: result.structuredContent };
  } finally { await client.close(); await server.close(); }
}

test("dividends are summed by complete year, and the running year is not a cut", async () => {
  answers["/api/stocks/NESN"] = stock("NESN", "Nestle S.A.", { currency: "CHF", exchange: "SW", country: "Switzerland" });
  answers["/api/stocks/NESN/dividends"] = { currency: "CHF", from: `${YEAR - 5}-01-01`, trailingPaid: 3.1, trailingYieldPct: 3.57, dividends: [
    { exDate: `${YEAR}-04-20`, amount: 1 }, { exDate: `${YEAR - 1}-04-22`, amount: 3.05 }, { exDate: `${YEAR - 2}-04-22`, amount: 3 },
    { exDate: `${YEAR - 3}-04-24`, amount: 3.2 }, { exDate: `${YEAR - 4}-04-11`, amount: 1.4 }, { exDate: `${YEAR - 4}-10-11`, amount: 1.4 }] };
  const { data } = await call("get_dividend_history", { ticker: "NESN", years: 5 });
  assert.deepEqual(data.years.map(y => [y.year, y.paidPerShare, y.payments, y.changePct]),
    [[YEAR - 1, 3.05, 1, 1.67], [YEAR - 2, 3, 1, -6.25], [YEAR - 3, 3.2, 1, 14.29], [YEAR - 4, 2.8, 2, null]]);
  assert.equal(data.summary.yearsInARowWithoutACut, 1);
  assert.equal(data.summary.completeYears, 4);
  assert.equal(data.trailing12Months.yieldPct, 3.57);
  assert.equal(data.payments.length, 6);
});

test("a trailing dividend from the company's reports is told apart from the payments", async () => {
  // Coca-Cola on 2026-12-24: 2.10 declared in the last four filed quarters, 4 x 0.53 paid.
  const day = ago => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
  const paid = [23, 100, 192, 286].map(ago => ({ exDate: day(ago), amount: 0.53 }));
  answers["/api/stocks/KO"] = stock("KO", "Coca-Cola Company");
  answers["/api/stocks/KO/dividends"] = { currency: "USD", from: `${YEAR - 10}-01-01`, trailingPaid: 2.1, trailingYieldPct: 2.24,
    dividends: [...paid, { exDate: day(388), amount: 0.51 }] };
  const { data } = await call("get_dividend_history", { ticker: "KO" });
  assert.deepEqual(data.trailing12Months, { dividendPerShare: 2.1, yieldPct: 2.24 });
  assert.match(data.warnings.join(" "), /latest reports.*add up to 2\.12 per share/);
  answers["/api/stocks/KO/dividends"].trailingPaid = 2.12;
  clearCache();
  assert.doesNotMatch((await call("get_dividend_history", { ticker: "KO" })).data.warnings.join(" "), /latest reports/);
});

test("no stored dividend is not reported as a company that never paid, and an outage is an error", async () => {
  answers["/api/stocks/AMZN"] = stock("AMZN", "Amazon.com Inc");
  answers["/api/stocks/AMZN/dividends"] = { currency: "USD", from: `${YEAR - 10}-01-01`, dividends: [], trailingPaid: null, trailingYieldPct: null };
  const { data } = await call("get_dividend_history", { ticker: "AMZN" });
  assert.deepEqual(data.years, []);
  assert.match(data.warnings.join(" "), /not proof that it never paid/);
});

const trade = (insider, code, shares, price, extra = {}) => ({ tradeDate: "2026-12-14", filingDate: "2026-12-16", code, security: "Common Stock", shares, price,
  sharesAfter: 1000 - shares, direct: true, insider, title: null, director: false, officer: true, tenPercentOwner: false, plan10b51: true, filingUrl: "https://www.sec.gov/x/", ...extra });
test("one insider's orders of a day are one row, with totals by direction", async () => {
  answers["/api/stocks/NVDA"] = stock("NVDA", "NVIDIA Corp");
  answers["/api/stocks/NVDA/insider-trades"] = { filesWithSec: true, from: "2026-06-27", newestFilingRead: "2026-12-23", more: false,
    trades: [trade("Teter", "S", 100, 10), trade("Teter", "S", 300, 14), trade("Doe", "P", 50, 12, { plan10b51: false, director: true, officer: false })] };
  const { data } = await call("get_insider_trades", { ticker: "NVDA", action: "sell" });
  assert.equal(data.returned, 1);
  assert.deepEqual([data.trades[0].shares, data.trades[0].averagePriceUsd, data.trades[0].valueUsd, data.trades[0].sharesHeldAfter], [400, 13, 5200, 700]);
  assert.deepEqual([data.totals.bought.insiders, data.totals.bought.valueUsd, data.totals.sold.prearrangedPlanSharesPct], [1, 600, 100]);
});

test("a company without SEC filings is not covered, which is not the same as no trades", async () => {
  answers["/api/stocks/NESN"] = stock("NESN", "Nestle S.A.");
  answers["/api/stocks/NESN/insider-trades"] = { filesWithSec: false, from: "2026-06-27", newestFilingRead: "2026-12-23", more: false, trades: [] };
  const { data } = await call("get_insider_trades", { ticker: "NESN" });
  assert.equal(data.status, "not_covered");
  assert.match(data.warnings[0], /says nothing about whether its insiders traded/);
});

test("a mix adds a company up across funds and direct holdings", async () => {
  answers["/api/stocks/NVDA"] = stock("NVDA", "NVIDIA Corp", { isin: "US67066G1040" });
  fund("WORLD", [holding("NVDA", "NVIDIA CORP", 6, { holdingIsin: "US67066G1040" }), holding("AAPL", "APPLE INC", 94, { holdingIsin: "US0378331005" })]);
  fund("CHIPS", [holding("NVDA", "NVIDIA", 50), holding("AMD", "ADVANCED MICRO DEVICES", 30)], 0.004);
  const { data, text, error } = await call("analyze_basket", { holdings: [{ ticker: "WORLD", weight: 50 }, { ticker: "CHIPS", weight: 30 }, { ticker: "NVDA", weight: 20 }] });
  assert.equal(error, false, text);
  const nvidia = data.topCompanies.find(row => row.symbol === "NVDA");
  assert.equal(nvidia.weightPct, 38); // 50% of 6 + 30% of 50 + 20
  assert.deepEqual(nvidia.from, [{ ticker: "NVDA", weightPct: 20 }, { ticker: "CHIPS", weightPct: 15 }, { ticker: "WORLD", weightPct: 3 }]);
  assert.equal(data.heldMoreThanOnce.companies, 1);
  assert.equal(data.coverage.openedPct, 94);
  assert.equal(data.sectors.find(row => row.name === "Not known").weightPct, 6);
  assert.equal(data.fees.averageFundFeePct, 0.275);
  assert.match(data.warnings.join(" "), /Only part of CHIPS \(80%\) is stored/);
});

test("weights are scaled to the whole, and an unknown ticker stops the calculation", async () => {
  answers["/api/stocks/NVDA"] = stock("NVDA", "NVIDIA Corp");
  answers["/api/stocks/AAPL"] = stock("AAPL", "Apple Inc");
  const scaled = await call("analyze_basket", { holdings: [{ ticker: "NVDA", weight: 3000 }, { ticker: "aapl", weight: 1000 }] });
  assert.deepEqual(scaled.data.holdings.map(row => row.weightPct), [75, 25]);
  assert.match(scaled.data.warnings[0], /scaled to 100%/);
  const unknown = await call("analyze_basket", { holdings: [{ ticker: "NVDA", weight: 50 }, { ticker: "NOPE", weight: 50 }] });
  assert.equal(unknown.error, true);
  assert.match(unknown.text, /Nothing was calculated.*"NOPE"/s);
});

test("a fund without stored holdings stays in the mix as a part that could not be opened", async () => {
  fund("EMPTY", []);
  answers["/api/stocks/NVDA"] = stock("NVDA", "NVIDIA Corp");
  const { data } = await call("analyze_basket", { holdings: [{ ticker: "EMPTY", weight: 40 }, { ticker: "NVDA", weight: 60 }] });
  assert.equal(data.coverage.openedPct, 60);
  assert.equal(data.countries.at(-1).name, "Not known");
  assert.equal(data.countries.at(-1).weightPct, 40);
  assert.match(data.warnings.join(" "), /EMPTY could not be opened \(40% of the mix\)/);
});

test("ratio metrics are screened and shown with their values", async () => {
  answers["/api/screener/filter"] = { matchCount: 1, candidateCount: 9, results: [stock("AAA", "Company AAA")],
    metrics: { AAA: { returnOnEquityPct: 31.23456, enterpriseValue: 1234567890.12, latestRevenue: 5, marketCap: 9 } } };
  const { data } = await call("screen_stocks", { rules: [{ metric: "returnOnEquityPct", operator: ">=", value: 20 }], sortBy: "enterpriseValue" });
  assert.deepEqual(data.results[0].metrics, { returnOnEquityPct: 31.235, enterpriseValue: 1234567890 });
});

test("risk history and band changes are options of the tools they belong to", async () => {
  answers["/api/stocks/TSLA"] = stock("TSLA", "Tesla Inc");
  answers["/api/stocks/TSLA/risk-history"] = { ticker: "TSLA", companyName: "Tesla Inc", history: [{ asOfDate: "2026-12-22", dials: [] }], caveats: ["Kept dates vary."] };
  const risk = await call("get_company_risk", { ticker: "TSLA", include: ["history"] });
  assert.equal(risk.data.modules.history.dates[0].asOfDate, "2026-12-22");
  assert.ok(risk.data.warnings.includes("Kept dates vary."));
  answers["/api/company-intelligence/risk-movers"] = [
    { ticker: "UP", sector: "Energy", country: "Germany", score: 60, priorScore: 40, delta: 20, marketCapUsd: 2e9 },
    { ticker: "DOWN", sector: "Energy", country: "Germany", score: 30, priorScore: 50, delta: -20, marketCapUsd: 2e9 },
    { ticker: "TECH", sector: "Technology", country: "Germany", score: 60, priorScore: 40, delta: 20, marketCapUsd: 2e9 }];
  const movers = await call("screen_risk_board", { changedWithinDays: 7, sortBy: "worsened", sector: "energy" });
  assert.deepEqual(movers.data.movers.map(row => row.ticker), ["UP"]);
  assert.equal((await call("screen_risk_board", { changedWithinDays: 7, bands: ["ACUTE"] })).error, true);
});
