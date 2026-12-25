import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { requirePublicScope } from "../auth/scopes.js";
import { tidy } from "./stockIdentity.js";
import { runStockScreen, storedCountry, storedSector, unknownFilterWarnings, type StockScreen } from "./stockScreen.js";
import { runThemeScreen, shownEvidence, themeCriteria, themeInput, themeWarnings } from "./stockThemes.js";
import { strictItem } from "./strictInput.js";
import { listStockScreenPresets, runStockScreenPreset, STOCK_SCREEN_PRESETS, STOCK_SCREEN_PRESET_KEYS } from "./screenStockPresets.js";

/**
 * The whole-universe screener rule engine is the heaviest upstream call (it evaluates rules
 * across the entire universe and can take tens of seconds on a broad/cold query), so it uses
 * a longer timeout than the default single-ticker read to avoid spurious client-side aborts
 * (which would surface as "operation aborted due to timeout" and still burn API quota).
 */
const SCREENER_TIMEOUT_MS = 45_000;

/** Shape of one row from POST /api/screener/filter?amounts=usd (ScreenerResult DTO).
 *  Series are newest-first; index 0 is the most recent period. */
interface ScreenerResult {
  ticker: string;
  company?: string | null;
  exchange?: string | null;
  latestRevenue?: number | null;
  latestNetIncome?: number | null;
  latestGrossProfit?: number | null;
  latestOperatingIncome?: number | null;
  latestEbitda?: number | null;
  latestFreeCashflow?: number | null;
  latestDilutedEps?: number | null;
  latestOperatingCashflow?: number | null;
  latestCash?: number | null;
  latestTotalAssets?: number | null;
  latestTotalDebt?: number | null;
  latestStockholdersEquity?: number | null;
  latestDividendsPerShare?: number | null;
  revenueSeries?: (number | null)[] | null;
  netIncomeSeries?: (number | null)[] | null;
  grossProfitSeries?: (number | null)[] | null;
  operatingIncomeSeries?: (number | null)[] | null;
  ebitdaSeries?: (number | null)[] | null;
  freeCashflowSeries?: (number | null)[] | null;
  dilutedEpsSeries?: (number | null)[] | null;
  operatingCashflowSeries?: (number | null)[] | null;
  dividendsPerShareSeries?: (number | null)[] | null;
  marketCap?: number | null;
  /** The unit of marketCap; GBX is pence. */
  currency?: string | null;
  /** The currency of the reported figures. */
  financialCurrency?: string | null;
  marketCapUsd?: number | null;
  /** US dollars per unit of the reported figures. */
  filingUsdRate?: number | null;
  peRatio?: number | null;
  dividendYield?: number | null;
  sector?: string | null;
  industry?: string | null;
  country?: string | null;
}

interface ProjectedRow {
  ticker: string;
  company?: string | null;
  exchange?: string | null;
  sector?: string | null;
  industry?: string | null;
  country?: string | null;
  marketCapUsd?: number | null;
  marketCap?: number | null;
  quoteCurrency?: string | null;
  peRatio?: number | null;
  dividendYield?: number | null;
  reportingCurrency?: string | null;
  reportingToUsd?: number | null;
  latestRevenue?: number | null;
  revenueGrowthPct?: number | null;
  latestNetIncome?: number | null;
  netIncomeGrowthPct?: number | null;
  latestGrossProfit?: number | null;
  grossProfitGrowthPct?: number | null;
  latestOperatingIncome?: number | null;
  operatingIncomeGrowthPct?: number | null;
  latestEbitda?: number | null;
  ebitdaGrowthPct?: number | null;
  latestFreeCashflow?: number | null;
  freeCashflowGrowthPct?: number | null;
  latestDilutedEps?: number | null;
  epsGrowthPct?: number | null;
  latestOperatingCashflow?: number | null;
  operatingCashflowGrowthPct?: number | null;
  latestCash?: number | null;
  latestTotalAssets?: number | null;
  latestTotalDebt?: number | null;
  latestStockholdersEquity?: number | null;
  latestDividendsPerShare?: number | null;
  dividendGrowthPct?: number | null;
}

