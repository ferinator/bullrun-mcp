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

const quarterly = (year, amount, months = ["01", "04", "07", "10"]) => months.map(month => ({ exDate: `${year}-${month}-24`, amount }));

test("a year whose payments are missing is marked and never read as a cut", async () => {
  // Royal Bank of Canada on 2026-12-24: one of four payments of the year stored, read as -63%.
  const dividends = [...quarterly(YEAR, 1.25, ["01", "04", "07", "10"]), ...quarterly(YEAR - 1, 1.13, ["07"]), ...quarterly(YEAR - 2, 1.03),
    ...quarterly(YEAR - 3, 0.99), ...quarterly(YEAR - 4, 0.95)];
  answers["/api/stocks/RY"] = stock("RY", "Royal Bank Of Canada", { exchange: "NYSE", country: "Canada" });
  answers["/api/stocks/RY/dividends"] = { currency: "USD", from: `${YEAR - 5}-01-01`, trailingPaid: 5, trailingYieldPct: 2.7, dividends };
  const { data } = await call("get_dividend_history", { ticker: "RY", years: 5 });
  assert.deepEqual(data.years.map(y => [y.year, y.payments, y.changePct, y.mayBeIncomplete ?? false]),
    [[YEAR - 1, 1, null, true], [YEAR - 2, 4, 4.04, false], [YEAR - 3, 4, 4.21, false], [YEAR - 4, 4, null, false]]);
  assert.equal(data.summary.yearsInARowWithoutACut, null);
  assert.equal(data.summary.growthPerYearPct, 4.13);
  assert.equal(data.summary.growthYears, `${YEAR - 4}-${YEAR - 2}`);
  assert.match(data.warnings.join(" "), /fewer payments are stored than RY usually makes.*Do not report a cut/);
});

test("a real cut and a move to fewer, larger payments are still told", async () => {
  answers["/api/stocks/CUT"] = stock("CUT", "Cut Inc");
  answers["/api/stocks/CUT/dividends"] = { currency: "USD", from: `${YEAR - 4}-01-01`, trailingPaid: 1, trailingYieldPct: 2,
    dividends: [...quarterly(YEAR, 0.25), ...quarterly(YEAR - 1, 0.25), ...quarterly(YEAR - 2, 0.5), ...quarterly(YEAR - 3, 0.5)] };
  let { data } = await call("get_dividend_history", { ticker: "CUT", years: 4 });
  assert.deepEqual(data.years.map(y => y.changePct), [-50, 0, null]);
  assert.equal(data.summary.yearsInARowWithoutACut, 0);
  answers["/api/stocks/HALF"] = stock("HALF", "Half-yearly Inc");
  answers["/api/stocks/HALF/dividends"] = { currency: "USD", from: `${YEAR - 5}-01-01`, trailingPaid: 2, trailingYieldPct: 2,
    dividends: [...quarterly(YEAR, 1, ["04", "10"]), ...quarterly(YEAR - 1, 1, ["04", "10"]), ...quarterly(YEAR - 2, 0.5), ...quarterly(YEAR - 3, 0.5), ...quarterly(YEAR - 4, 0.5)] };
  ({ data } = await call("get_dividend_history", { ticker: "HALF", years: 5 }));
  assert.equal(data.years[0].mayBeIncomplete, undefined);
  assert.equal(data.years[0].changePct, 0);
});

