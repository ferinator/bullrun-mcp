import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { bullrunGet } from "../bullrun.js";
import { requirePublicScope } from "../auth/scopes.js";
import { labelQuarter, quarterLabels, type LabelledQuarter } from "./fiscalPeriods.js";
import { dividendCurrencyWarnings,
  failureText,
  identityPayload,
  resolveStockTicker,
  settle,
  TICKER_CONVENTION,
  tickerNotFoundText,
  tidy,
} from "./stockIdentity.js";
import { reportedEbitdaWarnings } from "./financialQuality.js";

interface Valuation {
  ticker: string;
  tradeDate: string;
  marketCap: number | null;
  peRatio: number | null;
  dividendYield: number | null;
  annualDividendPerShare: number | null;
  /** "rolled-forward" when the API moved an older snapshot's market cap and P/E to the latest close, else "snapshot". */
  basis?: string | null;
  /** The vendor snapshot's own date; tradeDate is the close the figures are at. */
  snapshotDate?: string | null;
}

/** GET /api/valuations/{ticker}/pe-history: all stored P/E ratios in one summary. */
interface PeHistory {
  from: string | null;
  to: string | null;
  days: number;
  daysWithoutPe: number;
  belowCurrentPct: number | null;
  lowest: number | null;
  lowerQuarter: number | null;
  median: number | null;
  upperQuarter: number | null;
  highest: number | null;
  years: Array<{ year: number; days: number; median: number | null }>;
}

/** Most US shares have daily figures since 2016, most others a few since 2026: under a year is no yardstick. */
function peIsLongEnough(h: PeHistory): boolean {
  return h.days >= 100 && Date.parse(h.to ?? "") - Date.parse(h.from ?? "") >= 365 * 86_400_000;
}

function pePast(h: PeHistory | null): Record<string, unknown> | null {
  if (!h?.days) return null;
  return {
    since: h.from,
    until: h.to,
    days: h.days,
    ...(h.daysWithoutPe ? { daysWithoutPe: h.daysWithoutPe } : {}),
    lowest: h.lowest,
    lowerQuarter: h.lowerQuarter,
    median: h.median,
    upperQuarter: h.upperQuarter,
    highest: h.highest,
    ...(peIsLongEnough(h) ? {
      daysBelowTodaysPePct: h.belowCurrentPct,
      medianByYear: Object.fromEntries(h.years.map((y) => [y.year, y.median])),
    } : {}),
  };
}

/** Say when the market cap and P/E were moved to the latest close, and from which snapshot. */
function valuationBasis(v: Valuation): { basis?: string; snapshotDate?: string } {
  if (v.basis === "rolled-forward" && v.snapshotDate) return { basis: v.basis, snapshotDate: v.snapshotDate };
  return v.basis === "snapshot" ? { basis: v.basis } : {};
}

interface Price {
  ticker: string;
  tradeDate: string;
  closePrice: number | null;
  openPrice: number | null;
  highPrice: number | null;
  lowPrice: number | null;
  volume: number | null;
  source?: string | null;
  delayNotice?: string | null;
}

interface Financials {
  ticker: string;
  fiscalYear: number | null;
  fiscalQuarter: number | null;
  sourceCurrency: string | null;
  revenue: number | null;
  grossProfit: number | null;
  operatingIncome: number | null;
  ebit?: number | null;
  ebitda: number | null;
  depreciationAndAmortization?: number | null;
  netIncome: number | null;
  dilutedEps: number | null;
  freeCashflow: number | null;
  operatingCashflow: number | null;
  totalDebt: number | null;
  cashAndCashEquivalents: number | null;
  totalAssets: number | null;
  stockholdersEquity: number | null;
  dividendsPerShare: number | null;
}

interface Profile {
  ticker: string;
  longBusinessSummary: string | null;
  website: string | null;
  source?: string | null;
  sourceUrl?: string | null;
  filingPeriodEnd?: string | null;
  attribution?: string | null;
  licenceUrl?: string | null;
}