const SCREENING_METRICS = [
  "revenueGrowthPct",
  "netIncomeGrowthPct",
  "grossProfitGrowthPct",
  "operatingIncomeGrowthPct",
  "ebitdaGrowthPct",
  "freeCashflowGrowthPct",
  "epsGrowthPct",
  "operatingCashflowGrowthPct",
  "dividendGrowthPct",
  "latestRevenue",
  "latestNetIncome",
  "latestGrossProfit",
  "latestOperatingIncome",
  "latestEbitda",
  "latestDilutedEps",
  "latestDividendsPerShare",
  "latestFreeCashflow",
  "latestOperatingCashflow",
  "latestCash",
  "latestTotalAssets",
  "latestTotalDebt",
  "latestStockholdersEquity",
  "marketCap",
  "peRatio",
  "dividendYield",
  // Worked out by the API from the figures above; returned per row under metrics.
  "grossMarginPct", "operatingMarginPct", "netMarginPct", "ebitdaMarginPct", "fcfMarginPct",
  "returnOnEquityPct", "returnOnAssetsPct", "returnOnCapitalPct", "returnOnCapitalEmployedPct",
  "debtToEquity", "debtToAssets", "netDebt", "netDebtToEbitda", "currentRatio", "interestCoverage", "payoutRatioPct",
  "priceToBook", "priceToSales", "priceToFcf", "enterpriseValue", "evToEbitda", "evToSales",
  "fcfYieldPct", "earningsYieldPct", "pegRatio",
  "return1mPct", "return3mPct", "return6mPct", "return1yPct", "returnYtdPct",
  "pctBelow52wHigh", "pctAbove52wLow", "volatility1yPct", "avgVolume90d", "avgTurnover90d", "riskScore",
] as const;
/** Metrics a result row has no field of its own for. */
const ROW_METRICS = new Set<string>(["marketCap", "peRatio", "dividendYield"]);
const needsValue = (metric: string) => !ROW_METRICS.has(metric) && !metric.startsWith("latest") && !metric.endsWith("GrowthPct");

const SORT_KEYS = [...SCREENING_METRICS, "revenueGrowth"] as const;
const FILTER_OPERATORS = [">=", "<=", ">", "<", "=", ".."] as const;
const VALUE_UNITS = ["", "K", "M", "B", "T"] as const;

type ScreenerMetricKey = (typeof SCREENING_METRICS)[number];
type FilterOperator = (typeof FILTER_OPERATORS)[number];
type FilterValueUnit = (typeof VALUE_UNITS)[number];

interface ScreenerRule {
  id: string;
  metric: ScreenerMetricKey;
  operator: FilterOperator;
  value: string;
  valueMax: string;
  unit: FilterValueUnit;
  groupId: number;
}

interface ScreenerFilterPayload {
  rules: ScreenerRule[];
  lookbackMode: "annual" | "quarterly";
  lookback: number;
  sector: string;
  industry: string;
  country: string;
  countries: string[];
  includeSecondary: boolean;
}

/** Period-over-period growth (newest vs previous) as a percent, or null when
 *  either value is missing or the base is zero. */
function pctGrowth(series: (number | null)[] | null | undefined): number | null {
  if (!series || series.length < 2) return null;
  const latest = series[0];
  const prev = series[1];
  if (latest == null || prev == null || prev === 0) return null;
  return Number((((latest - prev) / Math.abs(prev)) * 100).toFixed(2));
}

function stringValue(value: string | number | undefined): string {
  return value == null ? "" : String(value);
}

/** The values of ratio, price and risk metrics the screen used, rounded for reading. */
function metricsOf(values: Record<string, number | null> | undefined): { metrics?: Record<string, number | null> } {
  const shown = Object.entries(values ?? {}).filter(([metric]) => needsValue(metric))
    .map(([metric, value]) => [metric, value == null ? null : Math.abs(value) >= 1e6 ? Math.round(value) : tidy(value, 5)] as const);
  return shown.length ? { metrics: Object.fromEntries(shown) } : {};
}

function normalizeSortBy(sortBy: (typeof SORT_KEYS)[number]): ScreenerMetricKey {
  return sortBy === "revenueGrowth" ? "revenueGrowthPct" : sortBy;
}

function appendGlobalRule(rules: ScreenerRule[], rule: Omit<ScreenerRule, "id" | "groupId">): void {
  const groupIds = [...new Set(rules.map((r) => r.groupId))];
  if (groupIds.length === 0) groupIds.push(1);
  for (const groupId of groupIds) {
    rules.push({ ...rule, id: `${rule.metric}-${groupId}`, groupId });
  }
}

