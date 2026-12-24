/**
 * Short, readable addresses for screens on bull-run.org, e.g.
 * /screener?r=peRatio:lte:15&country=Switzerland&sortBy=marketCap
 *
 * A screen carried as JSON runs to 800-900 characters. Assistants leave addresses that long
 * out of their answers, so the reader never gets the link. The site reads this form in
 * gui/src/lib/screenerUrl.ts (stocks) and gui/src/lib/etfScreenHandoff.ts (ETFs), and
 * gui/scripts/test-mcp-screen-links.mjs checks that both ends agree.
 *
 * Every function returns null when the short form cannot carry the screen exactly. Callers
 * then fall back to JSON: a link must never open a wider screen than the assistant ran.
 */
type Values = Record<string, unknown>;

const OPERATOR_TOKEN: Record<string, string> = { ">=": "gte", "<=": "lte", ">": "gt", "<": "lt", "=": "eq", "..": "between" };
const UNITS = new Set(["K", "M", "B", "T"]);
/** Stock metrics the site scales by a money unit; it ignores a unit on any other metric. */
const MONEY_METRICS = new Set([
  "marketCap", "latestRevenue", "latestNetIncome", "latestGrossProfit", "latestOperatingIncome", "latestEbitda",
  "latestFreeCashflow", "latestOperatingCashflow", "latestCash", "latestTotalAssets", "latestTotalDebt", "latestStockholdersEquity",
  "netDebt", "enterpriseValue", "avgVolume90d", "avgTurnover90d",
]);

const plain = (value: unknown): string => value == null ? "" : String(value).trim();
const isNumber = (value: string): boolean => value !== "" && Number.isFinite(Number(value));

/** One rule as metric:operator:value[:unit], or null when it cannot be written exactly. */
function ruleToken(rule: Values, acceptsUnit: (metric: string) => boolean): string | null {
  const metric = plain(rule.metric);
  const operator = OPERATOR_TOKEN[plain(rule.operator) || ">="];
  const unit = plain(rule.unit);
  const min = plain(rule.value);
  const max = plain(rule.valueMax);
  if (!/^[A-Za-z0-9]+$/.test(metric) || !operator || (unit && (!UNITS.has(unit) || !acceptsUnit(metric)))) return null;
  const suffix = unit ? `:${unit}` : "";
  if (operator !== "between") return isNumber(min) ? `${metric}:${operator}:${min}${suffix}` : null;
  if ((min && !isNumber(min)) || (max && !isNumber(max)) || (!min && !max)) return null;
  return `${metric}:between:${min}:${max}${suffix}`;
}

/** Rules joined by AND. OR groups have no short form. */
function ruleTokens(rules: Values[], acceptsUnit: (metric: string) => boolean): string[] | null {
  if (new Set(rules.map(rule => rule.groupId ?? 1)).size > 1) return null;
  const tokens = rules.map(rule => ruleToken(rule, acceptsUnit));
  return tokens.every((token): token is string => token != null) ? tokens : null;
}

function setSort(params: URLSearchParams, sortBy: string, order: string): void {
  if (!sortBy) return;
  params.set("sortBy", sortBy);
  if (order === "asc") params.set("order", "asc"); // The site sorts descending unless told otherwise.
}

export interface StockScreen {
  rules: Values[];
  lookbackMode: string;
  lookback: number;
  sector: string;
  industry: string;
  countries: string[];
  includeSecondary: boolean;
  includeInactive: boolean;
  sortBy: string;
  order: string;
}

export function stockScreenParams(screen: StockScreen): URLSearchParams | null {
  const tokens = ruleTokens(screen.rules, metric => MONEY_METRICS.has(metric));
  if (!tokens || !Number.isInteger(screen.lookback) || screen.lookback < 1 || screen.lookback > 40) return null;
  // Countries travel as a comma-separated list, and the site reads two letters as a country code.
  if (screen.countries.some(name => name.includes(",") || name.trim().length < 3)) return null;
  const params = new URLSearchParams();
  for (const token of tokens) params.append("r", token);
  if (screen.sector) params.set("sector", screen.sector);
  if (screen.industry) params.set("industry", screen.industry);
  if (screen.countries.length) params.set("country", screen.countries.join(","));
  if (screen.lookbackMode === "quarterly") params.set("quarters", String(screen.lookback));
  else if (screen.lookback !== 3) params.set("years", String(screen.lookback));
  if (screen.includeSecondary) params.set("secondary", "1");
  if (screen.includeInactive) params.set("includeInactive", "true");
  setSort(params, screen.sortBy, screen.order);
  return params;
}

export interface EtfScreen {
  filters: Values;
  rules: Values[];
  sortBy: string;
  order: string;
}

export function etfScreenParams({ filters, rules, sortBy, order }: EtfScreen): URLSearchParams | null {
  const tokens = ruleTokens(rules, () => true);
  if (!tokens || tokens.length > 60) return null;
  const params = new URLSearchParams({ universe: "etfs" });
  for (const [key, value] of Object.entries(filters)) {
    if (key === "includeSecondary") { if (value === true) params.set(key, "true"); continue; }
    if (plain(value)) params.set(key, plain(value));
  }
  for (const token of tokens) params.append("r", token);
  setSort(params, sortBy, order);
  return params;
}
