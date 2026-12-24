import { bullrunGet } from "../bullrun.js";
import { sameText, suffixAlternative } from "./stockDiscoveryData.js";

export interface Stock {
  ticker: string;
  company: string | null;
  exchange: string | null;
  currency: string | null;
  sector: string | null;
  industry: string | null;
  country: string | null;
  isin: string | null;
  lei?: string | null;
  cik?: string | null;
  primaryTicker: string | null;
  quoteType: string | null;
}

/**
 * Null on ANY error. Only for optional extras a tool can do without (a freshness
 * stamp, a live quote over a daily close). A read whose emptiness the tool reports
 * ("no risk factors are stored") must use {@link settle}: a 429 is not "nothing stored".
 */
export async function safe<T>(p: Promise<T>): Promise<T | null> {
  try {
    return await p;
  } catch {
    return null;
  }
}

/**
 * Why a bullrun-api read failed, when the answer was not simply "nothing stored":
 * the connection's request quota or per-minute rate limit (429), or an API that
 * did not answer (5xx, timeout, unreachable), or prices whose source wants its terms accepted
 * first (403 terms_required). None of them says anything about coverage.
 */
export type ReadFailure = "quota" | "unavailable" | "terms";

/** What to tell the user about a failed read, without upstream bodies or internal addresses. */
export function failureText(what: string, failure: ReadFailure): string {
  // The notice bullrun-api sends with this refusal is added to the answer in usage/invocations.ts.
  if (failure === "terms") return `${what} could not be loaded: the terms of the price source have to be accepted first. This is not a coverage answer.`;
  return failure === "quota"
    ? `${what} could not be loaded: Bullrun's request quota or rate limit for this connection was reached (HTTP 429). This is not a coverage answer; retry later.`
    : `${what} could not be loaded: Bullrun's data API is not reachable right now. This is not a coverage answer; retry shortly.`;
}