const inputSchema = {
  action: z.enum(["list_presets", "run"]).default("run")
    .describe("list_presets discloses named screens without any backend request; run executes a preset or custom rules and uses the metered screening budget."),
  preset: z.enum(STOCK_SCREEN_PRESET_KEYS).optional()
    .describe("Optional named screen. Presets use disclosed fixed rules/sorting, annual lookback (2-10 years), primary active listings and a default limit of 20 (maximum 50). Omit for custom rules; do not combine with rules or minMarketCap."),
  sector: z.string().optional()
    .describe("Sector to filter by: Technology, Healthcare, Financial Services, Consumer Cyclical, Consumer Defensive, Industrials, Energy, Basic Materials, Utilities, Real Estate or Communication Services. Omit for all sectors."),
  industry: z.string().optional()
    .describe("Exact industry name to filter by, e.g. \"Software - Infrastructure\". Omit for all industries."),
  country: z.string().optional()
    .describe("Country to filter by, e.g. \"United States\" (or USA), \"Germany\". Omit for all countries."),
  countries: z.array(z.string()).optional()
    .describe("Countries to include. Use this for multi-country screens; it overrides country when provided."),
  ...themeInput,
  lookbackMode: z.enum(["annual", "quarterly"]).optional()
    .describe("Whether rule evaluation uses annual or quarterly reporting periods. Default annual; presets require annual."),
  lookback: z.number().int().min(1).max(40).optional()
    .describe("How many reporting periods to evaluate (default 3). Growth rules need at least 2 comparable periods; presets require 2-10 annual observations."),
  mode: z.enum(["annual", "quarterly"]).optional()
    .describe("Deprecated alias for lookbackMode; kept for compatibility."),
  periods: z.number().int().min(1).max(40).optional()
    .describe("Deprecated alias for lookback; kept for compatibility."),
  rules: z.array(strictItem("A rule", {
    metric: z.enum(SCREENING_METRICS)
      .describe("Metric to filter on. Pct metrics are percentage points (15 = 15%); multiples and ratios are plain numbers. Profitability: margins, returnOnEquityPct, returnOnCapitalPct (ROIC). Balance sheet: debtToEquity, netDebtToEbitda, currentRatio, interestCoverage. Valuation: priceToBook, priceToSales, evToEbitda, fcfYieldPct, pegRatio. Price: return1yPct, pctBelow52wHigh, volatility1yPct. riskScore is Bullrun's 0-100 composite, higher = more strain."),
    operator: z.enum(FILTER_OPERATORS).default(">=")
      .describe("Comparison operator. Use '..' for an inclusive between range."),
    value: z.union([z.string(), z.number()]).optional()
      .describe("Threshold value. For money metrics, combine with unit for K/M/B/T scaling."),
    valueMax: z.union([z.string(), z.number()]).optional()
      .describe("Upper bound for '..' range rules. Ignored for other operators."),
    unit: z.enum(VALUE_UNITS).default("")
      .describe("Optional money unit for money metrics: '', K, M, B or T."),
    groupId: z.number().int().min(1).default(1)
      .describe("Rules with the same groupId are ANDed; different groups are ORed."),
  })).optional()
    .describe("Fundamental rules. Same groupId means AND; different groupIds mean OR. Money thresholds (market cap, revenue, cash, EPS and so on) are in US dollars, whatever currency a company reports in."),
  minMarketCap: z.number().min(0).optional()
    .describe("Minimum market cap in US dollars, e.g. 1000000000 for 1 billion. Added to every rule group."),
  includeSecondary: z.boolean().default(false)
    .describe("Include secondary cross-listings of the same security. Default false (primary listings only)."),
  includeInactive: z.boolean().default(false)
    .describe("Include delisted/inactive tickers with no recent price bar. Default false."),
  sortBy: z.enum(SORT_KEYS).optional()
    .describe("Metric to sort by; money metrics are ranked in US dollars. Custom default marketCap; presets use their disclosed sorting. revenueGrowth is accepted as an alias for revenueGrowthPct."),
  order: z.enum(["desc", "asc"]).optional()
    .describe("Sort direction. Custom default desc; presets use their disclosed order. Nulls always sort last regardless of direction."),
  limit: z.number().int().min(1).max(100).optional()
    .describe("Maximum stocks to return: custom default 25 (1-100), preset default 20 (1-50)."),
};

