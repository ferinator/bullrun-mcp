import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { requirePublicScope } from "../auth/scopes.js";
import { roundMetric } from "./etfAnalytics.js";
import { fractionToPct, mapWithConcurrency, resolveFundTickers, toolResult, type EtfHolding } from "./etfData.js";
import { readPublicEtfHoldings, readPublicEtfProfile } from "./etfPublicReads.js";
import { classifyHoldings, type Classified } from "./getEtfExposures.js";
import { countryName, HoldingMatcher, identify, majorCurrency, normalizeCountry, normalizeSector } from "./holdingIdentity.js";
import { errorText, failureText, resolveStockTicker, settle, tickerNotFoundText, type TickerResolution } from "./stockIdentity.js";
import { compareText } from "../compareText.js";

/** What a basket line turned out to be; "unopened" is a fund whose holdings are not stored or not loaded. */
type Kind = "stock" | "fund" | "unopened";
interface Line {
  ticker: string; name: string | null; kind: Kind; weightPct: number;
  expenseRatioPct: number | null; holdingsAsOf: string | null; coveredPct: number | null;
  holdings: EtfHolding[]; classified: Classified[]; note: string | null;
}
interface Company { symbol: string | null; name: string | null; weightPct: number; via: Map<string, number>; sector: string | null; country: string | null }

const UNKNOWN = "Not known";
const CASH = "Cash & derivatives";

/** A stored ticker, or a fund written without its exchange ending: VWCE for VWCE.DE. */
async function resolveLine(typed: string): Promise<TickerResolution> {
  const resolution = await resolveStockTicker(typed);
  if (resolution.ticker || resolution.candidates.length) return resolution;
  const [fund] = await resolveFundTickers([typed]);
  return fund.listing ? { ticker: fund.ticker, stock: fund.listing, note: fund.note, candidates: [] } : resolution;
}

async function readLine(typed: string, weightPct: number): Promise<Line | { failed: string }> {
  const resolution = await resolveLine(typed);
  if (!resolution.ticker || !resolution.stock) return { failed: tickerNotFoundText(typed, resolution) };
  const { ticker, stock } = resolution;
  const base = { ticker, name: stock.company ?? null, weightPct, expenseRatioPct: null, holdingsAsOf: null, coveredPct: null,
    holdings: [], classified: [], note: resolution.note };
  if (stock.quoteType?.toUpperCase() !== "ETF") return { ...base, kind: "stock", classified: [{
    weight: 100, cash: false, sector: normalizeSector(stock.sector), country: countryName(normalizeCountry(stock.country)),
    currency: majorCurrency(stock.currency), currencyBasis: null, sectorBasis: null, countryBasis: null, lookupFailed: false }],
    holdings: [{ holdingSymbol: ticker, holdingName: stock.company, holdingIsin: stock.isin, holdingCountry: stock.country,
      weightPct: 100 } as EtfHolding] };
  const [holdingsRead, profileRead] = await Promise.all([settle(readPublicEtfHoldings(ticker)), settle(readPublicEtfProfile(ticker))]);
  const holdings = (holdingsRead.data ?? []).filter(row => Number.isFinite(row.weightPct) && (row.weightPct ?? 0) > 0);
  const expenseRatioPct = fractionToPct(profileRead.data?.expenseRatio);
  if (!holdings.length) return { ...base, kind: "unopened", expenseRatioPct, note: holdingsRead.failure
    ? failureText(`The holdings of ${ticker}`, holdingsRead.failure) : `No holdings are stored for ${ticker}.` };
  const { classified } = await classifyHoldings(holdings, ["sector", "country", "currency"]);
  return { ...base, kind: "fund", expenseRatioPct, holdings, classified, holdingsAsOf: holdings[0].asOfDate ?? null,
    coveredPct: holdings.reduce((sum, row) => sum + (row.weightPct ?? 0), 0) };
}

