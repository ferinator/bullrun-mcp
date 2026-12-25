import assert from "node:assert/strict";
import http from "node:http";
import { after, before, test } from "node:test";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

let upstream;
let registerSearchStocks;
const row = (fields) => ({ quoteType: "EQUITY", primaryTicker: null, lifecycleStatus: "ACTIVE", ...fields });
const listings = [
  { ticker: "6324.T", company: "Harmonic Drive Systems Inc.", exchange: "TSE", currency: "JPY", country: "Japan" },
  { ticker: "K3R", company: "HARMONIC DRIVE", exchange: "F", currency: "EUR", country: "Japan" },
].map(fields => row({ ...fields, isin: "JP3765150002" }));
// Sanhua as stored: the Shenzhen A share has no ISIN; the Hong Kong H share and its
// Frankfurt line share CNE100006Z79. The Frankfurt row carries the short provider label
// that exactly matches the query, as K3R does for Harmonic Drive.
const sanhua = [
  row({ ticker: "002050.SZ", company: "ZHEJIANG SANHUA INTELLIGENT CONTROLS CO.,LTD.", exchange: "SZ", currency: "CNY", country: "China", isin: null }),
  row({ ticker: "2050.HK", company: "Zhejiang Sanhua Intelligent Controls Co.,Ltd", exchange: "HK", currency: "HKD", country: "China", isin: "CNE100006Z79" }),
  row({ ticker: "I19", company: "SANHUA", exchange: "F", currency: "EUR", country: "China", isin: "CNE100006Z79" }),
];
// No home-venue line in Bullrun: an Irish issuer seen only in Frankfurt and London.
const awayOnly = [
  row({ ticker: "A1B", company: "Away Holdings", exchange: "F", currency: "EUR", country: "Ireland", isin: "IE000AWAY001" }),
  row({ ticker: "AWAY", company: "Away Holdings plc", exchange: "LSE", currency: "GBX", country: "Ireland", isin: "IE000AWAY001" }),
];

// The API's own order, by match and size. It cannot tell which listing is at home.
const ford = [
  row({ ticker: "F", company: "Ford Motor Company", exchange: "NYSE", currency: "USD", country: "United States", isin: "US3453708600" }),
  row({ ticker: "FO9A", company: "Ford Otomotiv Sanayi A.S", exchange: "F", currency: "EUR", country: "Turkey", isin: null }),
  row({ ticker: "AHT", company: "Ashford Hospitality Trust Inc", exchange: "NYSE", currency: "USD", country: "United States", isin: null }),
  row({ ticker: "3686.HK", company: "Clifford Modern Living Holdings Ltd", exchange: "HK", currency: "HKD", country: "China", isin: null }),
];
const nestle = [
  row({ ticker: "NESM", company: "Nestl\u00e9 S.A", exchange: "F", currency: "EUR", country: "Switzerland", isin: "US6410694060" }),
  row({ ticker: "NESN", company: "Nestle S.A.", exchange: "SW", currency: "CHF", country: "Switzerland", isin: "CH0038863350" }),
  row({ ticker: "NESTLEIND.NS", company: "Nestle India Ltd.", exchange: "NSE", currency: "INR", country: "India", isin: "INE239A01024" }),
];
// The home share is a line of the New York page here: the page holds the data and stays first.
const novo = [
  row({ ticker: "NVO", company: "Novo Nordisk", exchange: "NYSE", currency: "USD", country: "Denmark", isin: "US6701002056" }),
  row({ ticker: "NOVO-B", company: "Novo Nordisk A/S", exchange: "CO", currency: "DKK", country: "Denmark", isin: "DK0062498333", primaryTicker: "NVO" }),
];
const sap = row({ ticker: "SAP", company: "Sap SE", exchange: "NYSE", currency: "USD", country: "Germany", isin: "US8030542042" });
const sapiens = row({ ticker: "SPNS", company: "Sapiens International", exchange: "NASDAQ", currency: "USD", country: "Israel", isin: null });
const dormant = row({ ticker: "0NW4", company: "SAP SE", exchange: "LSE", currency: "EUR", country: "Germany", isin: "DE0007164600", lifecycleStatus: "DORMANT" });
const delta = [
  row({ ticker: "DAL", company: "Delta Air Lines Inc", exchange: "NYSE", currency: "USD", country: "United States", isin: "US2473617023" }),
  row({ ticker: "DELTA", company: "Delta Technologies Nyrt", exchange: "BUD", currency: "HUF", country: "Hungary", isin: "HU0000094000" }),
  row({ ticker: "DELTACORP.NS", company: "Delta Corp Ltd.", exchange: "NSE", currency: "INR", country: "India", isin: "INE124G01033" }),
];
const meta = [
  row({ ticker: "META", company: "Meta Platforms Inc", exchange: "NASDAQ", currency: "USD", country: "United States", isin: "US30303M1027" }),
  row({ ticker: "WOLF.DE", company: "Meta Wolf AG", exchange: "XETRA", currency: "EUR", country: "Germany", isin: null }),
];
const byTerm = { Delta: delta, DELTA: delta, Meta: meta, Sanhua: sanhua, "Away Holdings": awayOnly, Ford: ford, Nestle: nestle, "Nestl\u00e9": nestle, "Novo Nordisk": novo,
  "SAP SE": [sap, sapiens], "BRK.B": [], "BRK-B": [row({ ticker: "BRK-B", company: "Berkshire Hathaway Inc - Class B", exchange: "NYSE", currency: "USD", country: "United States", isin: "US0846707026" })] };