export function registerScreenStocks(server: McpServer): void {
  server.registerTool(
    "screen_stocks",
    {
      title: "Screen stocks",
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
      description:
        "Screen the global Bullrun stock universe with the app rule engine using custom rules on 61 metrics (growth, margins, ROE and ROIC, debt, valuation multiples, free-cash-flow yield, price performance, volatility, risk score) or named presets: profitable value, dividend income, growth and cash flow, cash generators, dividend growth. action=list_presets discloses exact thresholds, units, annual lookback and sorting without any backend request. action=run (default) executes one preset or custom rules; running uses the API's metered screening budget. theme finds defense or nuclear energy companies across all industries, with role, buyer country and source for each. Custom screens support sector/industry/country, listing controls, annual/quarterly lookback, AND/OR rule groups and money units. Money rules and sorting are in US dollars; each row returns marketCapUsd beside the company's own amounts and their currencies. totalMatches counts every match, not only the rows returned. Presets are mechanical starting points, not recommendations or famous-investor strategies. Read-only.",
      inputSchema,
    },
    async (args) => {
      try {
        requirePublicScope("read:market");
        if (args.action === "list_presets") return listStockScreenPresets();
        const criteria = themeCriteria(args);
        if (args.preset) {
          if (criteria) throw new Error("Named presets have no theme. Use action=list_presets to copy a preset's rules, and add them to a theme screen.");
          const preset = STOCK_SCREEN_PRESETS[args.preset];
          if (args.rules !== undefined || args.minMarketCap != null) {
            throw new Error("Choose a preset or custom rules/minMarketCap, not both. Use action=list_presets to copy and edit a preset's disclosed rules.");
          }
          if (args.lookbackMode === "quarterly" || args.mode === "quarterly" || args.includeSecondary || args.includeInactive) {
            throw new Error("Named presets require annual lookback and primary active listings. Copy their disclosed rules into a custom screen to change these controls.");
          }
          if (args.sortBy != null && normalizeSortBy(args.sortBy) !== preset.sortBy || args.order != null && args.order !== preset.order) {
            throw new Error("Named presets use their disclosed sorting. Copy the preset rules into a custom screen to change sortBy or order.");
          }
          const lookback = args.lookback ?? args.periods ?? 3;
          const limit = args.limit ?? 20;
          if (lookback < 2 || lookback > 10 || limit > 50) {
            throw new Error("Preset screens accept 2-10 annual observations and a limit of 1-50 stocks.");
          }
          return runStockScreenPreset({ preset: args.preset, sector: args.sector && storedSector(args.sector), industry: args.industry,
            countries: (args.countries ?? (args.country ? [args.country] : [])).map(storedCountry), lookback, limit });
        }
        const sector = args.sector && storedSector(args.sector);
        const country = args.country && storedCountry(args.country);
        const countries = args.countries?.map(storedCountry);
        const lookbackMode = args.lookbackMode ?? args.mode ?? "annual";
        const lookback = args.lookback ?? args.periods ?? 3;
        const sortBy = normalizeSortBy(args.sortBy ?? "marketCap");

        const rules: ScreenerRule[] = (args.rules ?? []).map((rule, idx) => ({
          id: `mcp-rule-${idx + 1}`,
          metric: rule.metric,
          operator: rule.operator ?? ">=",
          value: stringValue(rule.value),
          valueMax: stringValue(rule.valueMax),
          unit: rule.unit ?? "",
          groupId: rule.groupId ?? 1,
        }));

        if (args.minMarketCap != null) {
          appendGlobalRule(rules, {
            metric: "marketCap",
            operator: ">=",
            value: String(args.minMarketCap),
            valueMax: "",
            unit: "",
          });
        }

        const filter: ScreenerFilterPayload = {
          rules,
          lookbackMode,
          lookback,
          sector: sector ?? "",
          industry: args.industry ?? "",
          country: country ?? "",
          countries: countries ?? [],
          includeSecondary: args.includeSecondary ?? false,
        };

        const ranking = { limit: String(args.limit ?? 25), sortBy, order: args.order ?? "desc" };
        const themed = criteria && await runThemeScreen<ScreenerResult>(criteria, filter, ranking, SCREENER_TIMEOUT_MS);
        const screen: StockScreen<ScreenerResult> = themed
          ? { rows: themed.rows, matchCount: themed.matchCount, candidateCount: themed.coverage.scannedIssuers, candidateLimitReached: false, inUsd: themed.inUsd }
          : await runStockScreen<ScreenerResult>(filter, { includeInactive: String(args.includeInactive ?? false), ...ranking }, SCREENER_TIMEOUT_MS);

        const results: ProjectedRow[] = screen.rows.map((r) => ({
          ticker: r.ticker,
          company: r.company,
          exchange: r.exchange,
          sector: r.sector,
          industry: r.industry,
          country: r.country,
          marketCapUsd: r.marketCapUsd == null ? null : Math.round(r.marketCapUsd),
          marketCap: r.marketCap,
          quoteCurrency: r.currency ?? null,
          peRatio: tidy(r.peRatio, 5),
          dividendYield: tidy(r.dividendYield, 5),
          reportingCurrency: r.financialCurrency ?? null,
          reportingToUsd: tidy(r.filingUsdRate),
          latestRevenue: r.latestRevenue,
          revenueGrowthPct: pctGrowth(r.revenueSeries),
          latestNetIncome: r.latestNetIncome,
          netIncomeGrowthPct: pctGrowth(r.netIncomeSeries),
          latestGrossProfit: r.latestGrossProfit,
          grossProfitGrowthPct: pctGrowth(r.grossProfitSeries),
          latestOperatingIncome: r.latestOperatingIncome,
          operatingIncomeGrowthPct: pctGrowth(r.operatingIncomeSeries),
          latestEbitda: r.latestEbitda,
          ebitdaGrowthPct: pctGrowth(r.ebitdaSeries),
          latestFreeCashflow: r.latestFreeCashflow,
          freeCashflowGrowthPct: pctGrowth(r.freeCashflowSeries),
          latestDilutedEps: tidy(r.latestDilutedEps),
          epsGrowthPct: pctGrowth(r.dilutedEpsSeries),
          latestOperatingCashflow: r.latestOperatingCashflow,
          operatingCashflowGrowthPct: pctGrowth(r.operatingCashflowSeries),
          latestCash: r.latestCash,
          latestTotalAssets: r.latestTotalAssets,
          latestTotalDebt: r.latestTotalDebt,
          latestStockholdersEquity: r.latestStockholdersEquity,
          latestDividendsPerShare: tidy(r.latestDividendsPerShare),
          dividendGrowthPct: pctGrowth(r.dividendsPerShareSeries),
          ...metricsOf(screen.metrics?.[r.ticker]),
          ...(themed ? shownEvidence(themed.evidence.get(r.ticker) ?? []) : {}),
        }));

        const filteredCountries = countries ?? (country ? [country] : []);
        const warnings: string[] = [
          ...(screen.inUsd ? [] : ["This answer compared money amounts in each company's own currency, so amounts of companies from different countries are not comparable and the order mixes currencies."]),
          ...(screen.candidateLimitReached ? [`More companies passed the sector, industry and country filters than one screen evaluates. The rules ran on the ${screen.candidateCount} largest by market cap in US dollars, below your market cap limit if you set one; smaller companies were not checked. Add a country, sector, industry or a lower market cap limit to reach them.`] : []),
          ...(criteria && themed ? themeWarnings(criteria, themed.coverage, screen.matchCount ?? 0, [...themed.evidence.values()].flat()) : []),
          ...(results.length || themed && !rules.length ? [] : ["No company matched. A company with no stored value for a rule's metric cannot match that rule."]),
          ...(results.length ? [] : await unknownFilterWarnings({ sector, industry: args.industry, countries: filteredCountries })),
        ];

        const payload = {
          query: {
            sector: sector ?? null,
            industry: args.industry ?? null,
            country: country ?? null,
            countries: countries ?? null,
            ...(criteria ?? {}),
            lookbackMode,
            lookback,
            rules,
            minMarketCap: args.minMarketCap ?? null,
            sortBy: args.sortBy ?? "marketCap",
            order: args.order ?? "desc",
            limit: args.limit ?? 25,
          },
          totalMatches: screen.matchCount,
          returned: results.length,
          coverage: themed
            ? { companiesChecked: themed.coverage.scannedIssuers, checkedOn: themed.coverage.scannedOn, withoutSources: themed.coverage.withoutSources, completeAwardCoverage: themed.coverage.completeAwardCoverage }
            : { companiesEvaluated: screen.candidateCount, evaluationLimitReached: screen.candidateLimitReached },
          amounts: screen.inUsd
            ? "Rules and sorting use US dollars at the latest stored exchange rates. marketCap is in quoteCurrency (GBX is pence); latest* amounts are in reportingCurrency, and reportingToUsd converts them. A null marketCapUsd means Bullrun has no exchange rate for that currency."
            : "marketCap is in the listing's own currency and latest* amounts in the company's reporting currency.",
          results,
          warnings,
        };

        return { content: [{ type: "text", text: JSON.stringify(payload, null, 2) }] };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return { isError: true, content: [{ type: "text", text: `screen_stocks failed: ${msg}` }] };
      }
    },
  );
}