/** The company's fiscal quarter where that can be worked out; see fiscalPeriods.ts. */
function latestPeriod(fin: Financials, rows: Financials[]): LabelledQuarter & { warning: string | null } {
  const labels = quarterLabels(rows);
  const label = labelQuarter(fin.fiscalYear, fin.fiscalQuarter, labels);
  return fin.fiscalQuarter ? { ...label, warning: labels.warning }
    : { ...label, period: fin.fiscalYear == null ? label.period : `${label.period} (annual)`, warning: null };
}

/** Rows arrive newest-first (fiscal_year desc, fiscal_quarter desc). Prefer the
 *  most recent period that actually carries an income-statement figure, so we
 *  don't surface an empty skeleton annual row. */
function pickLatestFinancials(rows: Financials[] | null): Financials | null {
  if (!rows || rows.length === 0) return null;
  return rows.find((r) => r.revenue != null || r.netIncome != null) ?? rows[0];
}

export function registerGetStockMetrics(server: McpServer): void {
  server.registerTool(
    "get_stock_metrics",
    {
      title: "Get stock metrics",
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
      description:
        "Fetch a consolidated metrics snapshot for a single stock by ticker: identity (company, exchange, currency, sector, industry, country, ISIN), latest daily price (OHLCV), latest valuation (market cap, P/E, dividend yield, annual dividend per share; market cap and P/E are at the latest close, moved there from the vendor's snapshot on its share count and EPS when that is older: basis \"rolled-forward\", snapshotDate the snapshot's date), how today's P/E compares with the company's own past (peHistory: range, quartiles, median by year and the share of days with a lower P/E; daily since 2016 for most US shares, only since 2026 for most others, so read since and days first), the most recent reported financials (revenue, gross/operating income, EBITDA, net income, diluted EPS, free & operating cash flow, total debt, cash, total assets, equity) and a short company description. Prices are in the listing's trading currency; financials in their own sourceCurrency. " + TICKER_CONVENTION + " Read-only.",
      inputSchema: {
        ticker: z.string().min(1)
          .describe("The stock ticker as Bullrun lists it, e.g. \"AAPL\", \"BMW\", \"NESN\", \"6324.T\", \"0700.HK\" or \"005930\". A bare numeric code is resolved when exactly one listing matches."),
      },
    },
    async (args) => {
      try {
        requirePublicScope("read:market");
        if (!args.ticker.trim()) {
          return { isError: true, content: [{ type: "text", text: "ticker is required" }] };
        }
        const resolution = await resolveStockTicker(args.ticker);
        if (!resolution.ticker) {
          return { content: [{ type: "text", text: tickerNotFoundText(args.ticker, resolution) }] };
        }
        const ticker = resolution.ticker;
        const identity = resolution.stock;
        const enc = encodeURIComponent(ticker);

        // Each read keeps its own failure: a 429 on one of them is no evidence that
        // nothing is stored, so its section is null with a warning that says why.
        const [valuationsRead, pricesRead, financialsRead, profileRead, peHistoryRead] = await Promise.all([
          settle(bullrunGet<Valuation[]>(`/api/valuations/${enc}`, { limit: 1 })),
          settle(bullrunGet<Price[]>(`/api/prices/${enc}`, { limit: 1 })),
          settle(bullrunGet<Financials[]>(`/api/financials/${enc}`)),
          settle(bullrunGet<Profile>(`/api/stocks/${enc}/profile`)),
          settle(bullrunGet<PeHistory>(`/api/valuations/${enc}/pe-history`)),
        ]);
        const reads = [
          ["The latest valuation", valuationsRead],
          ["The latest price", pricesRead],
          ["The latest reported financials", financialsRead],
          ["The company description and website", profileRead],
          ["The P/E history", peHistoryRead],
        ] as const;
        if (reads.every(([, read]) => read.failure)) {
          const failure = reads.some(([, read]) => read.failure === "quota") ? "quota" : "unavailable";
          return { isError: true, content: [{ type: "text", text: `get_stock_metrics: ${failureText(`Metrics for ${ticker}`, failure)}` }] };
        }
        const failed = reads.flatMap(([what, read]) => read.failure ? [failureText(what, read.failure)] : []);

        const valuation = valuationsRead.data?.[0] ?? null;
        const price = pricesRead.data?.[0] ?? null;
        const fin = pickLatestFinancials(financialsRead.data);
        const profile = profileRead.data;
        const peHistory = peHistoryRead.data;
        const finPeriod = fin ? latestPeriod(fin, financialsRead.data ?? []) : null;

        const summary = profile?.longBusinessSummary ?? null;
        const payload = {
          ticker,
          ...(resolution.note ? { tickerResolution: resolution.note } : {}),
          identity: identityPayload(identity),
          latestPrice: price
            ? {
                date: price.tradeDate,
                close: tidy(price.closePrice),
                open: tidy(price.openPrice),
                high: tidy(price.highPrice),
                low: tidy(price.lowPrice),
                volume: price.volume,
                ...(price.source ? { source: price.source } : {}),
                ...(price.delayNotice ? { delayNotice: price.delayNotice } : {}),
              }
            : null,
          valuation: valuation
            ? {
                date: valuation.tradeDate,
                ...valuationBasis(valuation),
                marketCap: valuation.marketCap,
                peRatio: tidy(valuation.peRatio, 5),
                dividendYieldPct: tidy(valuation.dividendYield, 5),
                annualDividendPerShare: tidy(valuation.annualDividendPerShare),
              }
            : null,
          peHistory: pePast(peHistory),
          latestFinancials: fin && finPeriod
            ? {
                period: finPeriod.period,
                fiscalYear: finPeriod.fiscalYear,
                fiscalQuarter: finPeriod.fiscalQuarter,
                ...(finPeriod.calendarQuarter ? { calendarQuarter: finPeriod.calendarQuarter } : {}),
                sourceCurrency: fin.sourceCurrency,
                revenue: fin.revenue,
                grossProfit: fin.grossProfit,
                operatingIncome: fin.operatingIncome,
                ebitda: fin.ebitda,
                netIncome: fin.netIncome,
                dilutedEps: tidy(fin.dilutedEps),
                freeCashflow: fin.freeCashflow,
                operatingCashflow: fin.operatingCashflow,
                totalDebt: fin.totalDebt,
                cash: fin.cashAndCashEquivalents,
                totalAssets: fin.totalAssets,
                stockholdersEquity: fin.stockholdersEquity,
                dividendsPerShare: tidy(fin.dividendsPerShare),
                ...(fin.dividendsPerShare != null ? { dividendsPerShareCurrency: identity?.currency ?? null } : {}),
              }
            : null,
          description: summary ? (summary.length > 900 ? `${summary.slice(0, 900)}...` : summary) : null,
          ...(profile?.source
            ? {
                profileSource: {
                  source: profile.source,
                  filingUrl: profile.sourceUrl ?? null,
                  filingPeriodEnd: profile.filingPeriodEnd ?? null,
                  attribution: profile.attribution ?? null,
                  ...(profile.licenceUrl ? { licenceUrl: profile.licenceUrl } : {}),
                },
              }
            : {}),
          website: profile?.website ?? null,
          warnings: [
            ...(price?.delayNotice ? [price.delayNotice] : []),
            ...failed,
            ...(peHistory?.days && !peIsLongEnough(peHistory)
              ? [`The stored P/E history of ${ticker} is short: ${peHistory.days} days since ${peHistory.from}. It cannot tell whether today's P/E is high or low for this company.`] : []),
            ...(fin?.dividendsPerShare != null ? dividendCurrencyWarnings(identity?.currency, [fin.sourceCurrency]) : []),
            ...(finPeriod?.warning ? [finPeriod.warning] : []),
            ...(fin && finPeriod ? reportedEbitdaWarnings([{
              period: finPeriod.period,
              ebit: fin.ebit,
              ebitda: fin.ebitda,
              depreciationAndAmortization: fin.depreciationAndAmortization,
            }]) : []),
          ],
        };

        return { content: [{ type: "text", text: JSON.stringify(payload, null, 2) }] };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return { isError: true, content: [{ type: "text", text: `get_stock_metrics failed: ${msg}` }] };
      }
    },
  );
}