test("pence are set against pounds in the payout ratio, and against dollars not at all", async () => {
  const statement = (ticker, fiscalYear, sourceCurrency, dividendsPerShare, dilutedEps) =>
    ({ ticker, fiscalYear, fiscalQuarter: 0, sourceCurrency, dividendsPerShare, dilutedEps, revenue: 100, netIncome: 10 });
  answers["/api/stocks/RKT"] = stock("RKT", "Reckitt Benckiser", { currency: "GBX", exchange: "LSE" });
  answers["/api/financials/RKT"] = [statement("RKT", 2025, "GBP", 202, 4.58), statement("RKT", 2024, "GBP", 192, 2)];
  let data = JSON.parse((await call("get_quality_moat_metrics", { ticker: "RKT" })).text);
  assert.equal(data.history[0].capitalAllocation.dividendPayoutRatioPct, 44.1);
  assert.equal(data.history[0].capitalAllocation.dividendPerShareGrowthPct, 5.21);
  assert.match(data.warnings.join(" "), /Dividends per share are in GBX \(pence\).*statements are in GBP/);
  answers["/api/stocks/SHEL"] = stock("SHEL", "Shell plc", { currency: "GBX", exchange: "LSE" });
  answers["/api/financials/SHEL"] = [statement("SHEL", 2025, "USD", 107.67, 3)];
  data = JSON.parse((await call("get_quality_moat_metrics", { ticker: "SHEL" })).text);
  assert.equal(data.history[0].capitalAllocation.dividendPayoutRatioPct, null);
  assert.match(data.warnings.join(" "), /payout ratio is left out/);
  answers["/api/stocks/AAPL"] = stock("AAPL", "Apple Inc");
  answers["/api/financials/AAPL"] = [statement("AAPL", 2025, "USD", 1.03, 7.46)];
  data = JSON.parse((await call("get_quality_moat_metrics", { ticker: "AAPL" })).text);
  assert.equal(data.history[0].capitalAllocation.dividendPayoutRatioPct, 13.81);
  assert.doesNotMatch(data.warnings.join(" "), /Dividends per share are in/);
});

test("the first year of a dividend and an ex-date that slips across New Year raise no alarm", async () => {
  answers["/api/stocks/NEW"] = stock("NEW", "New Payer Inc");
  answers["/api/stocks/NEW/dividends"] = { currency: "USD", from: `${YEAR - 5}-01-01`, trailingPaid: 1, trailingYieldPct: 2,
    dividends: [...quarterly(YEAR, 0.25), ...quarterly(YEAR - 1, 0.25), ...quarterly(YEAR - 2, 0.25), ...quarterly(YEAR - 3, 0.25, ["07", "10"])] };
  let { data } = await call("get_dividend_history", { ticker: "NEW", years: 5 });
  assert.deepEqual(data.years.map(y => [y.payments, y.changePct]), [[4, 0], [4, null], [2, null]]);
  assert.equal(data.summary.growthPerYearPct, 0);
  assert.doesNotMatch(data.warnings.join(" "), /fewer payments are stored/);
  answers["/api/stocks/SLIP"] = stock("SLIP", "Slip Inc");
  answers["/api/stocks/SLIP/dividends"] = { currency: "USD", from: `${YEAR - 4}-01-01`, trailingPaid: 1, trailingYieldPct: 2,
    dividends: [...quarterly(YEAR, 0.25), ...quarterly(YEAR - 1, 0.25, ["01", "02", "04", "07", "10"]), ...quarterly(YEAR - 2, 0.25, ["04", "07", "10"]), ...quarterly(YEAR - 3, 0.25), ...quarterly(YEAR - 4, 0.25)] };
  ({ data } = await call("get_dividend_history", { ticker: "SLIP", years: 4 }));
  assert.ok(data.years.every(y => !y.mayBeIncomplete));
});

