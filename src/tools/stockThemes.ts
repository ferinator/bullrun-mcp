import { z } from "zod";
import { bullrunPost } from "../bullrun.js";
import { storedCountry } from "./stockScreen.js";
import { clipText } from "./textClip.js";
// Generated from the definitions the worker runs, as are the API's and the website's copies.
import themes from "./segmentThemes.json" with { type: "json" };

/**
 * Company themes: who has military or nuclear business, whatever their industry label says. The
 * website's screener reads the same endpoint, so the same filters give the same companies.
 */
type Theme = keyof typeof themes;
const THEME_KEYS = Object.keys(themes) as [Theme, ...Theme[]];
const rolesOf = (theme: Theme) => Object.keys(themes[theme].roles);
const ROLE_KEYS = [...new Set(THEME_KEYS.flatMap(rolesOf))] as [string, ...string[]];
/** Facts shown per company; evidenceCount says how many there are. */
const EVIDENCE_SHOWN = 3;

const day = (what: string) => z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.").optional().describe(what);

export const themeInput = {
  theme: z.enum(THEME_KEYS).optional()
    .describe("Companies with evidence of this business, across all sectors and industries. Use defense for defense or military companies, contractors and suppliers; the industry \"Aerospace & Defense\" is only a label and misses most of them. Combines with every other filter; each result carries its evidence."),
  roles: z.array(z.enum(ROLE_KEYS)).optional()
    .describe(`Theme roles, any of them. ${THEME_KEYS.map(theme => `${theme}: ${rolesOf(theme).join(", ")}.`).join(" ")} Needs theme.`),
  verification: z.array(z.enum(["verified", "possible"])).optional()
    .describe("verified: an award, reviewed filing or supplier record names the company. possible: a lead such as a profile keyword, not confirmed. Omit for both. Needs theme."),
  buyerCountry: z.string().optional()
    .describe("defense only: country of the military customer, e.g. \"Japan\". The company's own country is country/countries; set both for foreign suppliers of one country's military."),
  evidenceFrom: day("Oldest evidence date, YYYY-MM-DD. Needs theme."),
  evidenceTo: day("Newest evidence date, YYYY-MM-DD. Needs theme."),
  includeHistorical: z.boolean().optional()
    .describe("Also evidence that has expired, such as completed contracts. Default false. Needs theme."),
};

type ThemeArgs = { [K in keyof typeof themeInput]?: z.infer<(typeof themeInput)[K]> };

interface Evidence {
  role: string; verification: string; sourceKind: string; sourceUrl: string | null; evidenceDate: string | null;
  historical: boolean; recipient: string | null; buyer: string | null; buyerCountry: string | null;
  reason: string; revenuePct: number | null;
}
interface ThemeScreen<Row> {
  theme: string;
  amounts?: string | null;
  coverage: { scannedOn: string | null; scannedIssuers: number; withoutSources: number; completeAwardCoverage: boolean };
  totalMatches: number;
  results: { stock: Row; evidence: Evidence[] | null }[];
}

export interface ThemeCriteria {
  theme: Theme; roles: string[]; verification: string[]; buyerCountry: string | null;
  evidenceFrom: string | null; evidenceTo: string | null; includeHistorical: boolean;
}

/** The theme part of a screen, or null for an ordinary one. A theme filter without a theme is refused, not dropped. */
export function themeCriteria(args: ThemeArgs & { includeSecondary?: boolean; includeInactive?: boolean }): ThemeCriteria | null {
  if (!args.theme) {
    const alone = (["roles", "verification", "buyerCountry", "evidenceFrom", "evidenceTo", "includeHistorical"] as const)
      .filter(name => args[name] !== undefined);
    if (alone.length) throw new Error(`${alone.join(", ")} only work with a theme. Add theme, e.g. "defense".`);
    return null;
  }
  const known = rolesOf(args.theme);
  const foreign = (args.roles ?? []).filter(role => !known.includes(role));
  if (foreign.length) throw new Error(`${foreign.join(", ")} is not a ${args.theme} role. Its roles are: ${known.join(", ")}.`);
  if (args.buyerCountry && !themes[args.theme].buyerCountry) {
    throw new Error(`buyerCountry is only recorded for ${THEME_KEYS.filter(theme => themes[theme].buyerCountry).join(", ")}.`);
  }
  if (args.evidenceFrom && args.evidenceTo && args.evidenceFrom > args.evidenceTo) throw new Error("evidenceFrom must be on or before evidenceTo.");
  if (args.includeSecondary || args.includeInactive) throw new Error("A theme screen covers primary active listings only.");
  return {
    theme: args.theme, roles: args.roles ?? [], verification: args.verification ?? [],
    buyerCountry: args.buyerCountry ? storedCountry(args.buyerCountry) : null,
    evidenceFrom: args.evidenceFrom ?? null, evidenceTo: args.evidenceTo ?? null,
    includeHistorical: args.includeHistorical ?? false,
  };
}

/** POST /api/screener/segments, with money compared in US dollars. */
export async function runThemeScreen<Row extends { ticker: string }>(criteria: ThemeCriteria, filter: unknown,
  params: Record<string, string>, timeoutMs: number) {
  const query = new URLSearchParams({ ...params, amounts: "usd" });
  const screen = await bullrunPost<ThemeScreen<Row>>(`/api/screener/segments?${query}`, { ...criteria, filter }, timeoutMs);
  if (!screen || !Array.isArray(screen.results) || !screen.coverage) throw new Error("Invalid theme screen response");
  return {
    rows: screen.results.map(match => match.stock),
    evidence: new Map(screen.results.map(match => [match.stock.ticker, match.evidence ?? []])),
    matchCount: screen.totalMatches,
    coverage: screen.coverage,
    inUsd: screen.amounts === "USD",
  };
}

export function shownEvidence(facts: Evidence[]) {
  return {
    evidenceCount: facts.length,
    evidence: facts.slice(0, EVIDENCE_SHOWN).map(fact => ({
      role: fact.role, status: fact.verification, reason: clipText(fact.reason, 240), date: fact.evidenceDate,
      ...(fact.historical ? { historical: true } : {}),
      contractor: fact.recipient, buyer: fact.buyer, buyerCountry: fact.buyerCountry,
      ...(fact.revenuePct == null ? {} : { revenuePct: fact.revenuePct }),
      sourceKind: fact.sourceKind, source: fact.sourceUrl,
    })),
  };
}

/** What a theme screen can and cannot say, so an empty answer is not read as "there are none". */
export function themeWarnings(criteria: ThemeCriteria, coverage: ThemeScreen<unknown>["coverage"], matches: number, facts: Evidence[]): string[] {
  const name = themes[criteria.theme].name.toLowerCase();
  if (!coverage.scannedOn || coverage.scannedIssuers === 0) {
    return [`Bullrun has not checked any company in this scope for ${name} business, so this answer says nothing about whether there are any.`];
  }
  return [
    ...(matches ? [] : [`${coverage.scannedIssuers} companies in this scope were checked and none has recorded evidence that fits every filter.`]),
    ...(facts.some(fact => fact.verification === "possible")
      ? ["Evidence with status possible is a lead, such as a word in a company profile. Do not present it as a confirmed contract or business."] : []),
    ...(coverage.completeAwardCoverage ? [] : ["Contract awards are collected from selected public sources, so a company missing here may still have such business."]),
  ];
}
