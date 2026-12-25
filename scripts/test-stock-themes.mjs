import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import http from "node:http";
import { after, before, beforeEach, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

// screen_stocks with a theme: the same endpoint, filters and evidence as the website's screener.
let upstream, createMcpServer, requests = [], answers = {};
before(async () => {
  upstream = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const url = new URL(req.url, "http://stub");
    if (url.pathname !== "/api/analytics/mcp-tools") {
      requests.push({ path: url.pathname, query: Object.fromEntries(url.searchParams), body: chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null });
    }
    const answer = answers[url.pathname];
    res.writeHead(answer == null ? 404 : 200, { "content-type": "application/json" });
    res.end(JSON.stringify(answer ?? {}));
  });
  await new Promise(resolve => upstream.listen(0, "127.0.0.1", resolve));
  process.env.MCP_HEAVY_TOOL_PER_MINUTE = "100";
  process.env.BULLRUN_API_BASE = `http://127.0.0.1:${upstream.address().port}`;
  ({ createMcpServer } = await import("../dist/mcpServer.js"));
});
beforeEach(() => { requests = []; answers = {}; });
after(async () => { upstream.closeAllConnections(); await new Promise(resolve => upstream.close(resolve)); });

async function call(args) {
  const server = createMcpServer({ researchOnly: true });
  const client = new Client({ name: "stock-themes-test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  try {
    const result = await client.callTool({ name: "screen_stocks", arguments: args });
    return { error: result.isError === true, text: result.content[0].text, data: result.isError ? null : result.structuredContent ?? JSON.parse(result.content[0].text) };
  } finally { await client.close(); await server.close(); }
}

const fact = (extra = {}) => ({ role: "direct_contractor", verification: "verified", sourceKind: "award", sourceUrl: "https://example.org/award",
  evidenceDate: "2026-04-01", validUntil: "2029-04-01", historical: false, recipient: "Mitsubishi Electric Corp.", buyer: "ATLA", buyerCountry: "Japan",
  reason: "Central procurement award.", revenuePct: null, ...extra });
const company = (ticker, country, industry, extra = {}) => ({ ticker, company: ticker, country, industry, sector: "Industrials", currency: "JPY",
  financialCurrency: "JPY", marketCap: 5e12, marketCapUsd: 3.2e10, ...extra });
const screen = (results, coverage = {}) => ({ theme: "defense", amounts: "USD", totalMatches: results.length,
  coverage: { scannedOn: "2026-12-20", scannedIssuers: 3900, withoutSources: 12, completeAwardCoverage: false, ...coverage },
  results: results.map(([stock, evidence]) => ({ stock, evidence })) });
const SEGMENTS = "/api/screener/segments";

test("the themes and roles are the website's", { skip: !existsSync(new URL("../../../gui/src/lib/segmentThemes.json", import.meta.url)) }, () => {
  const read = path => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
  assert.deepEqual(read("../dist/tools/segmentThemes.json"), read("../../../gui/src/lib/segmentThemes.json"),
    "Run python -m app.segmentation.catalog from the graph worker");
});

test("Japanese contractors come back across industries, each with its award", async () => {
  answers[SEGMENTS] = screen([[company("7011.T", "Japan", "Specialty Industrial Machinery"), [fact()]],
    [company("6503.T", "Japan", "Electrical Equipment & Parts"), [fact(), fact(), fact(), fact({ reason: "fourth" })]]]);
  const { data } = await call({ theme: "defense", country: "Japan", roles: ["direct_contractor"], verification: ["verified"], limit: 10 });
  assert.equal(requests[0].path, SEGMENTS);
  assert.deepEqual(requests[0].query, { limit: "10", sortBy: "marketCap", order: "desc", amounts: "usd" });
  assert.equal(requests[0].body.filter.country, "Japan");
  assert.equal(requests[0].body.filter.industry, "", "an industry is never added");
  assert.deepEqual(requests[0].body.roles, ["direct_contractor"]);
  assert.equal(requests[0].body.buyerCountry, null);
  assert.equal(data.totalMatches, 2);
  assert.deepEqual(data.results.map(row => row.industry), ["Specialty Industrial Machinery", "Electrical Equipment & Parts"]);
  assert.deepEqual(data.results[0].evidence[0], { role: "direct_contractor", status: "verified", reason: "Central procurement award.", date: "2026-04-01",
    contractor: "Mitsubishi Electric Corp.", buyer: "ATLA", buyerCountry: "Japan", sourceKind: "award", source: "https://example.org/award" });
  assert.equal(data.results[1].evidenceCount, 4);
  assert.equal(data.results[1].evidence.length, 3);
  assert.deepEqual(data.coverage, { companiesChecked: 3900, checkedOn: "2026-12-20", withoutSources: 12, completeAwardCoverage: false });
  assert.match(data.warnings.join("\n"), /selected public sources/);
  assert.doesNotMatch(data.warnings.join("\n"), /possible is a lead/);
});

test("a foreign supplier keeps its own country and the customer's apart, also in the link", async () => {
  answers[SEGMENTS] = screen([[company("SAAB-B.ST", "Sweden", "Aerospace & Defense"), [fact({ buyer: "Polish Armament Agency", buyerCountry: "Poland" })]]]);
  const { data } = await call({ theme: "defense", country: "Sweden", buyerCountry: "Poland", verification: ["verified"], evidenceFrom: "2024-01-01", evidenceTo: "2026-12-31",
    rules: [{ metric: "marketCap", operator: ">=", value: 1, unit: "B" }] });
  assert.equal(requests[0].body.buyerCountry, "Poland");
  assert.equal(requests[0].body.filter.country, "Sweden");
  assert.equal(requests[0].body.evidenceFrom, "2024-01-01");
  assert.equal(requests[0].body.filter.rules.length, 1);
  assert.equal(data.query.theme, "defense");
  const saved = JSON.parse(new URL(data.platformLink.url).searchParams.get("filter"));
  assert.deepEqual([saved.country, saved.segment.theme, saved.segment.buyerCountry, saved.segment.evidenceTo], ["Sweden", "defense", "Poland", "2026-12-31"]);
});

test("a lead is labelled as one, and so is expired evidence", async () => {
  answers[SEGMENTS] = screen([[company("7003.T", "Japan", "Specialty Industrial Machinery"),
    [fact({ role: "subcontractor", verification: "possible", sourceKind: "notice", historical: true, revenuePct: 12.5 })]]]);
  const { data } = await call({ theme: "defense", roles: ["subcontractor"], includeHistorical: true });
  assert.equal(requests[0].body.includeHistorical, true);
  assert.equal(data.results[0].evidence[0].status, "possible");
  assert.equal(data.results[0].evidence[0].historical, true);
  assert.equal(data.results[0].evidence[0].revenuePct, 12.5);
  assert.match(data.warnings.join("\n"), /possible is a lead/);
});

test("no match, no coverage and no answer are three different things", async () => {
  answers[SEGMENTS] = screen([]);
  const none = await call({ theme: "defense", country: "Japan", buyerCountry: "Poland" });
  assert.equal(none.data.totalMatches, 0);
  assert.match(none.data.warnings.join("\n"), /3900 companies in this scope were checked and none has recorded evidence/);
  answers[SEGMENTS] = screen([], { scannedOn: null, scannedIssuers: 0 });
  const unchecked = await call({ theme: "defense", country: "Fiji" });
  assert.match(unchecked.data.warnings.join("\n"), /has not checked any company in this scope/);
  assert.doesNotMatch(unchecked.data.warnings.join("\n"), /were checked and none/);
  answers = {};
  assert.equal((await call({ theme: "defense" })).error, true);
});

test("amounts that were not compared in dollars are not passed off as such", async () => {
  answers[SEGMENTS] = { ...screen([[company("7011.T", "Japan", "Machinery"), [fact()]]]), amounts: null };
  const { data } = await call({ theme: "defense" });
  assert.match(data.warnings.join("\n"), /own currency/);
});

test("a theme filter that cannot apply is refused before anything runs", async () => {
  for (const [args, message] of [
    [{ roles: ["manufacturer"] }, /only work with a theme/],
    [{ buyerCountry: "Japan", country: "Sweden" }, /only work with a theme/],
    [{ theme: "defense", roles: ["fuel_supplier"] }, /not a defense role/],
    [{ theme: "nuclear_energy", buyerCountry: "Japan" }, /only recorded for defense/],
    [{ theme: "defense", evidenceFrom: "2026-02-01", evidenceTo: "2026-01-01" }, /on or before/],
    [{ theme: "defense", includeInactive: true }, /primary active listings/],
    [{ theme: "defense", preset: "profitable_value" }, /presets have no theme/],
    [{ theme: "defense", evidenceFrom: "last year" }, /YYYY-MM-DD/],
  ]) {
    const { error, text } = await call(args);
    assert.equal(error, true, JSON.stringify(args));
    assert.match(text, message);
  }
  assert.deepEqual(requests, []);
});

test("a screen without a theme is sent as before", async () => {
  answers["/api/screener/filter"] = { amounts: "USD", candidateCount: 1, matchCount: 1, results: [company("LMT", "United States", "Aerospace & Defense", { currency: "USD" })] };
  const { data } = await call({ industry: "Aerospace & Defense" });
  assert.deepEqual(requests.map(request => request.path), ["/api/screener/filter"]);
  assert.equal(data.query.theme, undefined);
  assert.equal(data.results[0].evidence, undefined);
  assert.deepEqual(data.coverage, { companiesEvaluated: 1, evaluationLimitReached: false });
});

test("a military industry Bullrun does not store points to the theme", async () => {
  answers["/api/screener/filter"] = { amounts: "USD", candidateCount: 0, matchCount: 0, results: [] };
  answers["/api/stocks/meta"] = { sectors: ["Industrials"], industries: ["Aerospace & Defense"], countries: ["Japan"] };
  const { data } = await call({ industry: "Military Contractors" });
  assert.match(data.warnings.join("\n"), /theme "defense"/);
});