before(async () => {
  upstream = http.createServer((req, res) => {
    const query = new URL(req.url, "http://stub").searchParams;
    const term = query.get("search");
    const isin = term === "DE0007164600" ? (query.get("includeInactive") === "true" ? [dormant] : []) : null;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(isin ?? byTerm[term] ?? listings));
  });
  await new Promise(resolve => upstream.listen(0, "127.0.0.1", resolve));
  process.env.BULLRUN_API_BASE = `http://127.0.0.1:${upstream.address().port}`;
  ({ registerSearchStocks } = await import("../dist/tools/searchStocks.js"));
});

after(async () => {
  upstream.closeAllConnections();
  await new Promise(resolve => upstream.close(resolve));
});

async function search(args) {
  const server = new McpServer({ name: "stock-search-names-test", version: "1" });
  registerSearchStocks(server);
  const client = new Client({ name: "stock-search-names-client", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const result = await client.callTool({ name: "search_stocks", arguments: args });
    assert.equal(result.isError, undefined);
    return result.structuredContent;
  } finally {
    await client.close();
    await server.close();
  }
}

test("an exact provider name keeps the home listing visible, and the home listing ranks first", async () => {
  const result = await search({ query: "Harmonic Drive" });
  assert.equal(result.status, "ambiguous");
  assert.equal(result.resolvedTicker, null);
  assert.equal(result.candidateCount, 2);
  // Same ISIN: Tokyo is the issuer's home venue, so it leads Frankfurt's exact-name line.
  assert.deepEqual(result.candidates.map(row => row.ticker), ["6324.T", "K3R"]);
  assert.equal(result.candidates[0].match, "name_or_symbol_search");
  assert.equal(result.candidates[1].match, "exact_company_name");
});

test("limited name results disclose the omitted listings", async () => {
  const result = await search({ query: "Harmonic Drive", limit: 1 });
  assert.equal(result.status, "ambiguous");
  assert.equal(result.candidateCount, 2);
  assert.equal(result.returnedCount, 1);
  assert.deepEqual(result.candidates.map(row => row.ticker), ["6324.T"]);
  assert.equal(result.coverage.mayBeTruncated, true);
  assert.ok(result.warnings.some(warning => /Additional candidates/.test(warning)));
});

test("an exact native ticker still selects the requested listing", async () => {
  const result = await search({ query: "6324.T" });
  assert.equal(result.status, "resolved");
  assert.equal(result.resolvedTicker, "6324.T");
  assert.deepEqual(result.candidates.map(row => row.ticker), ["6324.T"]);
});

test("a Frankfurt line ranks after its Hong Kong H share, and the A share keeps its place", async () => {
  const result = await search({ query: "Sanhua" });
  assert.equal(result.status, "ambiguous");
  assert.equal(result.resolvedTicker, null, "a name search never resolves");
  assert.deepEqual(result.candidates.map(row => row.ticker), ["002050.SZ", "2050.HK", "I19"]);
  assert.deepEqual(result.candidates.map(row => row.match), ["name_or_symbol_search", "name_or_symbol_search", "exact_company_name"]);
});

test("a security with no home-venue listing keeps its order", async () => {
  const result = await search({ query: "Away Holdings" });
  assert.deepEqual(result.candidates.map(row => row.ticker), ["A1B", "AWAY"]);
  assert.equal(result.candidates[0].match, "exact_company_name");
});

test("the closest match leads, not the first ticker of the alphabet", async () => {
  const result = await search({ query: "Ford", limit: 2 });
  assert.deepEqual(result.candidates.map(row => row.ticker), ["F", "FO9A"]);
});

test("a word that is a small company's ticker does not hide the large company of that name", async () => {
  const word = await search({ query: "Delta" });
  assert.equal(word.status, "ambiguous");
  assert.equal(word.resolvedTicker, null);
  assert.deepEqual(word.candidates.map(row => row.ticker), ["DAL", "DELTA", "DELTACORP.NS"]);
  assert.equal(word.candidates[1].match, "exact_native_ticker");
  assert.ok(word.warnings.some(text => /DELTA is the ticker of Delta Technologies Nyrt/.test(text)));
  const ticker = await search({ query: "DELTA" });
  assert.equal(ticker.resolvedTicker, "DELTA");
  assert.deepEqual(ticker.candidates.map(row => row.ticker), ["DELTA"]);
  assert.equal((await search({ query: "Meta" })).resolvedTicker, "META");
});

test("the share leads its receipt, from its home market, accents or not", async () => {
  for (const query of ["Nestle", "Nestl\u00e9"]) {
    const result = await search({ query });
    assert.deepEqual(result.candidates.map(row => row.ticker), ["NESN", "NESM", "NESTLEIND.NS"], query);
  }
});

test("a line of a company never moves ahead of the primary listing it points at", async () => {
  const result = await search({ query: "Novo Nordisk" });
  assert.deepEqual(result.candidates.map(row => row.ticker), ["NVO", "NOVO-B"]);
});

test("an ISIN on a line that stopped trading leads to the company's active listing, as a suggestion", async () => {
  const result = await search({ query: "DE0007164600" });
  assert.equal(result.status, "candidate");
  assert.equal(result.resolvedTicker, null);
  assert.deepEqual(result.candidates.map(row => row.ticker), ["SAP"]);
  assert.equal(result.candidates[0].match, "same_company_as_retired_isin_line");
  assert.ok(result.warnings.some(warning => /0NW4.*no longer active.*different ISIN/.test(warning)), result.warnings.join("\n"));
});

test("a US share class typed with a dot finds the dashed ticker", async () => {
  const result = await search({ query: "BRK.B" });
  assert.equal(result.status, "resolved");
  assert.equal(result.resolvedTicker, "BRK-B");
});
