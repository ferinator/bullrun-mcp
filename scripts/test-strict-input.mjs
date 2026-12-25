import assert from "node:assert/strict";
import http from "node:http";
import { after, before, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

let upstream, createMcpServer, MERGED_TOOLS, reads = [], answers = {};

before(async () => {
  upstream = http.createServer((req, res) => {
    const path = new URL(req.url, "http://stub").pathname;
    if (path !== "/api/analytics/mcp-tools") reads.push(path);
    res.writeHead(answers[path] ? 200 : 404, { "content-type": "application/json" });
    res.end(JSON.stringify(answers[path] ?? {}));
  });
  await new Promise(resolve => upstream.listen(0, "127.0.0.1", resolve));
  process.env.BULLRUN_API_BASE = `http://127.0.0.1:${upstream.address().port}`;
  ({ createMcpServer } = await import("../dist/mcpServer.js"));
  ({ MERGED_TOOLS } = await import("../dist/tools/mergedTools.js"));
});
after(async () => { upstream.closeAllConnections(); await new Promise(resolve => upstream.close(resolve)); });

async function connected(options, use) {
  const server = createMcpServer(options), client = new Client({ name: "strict-input-test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  try { return await use(client); } finally { await client.close(); await server.close(); }
}

test("every tool refuses an argument it does not have and names the ones it has", async () => {
  await connected({}, async client => {
    const { tools } = await client.listTools();
    assert.ok(tools.length > 45, `${tools.length} tools`);
    const withArguments = tools.filter(tool => Object.keys(tool.inputSchema.properties ?? {}).length);
    for (const { name, inputSchema } of [...withArguments, ...Object.keys(MERGED_TOOLS).map(name => ({ name }))]) {
      const result = await client.callTool({ name, arguments: { bananas: 1 } });
      assert.equal(result.isError, true, name);
      const text = result.content[0].text;
      assert.match(text, new RegExp(`${name} has no bananas\\. Nothing was run\\.`), name);
      if (inputSchema) assert.ok(text.includes(`It accepts: ${Object.keys(inputSchema.properties).join(", ")}.`), `${name}: ${text}`);
    }
  });
  assert.deepEqual(reads, []);
});

test("a period under another tool's name does not run as the default period", async () => {
  await connected({ researchOnly: true }, async client => {
    const call = async (name, args) => (await client.callTool({ name, arguments: args })).content[0].text;
    assert.match(await call("get_macro_history", { code: "CPI", startDate: "2020-01-01" }), /has no startDate.*It accepts: .*from, to/);
    assert.match(await call("get_stock_price_history", { ticker: "MSFT", from: "2020-01-01" }), /has no from.*startDate, endDate/);
    assert.match(await call("get_financial_history", { ticker: "MSFT", period: "quarterly" }), /has no period.*periodType/);
    assert.match(await call("compare_etfs", { tickers: ["VWRL.L", "IWDA.L"], includeOverlap: true }), /has no includeOverlap.*include/);
  });
  assert.deepEqual(reads, []);
});

test("a wrongly named size on a position is not saved as an unsized one", async () => {
  await connected({}, async client => {
    const result = await client.callTool({ name: "create_portfolio_from_positions", arguments: { positions: [{ ticker: "VWCE.DE", amount: 500 }] } });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /A position has no amount\. Nothing was run\. It accepts: ticker, weight, amountUsd\./);
  });
  assert.deepEqual(reads, []);
});

test("hedged classes stay out of the fee range of the plain ones", async () => {
  const fund = (ticker, expenseRatio, currencyHedged) => ({ ticker, fundIsin: ticker, expenseRatio, currencyHedged, listingCount: 1, venues: [] });
  const group = { indexKey: "SP500", fundCount: 4, fundsWithFee: 3, fundsWithoutFee: 1, cheapestFee: 0.0003, dearestFee: 0.0028 };
  const ask = funds => {
    answers = { "/api/etfs/index/SP500": { ...group, funds } };
    return connected({ researchOnly: true }, async client => {
      const result = await client.callTool({ name: "get_etf_index_group", arguments: { indexKey: "SP500" } });
      assert.notEqual(result.isError, true, result.content[0].text);
      return result.structuredContent;
    });
  };
  const mixed = await ask([fund("A", 0.0003, false), fund("B", 0.0019, false), fund("C", 0.0028, true), fund("D", null, false)]);
  assert.equal(mixed.coverage.dearestFeePct, 0.28);
  assert.equal(mixed.coverage.currencyHedgedFunds, 1);
  assert.equal(mixed.coverage.dearestFeePctWithoutHedged, 0.19);
  assert.ok(mixed.warnings.some(text => /1 of the 4 funds are currency-hedged/.test(text)));
  const plain = await ask([fund("A", 0.0003, false), fund("B", 0.0019, false)]);
  assert.equal(plain.coverage.currencyHedgedFunds, undefined);
});