/** Weights by name over the whole basket, with the part no holding explains kept as its own row. */
function buckets(lines: Line[], field: "sector" | "country" | "currency", limit: number) {
  const totals = new Map<string, number>();
  let known = 0;
  for (const line of lines) {
    for (const row of line.classified) {
      const weight = line.weightPct * row.weight / 100;
      const name = row.cash && field !== "currency" ? CASH : row[field] ?? UNKNOWN;
      totals.set(name, (totals.get(name) ?? 0) + weight);
      known += weight;
    }
  }
  if (100 - known > 0.05) totals.set(UNKNOWN, (totals.get(UNKNOWN) ?? 0) + 100 - known);
  const rows = [...totals].map(([name, weightPct]) => ({ name, weightPct: roundMetric(weightPct, 2) }))
    .sort((a, b) => Number(a.name === UNKNOWN) - Number(b.name === UNKNOWN) || Number(b.weightPct) - Number(a.weightPct));
  return rows.length > limit ? [...rows.slice(0, limit), { name: `${rows.length - limit} more`,
    weightPct: roundMetric(rows.slice(limit).reduce((sum, row) => sum + Number(row.weightPct), 0), 2) }] : rows;
}

export function registerAnalyzeBasket(server: McpServer): void {
  server.registerTool("analyze_basket", {
    title: "Look through a mix of funds and stocks",
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    description: "See what a mix of ETFs and stocks really holds. Give 1 to 20 tickers with weights; every fund is opened and its companies are added to the ones held directly. Returns the largest companies with their combined weight and where it comes from, the split by sector, country and currency, companies held through more than one line, concentration, the average fund fee, and how much of the mix could be opened. Use for \"how much NVIDIA do I own through my funds\", \"is this portfolio diversified\" or \"does adding this ETF change anything\". Needs no account and stores nothing; for a portfolio saved in Bullrun use get_portfolio_analytics. Describes holdings, not advice. Read-only.",
    inputSchema: {
      holdings: z.array(z.strictObject({
        ticker: z.string().trim().min(1).max(40).describe("Bullrun ticker of a stock or ETF, e.g. IWDA.L, EMIM.AS, NVDA. Find it with search_stocks or search_etfs."),
        weight: z.number().positive().describe("Share of the mix. Percentages or amounts in one currency: only the proportions count."),
      })).min(1).max(20).describe("The mix, one entry per ticker."),
      topCompanies: z.number().int().min(5).max(50).default(15).describe("How many of the largest companies to list."),
    },
  }, async args => {
    try {
      requirePublicScope("read:market");
      const total = args.holdings.reduce((sum, holding) => sum + holding.weight, 0);
      const merged = new Map<string, number>();
      for (const { ticker, weight } of args.holdings) merged.set(ticker.toUpperCase(), (merged.get(ticker.toUpperCase()) ?? 0) + weight / total * 100);
      const read = await mapWithConcurrency([...merged], 4, ([ticker, weightPct]) => readLine(ticker, weightPct));
      const missing = read.filter((line): line is { failed: string } => "failed" in line);
      // A mix without one of its lines is another mix, so nothing is worked out from the rest.
      if (missing.length) return { isError: true, content: [{ type: "text" as const,
        text: `Nothing was calculated, because not every ticker is known. ${missing.map(line => line.failed).join(" ")}` }] };
      const lines = read as Line[];

      const companies = new HoldingMatcher<Company>();
      for (const line of lines) {
        line.holdings.forEach((row, index) => {
          const identity = identify(row);
          const facts = line.classified[index];
          if (identity.cash || facts?.cash || (!identity.isin && !identity.baseSymbol && !identity.nameKey)) return;
          const weight = line.weightPct * (row.weightPct ?? 0) / 100;
          const hit = companies.find(identity);
          const company = hit?.entry.payload ?? { symbol: row.holdingSymbol ?? null, name: row.holdingName ?? null, weightPct: 0,
            via: new Map<string, number>(), sector: null, country: null };
          company.weightPct += weight;
          company.via.set(line.ticker, (company.via.get(line.ticker) ?? 0) + weight);
          company.sector ??= facts?.sector ?? null;
          company.country ??= facts?.country ?? null;
          if (hit) companies.learn(hit.entry, identity);
          else companies.add(identity, company);
        });
      }
      const ranked = companies.entries.map(entry => entry.payload).sort((a, b) => b.weightPct - a.weightPct);
      const repeated = ranked.filter(company => company.via.size > 1);
      const opened = lines.reduce((sum, line) => sum + (line.kind === "unopened" ? 0 : line.weightPct * Math.min(100, line.coveredPct ?? 100) / 100), 0);
      const funds = lines.filter(line => line.kind !== "stock");
      const priced = funds.filter(line => line.expenseRatioPct != null);
      const fundWeight = funds.reduce((sum, line) => sum + line.weightPct, 0);
      const pricedWeight = priced.reduce((sum, line) => sum + line.weightPct, 0);
      const feeOfMix = priced.reduce((sum, line) => sum + line.weightPct * line.expenseRatioPct! / 100, 0);
      const partial = lines.filter(line => line.kind === "fund" && (line.coveredPct ?? 0) < 95);
      const unopened = lines.filter(line => line.kind === "unopened");
      const dates = lines.flatMap(line => line.holdingsAsOf ? [line.holdingsAsOf] : []).sort(compareText);

      return toolResult({
        holdings: lines.map(line => ({ ticker: line.ticker, name: line.name, type: line.kind === "stock" ? "stock" : "fund",
          weightPct: roundMetric(line.weightPct, 2),
          ...(line.kind === "stock" ? {} : { expenseRatioPct: line.expenseRatioPct, companiesStored: line.holdings.length,
            openedPct: line.kind === "unopened" ? 0 : roundMetric(Math.min(100, line.coveredPct ?? 0), 1), holdingsAsOf: line.holdingsAsOf }),
          ...(line.note ? { note: line.note } : {}) })),
        coverage: { openedPct: roundMetric(opened, 1), companies: ranked.length, oldestHoldingsDate: dates[0] ?? null, newestHoldingsDate: dates.at(-1) ?? null },
        concentration: {
          largestCompanyPct: roundMetric(ranked[0]?.weightPct ?? null, 2),
          tenLargestPct: roundMetric(ranked.slice(0, 10).reduce((sum, company) => sum + company.weightPct, 0), 2),
        },
        fees: { averageFundFeePct: pricedWeight ? roundMetric(feeOfMix / pricedWeight * 100, 3) : null,
          costOnWholeMixPct: funds.length && priced.length === funds.length ? roundMetric(feeOfMix, 3) : null,
          fundsWithoutStoredFee: funds.filter(line => line.expenseRatioPct == null).map(line => line.ticker) },
        topCompanies: ranked.slice(0, args.topCompanies).map(company => ({ name: company.name, symbol: company.symbol,
          weightPct: roundMetric(company.weightPct, 2), sector: company.sector, country: company.country,
          from: [...company.via].sort((a, b) => b[1] - a[1]).map(([ticker, weight]) => ({ ticker, weightPct: roundMetric(weight, 2) })) })),
        heldMoreThanOnce: { companies: repeated.length, weightPct: roundMetric(repeated.reduce((sum, company) => sum + company.weightPct, 0), 1) },
        sectors: buckets(lines, "sector", 15), countries: buckets(lines, "country", 15), currencies: buckets(lines, "currency", 10),
        methodology: "Each fund's stored holdings are multiplied by its weight and matched to the same company in other lines by ISIN, symbol or name. Weights are of the whole mix. Currency is the currency the shares are quoted in, not currency risk after hedging.",
        warnings: [
          ...(Math.abs(total - 100) > 0.5 ? [`The weights added up to ${roundMetric(total, 2)}; they were scaled to 100%.`] : []),
          ...(unopened.length ? [`${unopened.map(line => line.ticker).join(", ")} could not be opened (${roundMetric(unopened.reduce((sum, line) => sum + line.weightPct, 0), 1)}% of the mix), so its companies are missing below.`] : []),
          ...(partial.length ? [`Only part of ${partial.map(line => `${line.ticker} (${roundMetric(line.coveredPct, 0)}%)`).join(", ")} is stored. Company weights are therefore the least you hold, not the exact figure.`] : []),
          ...(fundWeight && dates.length && dates[0] !== dates.at(-1) ? [`The funds' holdings are from different days, ${dates[0]} to ${dates.at(-1)}.`] : []),
        ],
      });
    } catch (err) {
      return { isError: true, content: [{ type: "text" as const, text: errorText(err, "The basket", "The basket could not be analyzed. Retry later, or with fewer holdings.") }] };
    }
  });
}
