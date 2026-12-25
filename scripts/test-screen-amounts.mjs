import assert from "node:assert/strict";
import http from "node:http";
import { after, before, beforeEach, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

let upstream, createMcpServer, requests = [], answers = {};
const META = { sectors: ["Healthcare", "Technology"], industries: ["Semiconductors", "Semiconductor Equipment & Materials"], countries: ["Germany", "United States"] };

before(async () => {
  upstream = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const url = new URL(req.url, "http://stub");
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
    if (url.pathname !== "/api/analytics/mcp-tools") requests.push({ path: url.pathname, query: Object.fromEntries(url.searchParams), body });
    const answer = answers[url.pathname] ?? (url.pathname === "/api/stocks/meta" ? META : null);
    res.writeHead(answer == null ? 404 : 200, { "content-type": "application/json" });
    res.end(JSON.stringify(answer ?? {}));
  });
  await new Promise(resolve => upstream.listen(0, "127.0.0.1", resolve));
  process.env.BULLRUN_API_BASE = `http://127.0.0.1:${upstream.address().port}`;
  ({ createMcpServer } = await import("../dist/mcpServer.js"));
});
beforeEach(() => { requests = []; answers = {}; });
after(async () => { upstream.closeAllConnections(); await new Promise(resolve => upstream.close(resolve)); });

