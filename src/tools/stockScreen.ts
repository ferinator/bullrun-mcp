import { bullrunGet, bullrunPost } from "../bullrun.js";
import { countryName, normalizeCountry, normalizeSector } from "./holdingIdentity.js";
import { classificationKey, sameText } from "./stockDiscoveryData.js";

/** POST /api/screener/filter?amounts=usd (ScreenSummary). */
export interface StockScreen<Row> {
  rows: Row[];
  /** Companies that passed every rule. Null from an API that does not count them. */
  matchCount: number | null;
  candidateCount: number | null;
  candidateLimitReached: boolean | null;
  /** Whether money rules, sorting and the size cut were in US dollars. */
  inUsd: boolean;
  /** By ticker, the compared value of every metric a rule or the sort used. */
  metrics?: Record<string, Record<string, number | null>>;
}

/**
 * Run a stock screen with its money rules, sorting and size cut in US dollars. An API from
 * before that mode ignores the parameter and answers with the bare rows, in their own
 * currencies; the two are deployed one after the other, so both shapes are read.
 */
export async function runStockScreen<Row>(filter: unknown, params: Record<string, string>, timeoutMs: number): Promise<StockScreen<Row>> {
  const query = new URLSearchParams({ ...params, amounts: "usd" });
  const answer = await bullrunPost<unknown>(`/api/screener/filter?${query}`, filter, timeoutMs);
  if (Array.isArray(answer)) {
    return { rows: answer as Row[], matchCount: null, candidateCount: null, candidateLimitReached: null, inUsd: false };
  }
  const summary = answer as { results?: unknown; matchCount?: unknown; candidateCount?: unknown; candidateLimitReached?: unknown; metrics?: unknown } | null;
  if (!summary || !Array.isArray(summary.results)) throw new Error("Invalid screener response");
  return {
    rows: summary.results as Row[],
    matchCount: typeof summary.matchCount === "number" ? summary.matchCount : null,
    candidateCount: typeof summary.candidateCount === "number" ? summary.candidateCount : null,
    candidateLimitReached: summary.candidateLimitReached === true,
    inUsd: true,
    ...(summary.metrics && typeof summary.metrics === "object" ? { metrics: summary.metrics as StockScreen<Row>["metrics"] } : {}),
  };
}

const COUNTRY_WORDS: Record<string, string> = {
  AMERICA: "United States", "U.S.": "United States", "U.S.A.": "United States", HOLLAND: "Netherlands",
  ENGLAND: "United Kingdom", "GREAT BRITAIN": "United Kingdom", BRITAIN: "United Kingdom", MYANMAR: "Myanmar",
};
const SECTOR_WORDS: Record<string, string> = {
  TECH: "Technology", IT: "Technology", HEALTH: "Healthcare", FINANCE: "Financial Services", FINANCIAL: "Financial Services",
  TELECOM: "Communication Services", TELECOMMUNICATIONS: "Communication Services", REALESTATE: "Real Estate",
};

/** The spelling Bullrun stores for a country: "USA", "us" and "United States" are one place. */
export function storedCountry(typed: string): string {
  const word = typed.trim();
  return COUNTRY_WORDS[word.toUpperCase()] ?? countryName(normalizeCountry(word)) ?? word;
}

/** The spelling Bullrun stores for a sector: "Tech", "Information Technology" and "technology". */
export function storedSector(typed: string): string {
  const word = typed.trim();
  return SECTOR_WORDS[word.toUpperCase().replace(/\s+/g, "")] ?? normalizeSector(word) ?? word;
}

/**
 * Why a screen came back empty, when a filter names something Bullrun does not store. Read only
 * after a screen found nothing; if the list cannot be read, the screen's own answer stands.
 */
export async function unknownFilterWarnings(filter: { sector?: string; industry?: string; countries: string[] }): Promise<string[]> {
  if (!filter.sector && !filter.industry && !filter.countries.length) return [];
  let meta: Record<string, unknown>;
  try { meta = await bullrunGet<Record<string, unknown>>("/api/stocks/meta"); }
  catch { return []; }
  const stored = (key: string): string[] => Array.isArray(meta?.[key])
    ? (meta[key] as unknown[]).filter((value): value is string => typeof value === "string" && value !== "") : [];
  const warnings: string[] = [];
  const sectors = stored("sectors");
  if (filter.sector && sectors.length && !sectors.some(name => sameText(name, filter.sector))) {
    warnings.push(`Bullrun has no sector called "${filter.sector}". Its sectors are: ${sectors.join(", ")}.`);
  }
  const industries = stored("industries");
  const wanted = classificationKey(filter.industry);
  if (filter.industry && industries.length && !industries.some(name => classificationKey(name) === wanted)) {
    const words = filter.industry.toLowerCase().match(/[a-z]{4,}/g) ?? [];
    const near = industries.filter(name => words.some(word => name.toLowerCase().includes(word))).slice(0, 8);
    warnings.push(`Bullrun has no industry called "${filter.industry}".${near.length ? ` Close ones: ${near.join(", ")}.` : ""}${/defen[cs]e|militar|weapon/i.test(filter.industry) ? ' Companies with military business in any industry: theme "defense".' : ""}`);
  }
  const countries = stored("countries");
  for (const country of filter.countries) {
    if (countries.length && !countries.some(name => sameText(name, country))) {
      warnings.push(`Bullrun has no companies stored under the country "${country}".`);
    }
  }
  return warnings;
}
