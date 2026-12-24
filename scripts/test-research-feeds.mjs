import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import { after, test } from "node:test";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

let estimates = [];
let fail = false;
let quoteCurrency = "USD";
let requests = [];
const api = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  requests.push(url);
  const path = url.pathname;
  if (path === "/api/stocks/AAPL") {
    res.setHeader("Content-Type", "application/json");
    return res.end(JSON.stringify({ ticker: "AAPL", company: "Apple", currency: quoteCurrency, quoteType: "EQUITY" }));
  }
  if (path === "/api/prices/AAPL") return res.end(JSON.stringify([{ closePrice: 200, tradeDate: "2026-10-16" }]));
  if (fail) { res.writeHead(503); return res.end("private-upstream-diagnostic-must-not-leak"); }
  res.setHeader("Content-Type", "application/json");
  return res.end(JSON.stringify(path.endsWith("/forward-estimates") ? estimates : []));
});
api.listen(0, "127.0.0.1");
await once(api, "listening");
process.env.BULLRUN_API_BASE = `http://127.0.0.1:${api.address().port}`;
const { registerGetForwardEstimates } = await import("../dist/tools/getForwardEstimates.js");
const { registerGetOperatingKpis } = await import("../dist/tools/getOperatingKpis.js");
const { registerGetEarningsCallTranscript } = await import("../dist/tools/getEarningsCallTranscript.js");
after(() => new Promise(resolve => api.close(resolve)));

const row = (year, eps, asOfDate = "2026-10-19", sourceCurrency = "USD") => ({
  ticker: "AAPL", fiscalYear: year, fiscalQuarter: 0, periodType: "ANNUAL", asOfDate,
  source: "SEC EDGAR", sourceCurrency, epsAvg: eps, revenueAvg: 1000,
});

async function call(name, feeds = undefined, args = {}) {
  const server = new McpServer({ name: "research-feed-test", version: "1" });
  registerGetForwardEstimates(server, feeds);
  registerGetOperatingKpis(server);
  registerGetEarningsCallTranscript(server, feeds);
  const client = new Client({ name: "research-feed-test", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const result = await client.callTool({ name, arguments: { ticker: "AAPL", ...args } });
    return result.isError ? result : JSON.parse(result.content.find(item => item.type === "text").text);
  } finally { await Promise.allSettled([client.close(), server.close()]); }
}

test("forward context uses matching units and consecutive fiscal targets", async () => {
  estimates = [row(2027, 10), row(2028, 12)];
  const data = await call("get_forward_estimates");
  assert.equal(data.derived.forwardPe, 20);
  assert.equal(data.derived.impliedForwardEpsGrowthPct, 20);
  assert.equal(data.derived.forwardPeg, 1);
  assert.match(data.coverage.refreshPolicy, /completion is not awaited/);
});

test("a latest loss estimate never falls back to an older positive snapshot", async () => {
  estimates = [row(2027, -1), row(2028, 12), row(2027, 10, "2026-10-18")];
  const data = await call("get_forward_estimates");
  assert.equal(data.derived.forwardPe, null);
  assert.equal(data.derived.forwardPeBasis.epsAvg, -1);
  assert.equal(data.derived.forwardPeg, null);
});

test("only the newest snapshot is returned unless the older ones are asked for", async () => {
  const quarter = { fiscalQuarter: 1, periodType: "QUARTERLY" };
  estimates = [row(2027, 10), row(2028, 12), { ...row(2027, 3, "2026-10-18"), ...quarter }, row(2027, 9, "2026-10-18"), row(2028, 11, "2026-10-18"),
    { ...row(2027, 2, "2026-10-17"), ...quarter }];
  const data = await call("get_forward_estimates");
  assert.deepEqual(data.estimates.map(e => [e.period, e.epsAvg]), [["FY2027", 10], ["FY2028", 12], ["FY2027 Q1", 3]]);
  assert.deepEqual([data.coverage.rows, data.coverage.snapshotDate, data.coverage.olderSnapshotsLeftOut], [3, "2026-10-19", true]);
  assert.equal((await call("get_forward_estimates", undefined, { history: true })).estimates.length, 6);
});

test("unmatched currency units and nonconsecutive periods suppress invalid ratios", async () => {
  estimates = [row(2027, 10, "2026-10-19", "CHF"), row(2028, 12, "2026-10-19", "CHF")];
  assert.equal((await call("get_forward_estimates")).derived.forwardPe, null);
  estimates = [row(2027, 10), row(2029, 12)];
  const data = await call("get_forward_estimates");
  assert.equal(data.derived.forwardPe, 20);
  assert.equal(data.derived.impliedForwardEpsGrowthPct, null);
});

test("empty optional feeds distinguish curated coverage from pending imports", async () => {
  assert.equal((await call("get_operating_kpis")).coverage.feedStatus, "curated_only_no_automatic_feed");
  const transcript = await call("get_earnings_call_transcript");
  assert.equal(transcript.coverage.chunks, 0);
  assert.match(transcript.warnings.join(" "), /background/);
  assert.match(transcript.warnings.join(" "), /roles.*not supplied/i);
});

test("research sessions read stored rows and ask the API not to queue a refresh", async () => {
  estimates = [];
  for (const [name, path] of [["get_forward_estimates", "/forward-estimates"], ["get_earnings_call_transcript", "/earnings-call-transcripts"]]) {
    requests = [];
    const stored = await call(name, { refresh: false });
    assert.equal(requests.find(url => url.pathname.endsWith(path)).searchParams.get("refresh"), "false");
    assert.match(stored.coverage.refreshPolicy, /stored read only/);
    assert.doesNotMatch(stored.warnings.join(" "), /background/);
    requests = [];
    const full = await call(name);
    assert.equal(requests.find(url => url.pathname.endsWith(path)).searchParams.has("refresh"), false);
    assert.match(full.coverage.refreshPolicy, /not awaited/);
  }
});

test("upstream failures remain errors without exposing diagnostic bodies or internal URLs", async () => {
  fail = true;
  try {
    for (const name of ["get_forward_estimates", "get_operating_kpis", "get_earnings_call_transcript"]) {
      const result = await call(name);
      assert.equal(result.isError, true);
      assert.doesNotMatch(JSON.stringify(result), /private-upstream|127\.0\.0\.1|\/api\//);
    }
  } finally { fail = false; }
});