/** A quota or outage error, thrown so the tool reports it rather than "not found". */
export class UpstreamReadError extends Error {
  constructor(readonly failure: ReadFailure, what: string) {
    super(failureText(what, failure));
    this.name = "UpstreamReadError";
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isNotFound(err: unknown): boolean {
  return /bullrun-api 404 /.test(errorMessage(err));
}

/** The quota, outage or unaccepted terms behind an error from a bullrun-api read, or null for any other. */
export function readFailure(err: unknown): ReadFailure | null {
  if (err instanceof UpstreamReadError) return err.failure;
  const message = errorMessage(err);
  if (/bullrun-api 429 /.test(message)) return "quota";
  if (/bullrun-api 403 .*terms_required/.test(message)) return "terms";
  return /bullrun-api 5\d\d |Failed to reach bullrun-api /.test(message) ? "unavailable" : null;
}

/** A read's data (null when nothing is stored), or why it could not be loaded. */
export interface Settled<T> {
  data: T | null;
  failure: ReadFailure | null;
}

/** The {@link Settled} value of a read that was not requested. */
export const NOT_REQUESTED: Settled<never> = { data: null, failure: null };

/**
 * Like {@link safe}, but keeps a failed read apart from an empty one: a 404 is
 * "nothing stored", every other error is a failure the tool must report as such.
 */
export async function settle<T>(p: Promise<T>): Promise<Settled<T>> {
  try {
    return { data: await p, failure: null };
  } catch (err) {
    return { data: null, failure: isNotFound(err) ? null : readFailure(err) ?? "unavailable" };
  }
}

/** The data, or null when nothing is stored (404); a quota or outage error is thrown. */
export async function storedRead<T>(p: Promise<T>, what: string): Promise<T | null> {
  const result = await settle(p);
  if (result.failure) throw new UpstreamReadError(result.failure, what);
  return result.data;
}

/** A tool's error text: the quota or outage wording when that is what failed, else the fallback. */
export function errorText(err: unknown, what: string, fallback: string): string {
  const failure = readFailure(err);
  return failure ? failureText(what, failure) : fallback;
}

function sameTicker(stock: Stock | null | undefined, ticker: string): boolean {
  return stock?.ticker?.toUpperCase() === ticker;
}

/**
 * Resolve a stock by exact ticker. The direct endpoint avoids fuzzy search
 * failures for terse symbols such as V, MA, and LIN. The search fallback keeps
 * the MCP tool compatible during rolling deploys where bullrun-api may not yet
 * expose /api/stocks/{ticker}.
 */
export async function findExactStock(ticker: string): Promise<Stock | null> {
  return (await readExactStock(ticker)).data;
}

/**
 * {@link findExactStock}, keeping a failed lookup (quota, outage) apart from "no such
 * listing": when neither read finds the ticker and either one failed, the failure is kept.
 */
export async function readExactStock(ticker: string): Promise<Settled<Stock>> {
  const normalized = ticker.trim().toUpperCase();
  if (!normalized) return { data: null, failure: null };

  const enc = encodeURIComponent(normalized);
  const direct = await settle(bullrunGet<Stock>(`/api/stocks/${enc}`));
  if (sameTicker(direct.data, normalized)) return direct;

  const matches = await settle(
    bullrunGet<Stock[]>("/api/stocks", {
      search: normalized,
      quoteType: "ALL",
      includeSecondary: true,
      includeInactive: true,
      limit: 500,
    }),
  );

  const found = matches.data?.find((s) => sameTicker(s, normalized)) ?? null;
  return { data: found, failure: found ? null : direct.failure ?? matches.failure };
}

/**
 * How Bullrun stores tickers, for tool descriptions and not-found messages. The
 * convention is NOT uniform: US and most European listings are the plain local
 * symbol, while Asian listings keep their exchange suffix.
 */
export const TICKER_CONVENTION =
  "Use the listing ticker returned by search_stocks. US/European examples: AAPL, BMW, NESN. Most Asian listings keep their exchange suffix (6324.T, 0700.HK); some use bare codes (005930). Native or suffixed forms resolve only when one listing matches; search by company name or ISIN if unsure.";

export interface TickerResolution {
  /** The Bullrun ticker to use, or null when none or several listings match. */
  ticker: string | null;
  stock: Stock | null;
  /** Set when the input was not itself a stored ticker, e.g. "6324 resolved to 6324.T". */
  note: string | null;
  /** Listings the input could mean, when it is ambiguous. */
  candidates: Stock[];
}

/**
 * Suffixes a bare numeric code may be stored under: Japanese and Hong Kong/Taiwan
 * codes are four digits, Korean and mainland Chinese six; Hong Kong also writes
 * short codes unpadded (700 = 0700.HK).
 */
function numericVariants(code: string): string[] {
  if (/^\d{6}$/.test(code)) return [`${code}.KS`, `${code}.KQ`, `${code}.SS`, `${code}.SZ`];
  if (/^\d{4}$/.test(code)) return [`${code}.T`, `${code}.HK`, `${code}.TW`, `${code}.TWO`];
  if (/^\d{1,3}$/.test(code)) return [`${code.padStart(4, "0")}.HK`];
  const hk = /^(\d{1,3})\.HK$/.exec(code);
  return hk ? [`${hk[1].padStart(4, "0")}.HK`] : [];
}

/**
 * GET /api/stocks/{ticker}: the listing, a retired ticker's survivor, or null when
 * there is none. Anything else -- unreachable API, quota, 5xx -- is thrown, so a
 * tool reports an outage instead of telling the user the company is not covered.
 */
async function storedListing(ticker: string): Promise<Stock | null> {
  const row = await storedRead(bullrunGet<Stock>(`/api/stocks/${encodeURIComponent(ticker)}`), "The ticker lookup");
  if (row && typeof row.ticker !== "string") throw new UpstreamReadError("unavailable", "The ticker lookup");
  return row;
}

/**
 * Resolve what a user or agent typed to the stored Bullrun ticker: the ticker
 * itself, a retired ticker's successor, a bare numeric code whose exchange suffix
 * was left off (6324 -> 6324.T) when exactly one listing matches, or a market
 * suffix on a symbol stored bare (BMW.DE -> BMW) when the venue agrees. Several
 * matches are returned as candidates, never guessed between.
 */
export async function resolveStockTicker(input: string): Promise<TickerResolution> {
  const normalized = input.trim().toUpperCase();
  if (!normalized) return { ticker: null, stock: null, note: null, candidates: [] };
  const direct = await storedListing(normalized);
  if (direct) {
    const renamed = direct.ticker.toUpperCase() !== normalized;
    return {
      ticker: direct.ticker,
      stock: direct,
      note: renamed ? `${normalized} is a retired ticker; its listing is now ${direct.ticker}.` : null,
      candidates: [],
    };
  }

  // US share classes are typed with a dot and stored with a dash.
  const shareClass = /^([A-Z]{1,5})\.([A-Z])$/.exec(normalized);
  if (shareClass) {
    const stock = await storedListing(`${shareClass[1]}-${shareClass[2]}`);
    if (stock) return { ticker: stock.ticker, stock, note: `${normalized} is stored as ${stock.ticker}.`, candidates: [] };
  }

  const variants = numericVariants(normalized);
  if (variants.length) {
    const found = (await Promise.all(variants.map(storedListing)))
      .filter((stock): stock is Stock => stock != null);
    const unique = [...new Map(found.map((stock) => [stock.ticker.toUpperCase(), stock])).values()];
    if (unique.length === 1) {
      const stock = unique[0];
      return {
        ticker: stock.ticker,
        stock,
        note: `${normalized} resolved to ${stock.ticker} (${[stock.company, stock.exchange].filter(Boolean).join(", ")}): Bullrun keeps the exchange suffix on this market.`,
        candidates: [],
      };
    }
    if (unique.length > 1) return { ticker: null, stock: null, note: null, candidates: unique };
  }

  const alternative = suffixAlternative(normalized);
  if (alternative) {
    for (const root of alternative.searches) {
      const stock = await storedListing(root);
      if (stock && alternative.venues.some((venue) => sameText(stock.exchange, venue))) {
        return {
          ticker: stock.ticker,
          stock,
          note: `${normalized} resolved to ${stock.ticker} (${stock.exchange}): Bullrun stores this listing without the exchange suffix.`,
          candidates: [],
        };
      }
    }
  }
  return { ticker: null, stock: null, note: null, candidates: [] };
}

/** The not-found text for a stock tool: candidates when ambiguous, else the convention. */
export function tickerNotFoundText(input: string, resolution: TickerResolution): string {
  const typed = input.trim().toUpperCase();
  if (resolution.candidates.length) {
    const list = resolution.candidates
      .map((stock) => `${stock.ticker} (${[stock.company, stock.exchange, stock.country].filter(Boolean).join(", ")})`)
      .join("; ");
    return `"${typed}" matches more than one Bullrun listing: ${list}. Call again with the exact ticker of the one you mean.`;
  }
  return `No Bullrun listing for "${typed}". ${TICKER_CONVENTION} A missing listing here is not proof the company does not exist.`;
}

/** Says so when a dividend per share stands beside statements in another unit, e.g. pence beside dollars. */
export function dividendCurrencyWarnings(quoteCurrency: string | null | undefined, reportingCurrencies: Array<string | null | undefined>): string[] {
  const quote = quoteCurrency?.trim().toUpperCase();
  const others = [...new Set(reportingCurrencies.map(currency => currency?.trim().toUpperCase()).filter(currency => currency && currency !== quote))];
  return quote && others.length
    ? [`Dividends per share are in ${quote}${quote === "GBX" ? " (pence)" : ""}, as the shares are quoted; earnings per share and the statements are in ${others.join(", ")}.`] : [];
}

const MAJOR_CURRENCY: Record<string, string> = { GBX: "GBP", USX: "USD", ZAC: "ZAR", ILA: "ILS" };

/**
 * A dividend per share in the currency of the statements, to set it against earnings per share.
 * Dividends are stored as the shares are quoted, so in pence for London. Null when the company
 * reports in another currency than its shares trade in: no exchange rate is applied here.
 */
export function dividendInReportingCurrency(dividend: number | null, quoteCurrency: string | null | undefined,
  reportingCurrency: string | null | undefined): number | null {
  if (dividend == null || !quoteCurrency) return null;
  const quote = quoteCurrency.trim().toUpperCase();
  const major = MAJOR_CURRENCY[quote] ?? quote;
  const reporting = reportingCurrency?.trim().toUpperCase() || major;
  if ((MAJOR_CURRENCY[reporting] ?? reporting) !== major) return null;
  return major === quote ? dividend : dividend / 100;
}

/**
 * A price or ratio without storage noise: stored float32 closes come back as
 * 758.5999755859375. Seven significant digits keep every real price intact.
 */
export function tidy(value: number | null | undefined, significant = 7): number | null {
  if (value == null || !Number.isFinite(value)) return null;
  return Number(value.toPrecision(significant));
}

export function identityPayload(stock: Stock | null): Record<string, unknown> | null {
  if (!stock) return null;
  return {
    ticker: stock.ticker,
    company: stock.company,
    exchange: stock.exchange,
    currency: stock.currency,
    sector: stock.sector,
    industry: stock.industry,
    country: stock.country,
    isin: stock.isin,
    lei: stock.lei ?? null,
    cik: stock.cik ?? null,
    identifiers: {
      isin: stock.isin,
      lei: stock.lei ?? null,
      cik: stock.cik ?? null,
    },
    quoteType: stock.quoteType,
    primaryTicker: stock.primaryTicker,
    isPrimaryListing: stock.primaryTicker == null,
  };
}