test("a payment that should be stored by now is named, as the yield can be too low", async () => {
  const day = ago => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
  answers["/api/stocks/SHEL"] = stock("SHEL", "Shell plc", { currency: "GBX", exchange: "LSE" });
  answers["/api/stocks/SHEL/dividends"] = { currency: "GBX", from: `${YEAR - 10}-01-01`, trailingPaid: 84, trailingYieldPct: 2.25,
    dividends: [133, 217, 308, 406, 497, 588, 679].map(ago => ({ exDate: day(ago), amount: 28 })) };
  const { data } = await call("get_dividend_history", { ticker: "SHEL" });
  assert.match(data.warnings.join(" "), /3 payments are stored for the last 12 months, 4 for the 12 before.*yield can be too low/);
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

const venue = (ticker, exchange, currency, isin, company) => stock(ticker, company, { quoteType: "ETF", exchange, currency, isin, fundIsin: isin });

test("a fund written without its exchange ending is found, in the currency the others share", async () => {
  // Asked for VWCE and IWDA on 2026-12-25, compare_etfs found neither.
  const etfs = [venue("VWCE.DE", "XETRA", "EUR", "IE00BK5BQT80", "Vanguard All-World"), venue("VWCE.MI", "ETFP", "EUR", "IE00BK5BQT80", "Vanguard All-World"),
    venue("IWDA.L", "LSE", "USD", "IE00B4L5Y983", "iShares World"), venue("IWDA.AS", "XAMS", "EUR", "IE00B4L5Y983", "iShares World"),
    venue("IWDA.PA", "PA", "CHF", "IE00B4L5Y983", "iShares World")];
  etfs[4].lifecycleStatus = "DELISTED";
  answers["/api/etfs"] = etfs;
  for (const { ticker } of etfs) answers[`/api/etfs/${ticker}/profile`] = { ticker, fundName: `${ticker} name`, expenseRatio: 0.002 };
  let { data } = await call("compare_etfs", { tickers: ["VWCE", "iwda"], include: ["costs"] });
  assert.deepEqual(data.tickers, ["VWCE.DE", "IWDA.AS"]);
  assert.deepEqual(data.rows.map(row => [row.found, row.expenseRatioPct]), [[true, 0.2], [true, 0.2]]);
  assert.match(data.warnings.join(" "), /IWDA is one fund listed as IWDA\.L, IWDA\.AS; IWDA\.AS \(EUR\) is used here/);
  assert.match(data.platformLink.url, /\/compare\/vwce\.de-vs-iwda\.as\?/);
  // A listing that is written out is never swapped for another.
  ({ data } = await call("compare_etfs", { tickers: ["VWCE", "IWDA.L"], include: ["costs"] }));
  assert.deepEqual(data.tickers, ["VWCE.DE", "IWDA.L"]);
  assert.doesNotMatch(data.warnings.join(" "), /IWDA is one fund/);
  const same = await call("compare_etfs", { tickers: ["VWCE", "VWCE.DE"], include: ["costs"] });
  assert.equal(same.error, true);
  assert.match(same.text, /two distinct/);
});

test("a symbol two funds use is not guessed: both are named", async () => {
  answers["/api/etfs"] = [venue("GOLD.L", "LSE", "USD", "IE0000000001", "Gold One"), venue("GOLD.PA", "PA", "EUR", "FR0000000002", "Gold Two"),
    venue("VWCE.DE", "XETRA", "EUR", "IE00BK5BQT80", "Vanguard All-World")];
  const { data } = await call("compare_etfs", { tickers: ["GOLD", "VWCE"], include: ["costs"] });
  assert.deepEqual(data.rows.map(row => [row.ticker, row.found]), [["GOLD", false], ["VWCE.DE", true]]);
  assert.match(data.warnings.join(" "), /Listings with this symbol: GOLD\.L \(Gold One.*GOLD\.PA \(Gold Two/);
});

test("a US fund whose symbol means another fund in Europe is read as written, with a note", async () => {
  answers["/api/etfs"] = [venue("SPYI", "CBOE BZX", "USD", "US78433H3030", "Neos High Income"), venue("SPYI.DE", "XETRA", "EUR", "IE00B3YLTY66", "SPDR ACWI IMI"),
    venue("SPYI.MI", "ETFP", "EUR", "IE00B3YLTY66", "SPDR ACWI IMI"), venue("SPY", "NYSE ARCA", "USD", "US78462F1030", "SPDR S&P 500"), venue("SPY.AX", "AU", "AUD", null, "SPDR S&P 500")];
  const { data } = await call("compare_etfs", { tickers: ["SPYI", "SPY"], include: ["costs"] });
  assert.deepEqual(data.tickers, ["SPYI", "SPY"]);
  const notes = data.warnings.join(" ");
  assert.match(notes, /SPYI is read as Neos High Income, CBOE BZX\. Another fund has the same symbol: SPYI\.\w+ \(SPDR ACWI IMI\)\./);
  // SPY.AX has no ISIN, so nothing says that it is another fund.
  assert.doesNotMatch(notes, /SPY is read as/);
});

test("a mix opens a fund written without its exchange ending and links to it", async () => {
  fund("VWCE.DE", [holding("NVDA", "NVIDIA Corp", 60, { holdingIsin: "US67066G1040" }), holding("AAPL", "Apple Inc", 40, { holdingIsin: "US0378331005" })]);
  answers["/api/etfs"] = [venue("VWCE.DE", "XETRA", "EUR", "IE00BK5BQT80", "Vanguard All-World")];
  answers["/api/stocks/NVDA"] = stock("NVDA", "NVIDIA Corp", { isin: "US67066G1040" });
  const { data } = await call("analyze_basket", { holdings: [{ ticker: "NVDA", weight: 20 }, { ticker: "VWCE", weight: 80 }] });
  assert.deepEqual(data.holdings.map(line => [line.ticker, line.type]), [["NVDA", "stock"], ["VWCE.DE", "fund"]]);
  assert.equal(data.holdings[1].note, "VWCE is listed as VWCE.DE.");
  assert.equal(data.topCompanies[0].weightPct, 68);
  assert.match(data.platformLink.url, /\/etfs\/VWCE\.DE\?.*#etf-holdings$/);
  delete answers["/api/etfs"];
  assert.match((await call("analyze_basket", { holdings: [{ ticker: "NOPE", weight: 1 }] })).text, /Nothing was calculated/);
});

test("the last session's moves come in two lists, and a running session says so", async () => {
  const move = (ticker, changePct, extra = {}) => ({ ticker, company: `${ticker} Inc`, exchange: "NASDAQ", changePct, relativeVolume: 2.345, asOf: null, ...extra });
  answers["/api/markets/overview"] = { asOf: "2026-12-25", metrics: [], indices: [] };
  answers["/api/home/market-radar"] = { tradeDate: "2026-12-24", quoteAsOf: null, volumeAsOf: null, moves: [move("TINY", 126.738), move("DROP", -93.8)],
    unusualVolume: [move("TINY", 126.738, { relativeVolume: 921.6 })], sectors: [{ sector: "Technology", changePct: 1.1208, previousChangePct: -1.189, stocks: 1305 }],
    largeMoves: [move("FMG.AX", 6.51, { sector: "Basic Materials", marketCapUsd: 29100000000.4 }), move("MSTR", 7.314, { relativeVolume: null }), move("SMTC", -3.75)] };
  let { data } = await call("get_global_markets_overview", { sections: ["movers"] });
  assert.deepEqual(data.movers.largeCompanies.rises.map(row => row.ticker), ["MSTR", "FMG.AX"]);
  assert.deepEqual(data.movers.largeCompanies.rises[1], { ticker: "FMG.AX", company: "FMG.AX Inc", exchange: "NASDAQ", sector: "Basic Materials",
    changePct: 6.51, marketCapUsd: 29100000000, timesUsualVolume: 2.3 });
  assert.equal("timesUsualVolume" in data.movers.largeCompanies.rises[0], false);
  assert.deepEqual(data.movers.largeCompanies.falls.map(row => row.changePct), [-3.75]);
  assert.equal(data.movers.anySize.asOf, "close of 2026-12-24");
  assert.equal(data.movers.unusualVolume.stocks[0].timesUsualVolume, 921.6);
  assert.deepEqual(data.movers.sectors[0], { sector: "Technology", averageChangePct: 1.12, sessionBeforePct: -1.19, stocks: 1305 });
  assert.match(data.warnings.join(" "), /traded on 2026-12-24/);
  answers["/api/home/market-radar"].quoteAsOf = "2026-12-28T15:00:00Z";
  ({ data } = await call("get_global_markets_overview", { sections: ["movers"] }));
  assert.equal(data.movers.anySize.asOf, "live quotes of 2026-12-28T15:00:00Z");
  assert.equal(data.movers.largeCompanies.asOf, "close of 2026-12-24");
  // The default answer does not read or name them.
  requests = [];
  ({ data } = await call("get_global_markets_overview", {}));
  assert.equal("movers" in data, false);
  assert.equal(requests.some(path => path.includes("market-radar")), false);
});