async function call(name, args) {
  const server = createMcpServer({ researchOnly: true });
  const client = new Client({ name: "screen-amounts-test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  try {
    const result = await client.callTool({ name, arguments: args });
    return { error: result.isError === true, text: result.content[0].text, data: result.isError ? null : result.structuredContent ?? JSON.parse(result.content[0].text) };
  } finally { await client.close(); await server.close(); }
}
const samsung = { ticker: "005930", company: "Samsung Electronics", country: "South Korea", currency: "KRW", financialCurrency: "KRW",
  marketCap: 1196241000000000, marketCapUsd: 893586571910.4, filingUsdRate: 0.000747, latestRevenue: 333606000000000 };

test("a stock screen asks for dollars and says which currency each amount is in", async () => {
  answers["/api/screener/filter"] = { amounts: "USD", candidateCount: 5000, candidateLimitReached: true, matchCount: 312, results: [samsung] };
  const { data } = await call("screen_stocks", { minMarketCap: 500000000000, limit: 1 });
  assert.equal(requests[0].query.amounts, "usd");
  assert.equal(data.totalMatches, 312);
  assert.equal(data.returned, 1);
  assert.equal(data.results[0].marketCapUsd, 893586571910);
  assert.equal(data.results[0].quoteCurrency, "KRW");
  assert.equal(data.results[0].reportingCurrency, "KRW");
  assert.equal(data.results[0].reportingToUsd, 0.000747);
  assert.match(data.amounts, /US dollars/);
  assert.ok(data.warnings.some(warning => /5000 largest by market cap in US dollars/.test(warning)));
});

test("bare rows from an older API are not passed off as dollars or as a match count", async () => {
  answers["/api/screener/filter"] = [samsung];
  const { data } = await call("screen_stocks", { limit: 1 });
  assert.equal(data.totalMatches, null);
  assert.ok(data.warnings.some(warning => /own currency/.test(warning)));
});

test("common country and sector names reach the API in the stored spelling", async () => {
  answers["/api/screener/filter"] = { candidateCount: 1, matchCount: 1, results: [samsung] };
  const { data } = await call("screen_stocks", { countries: ["USA", "UK", "Korea", "Czechia"], sector: "Tech" });
  assert.deepEqual(requests[0].body.countries, ["United States", "United Kingdom", "South Korea", "Czech Republic"]);
  assert.equal(requests[0].body.sector, "Technology");
  assert.equal(data.query.sector, "Technology");
});

test("an empty screen explains a name Bullrun does not store", async () => {
  answers["/api/screener/filter"] = { candidateCount: 0, matchCount: 0, results: [] };
  const { data } = await call("screen_stocks", { sector: "Gadgets", industry: "Semiconductor", country: "Atlantis" });
  assert.equal(data.totalMatches, 0);
  const text = data.warnings.join("\n");
  assert.match(text, /no sector called "Gadgets". Its sectors are: Healthcare, Technology/);
  assert.match(text, /no industry called "Semiconductor". Close ones: Semiconductors/);
  assert.match(text, /under the country "Atlantis"/);
});

test("a filter the tool does not have is refused by name, and nothing runs", async () => {
  const etf = await call("screen_etfs", { maxExpenseRatioPct: 0.1, ucitsStatus: "UCITS" });
  assert.equal(etf.error, true);
  assert.match(etf.text, /screen_etfs has no maxExpenseRatioPct\. Nothing was run\. It accepts: .*rules.*"expenseRatioPct"/);
  const stock = await call("screen_stocks", { minDividendYield: 5 });
  assert.equal(stock.error, true);
  assert.match(stock.text, /screen_stocks has no minDividendYield/);
  const rule = await call("screen_stocks", { rules: [{ metric: "peRatio", op: "<", value: 15 }] });
  assert.equal(rule.error, true, "op must not run as the default operator >=");
  assert.match(rule.text, /A rule has no op/);
  assert.deepEqual(requests, []);
});

const fund = (ticker, fundIsin, extra = {}) => ({ ticker, company: ticker, fundIsin, isin: fundIsin, currency: "EUR", primaryTicker: null, ...extra });
test("funds are ranked by dollar size, one figure per fund, and missing sizes are counted", async () => {
  answers["/api/etfs/screener"] = { evaluatedCount: 17941, matchCount: 9084, truncated: true, fundsWithoutSize: 371,
    rows: [fund("GQJY.MI", "IE1", { totalAssets: 120262246400 }), fund("IWDA.L", "IE2"), fund("EUNL.DE", "IE2"), fund("NOSIZE.DE", "IE3")],
    usd: { "GQJY.MI": { totalAssetsUsd: 745000000, sizeBasis: "STORED", avgTurnover90dUsd: 1000 },
      "IWDA.L": { totalAssetsUsd: 152450000000, sizeBasis: "HOLDINGS_VALUE", sizeAsOf: "2026-10-08", avgTurnover90dUsd: 5 },
      "EUNL.DE": { totalAssetsUsd: 152450000000, sizeBasis: "HOLDINGS_VALUE", sizeAsOf: "2026-10-08", avgTurnover90dUsd: 9 } } };
  const { data } = await call("screen_etfs", { ucitsStatus: "UCITS", limit: 3 });
  assert.equal(requests[0].body.amounts, "usd");
  assert.equal(requests[0].body.sortBy, "totalAssets");
  assert.equal(requests[0].body.order, "desc");
  assert.deepEqual(data.results.map(row => row.ticker), ["EUNL.DE", "GQJY.MI", "NOSIZE.DE"]);
  assert.equal(data.results[0].totalAssetsUsd, 152450000000);
  assert.equal(data.results[0].sizeAsOf, "2026-10-08");
  const text = data.warnings.join("\n");
  assert.match(text, /371 matching funds have no known size/);
  assert.match(text, /HOLDINGS_VALUE: no size is stored/);
  assert.doesNotMatch(text, /not guaranteed to be the global top/);
});

const profile = (ticker, extra) => { answers[`/api/etfs/${ticker}/profile`] = { ticker, fundName: ticker, totalAssets: null, ...extra }; };
const compare = async (...tickers) => (await call("compare_etfs", { tickers, include: ["fund_data", "income"] })).data;

test("the largest of the compared funds is the one with most dollars", async () => {
  profile("EUNL.DE", { totalAssetsUsd: 152450000000, sizeBasis: "HOLDINGS_VALUE", sizeAsOf: "2026-10-08", yieldTtm: 0 });
  profile("VWCE.DE", { totalAssetsUsd: 75700000000, sizeBasis: "STORED", totalAssets: 64200000000, yieldTtm: 0 });
  // Yen: the largest stored figure, and the smallest fund.
  profile("GQJY.DE", { totalAssetsUsd: 710000000, sizeBasis: "STORED", totalAssets: 114852000000 });
  const data = await compare("EUNL.DE", "VWCE.DE", "GQJY.DE");
  assert.ok(requests.filter(request => request.path.endsWith("/profile")).every(request => request.query.amounts === "usd"));
  assert.deepEqual(data.leaders.highestAum, { ticker: "EUNL.DE", value: 152450000000, field: "aumUsd" });
  assert.equal(data.leaders.highestYield, null, "a fund that pays nothing has no highest yield");
  assert.equal(data.rows[0].sizeAsOf, "2026-10-08");
  assert.equal(data.rows[1].aum, 64200000000);
  assert.match(data.warnings.join("\n"), /HOLDINGS_VALUE: no size is stored/);
  assert.doesNotMatch(data.warnings.join("\n"), /No largest fund/);
});

test("no largest fund is named while the size of one is not known", async () => {
  profile("VWCE.DE", { totalAssetsUsd: 75700000000, sizeBasis: "STORED", yieldTtm: 0.015 });
  profile("IWDG.L", { yieldTtm: null });
  const data = await compare("VWCE.DE", "IWDG.L");
  assert.equal(data.leaders.highestAum, null);
  assert.equal(data.leaders.highestYield.ticker, "VWCE.DE");
  assert.match(data.warnings.join("\n"), /No largest fund is named: the size of IWDG\.L is not known/);
});

test("an index group gives each fund's size in dollars and says where it comes from", async () => {
  const world = (ticker, extra) => ({ ticker, fundIsin: ticker, fundName: ticker, expenseRatio: 0.002, listingCount: 1, venues: ["LSE"], ...extra });
  answers["/api/etfs/index/MSCI_WORLD"] = { indexKey: "MSCI_WORLD", fundCount: 2, fundsWithFee: 2, fundsWithoutFee: 0, cheapestFee: 0.002, dearestFee: 0.002,
    funds: [world("EUNL.DE", { totalAssetsUsd: 152450000000, sizeBasis: "HOLDINGS_VALUE", sizeAsOf: "2026-10-08" }), world("IWDG.L", { totalAssets: null })] };
  const { data } = await call("get_etf_index_group", { indexKey: "MSCI_WORLD" });
  assert.deepEqual(data.funds.map(row => [row.totalAssetsUsd, row.sizeBasis]), [[152450000000, "HOLDINGS_VALUE"], [null, undefined]]);
  assert.match(data.warnings.join("\n"), /HOLDINGS_VALUE: no size is stored/);
  assert.doesNotMatch(data.warnings.join("\n"), /STORED_CURRENCY_ASSUMED/);
});
