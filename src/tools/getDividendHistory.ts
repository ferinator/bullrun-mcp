import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { bullrunGet } from "../bullrun.js";
import { requirePublicScope } from "../auth/scopes.js";
import { compareText } from "../compareText.js";
import { toolResult } from "./etfData.js";
import { errorText, identityPayload, resolveStockTicker, storedRead, tidy, TICKER_CONVENTION, tickerNotFoundText } from "./stockIdentity.js";

interface Dividends {
  currency: string | null;
  from: string;
  dividends: Array<{ exDate: string; amount: number }>;
  trailingPaid: number | null;
  trailingYieldPct: number | null;
}

interface PaidYear { year: number; paidPerShare: number; payments: number; changePct: number | null; mayBeIncomplete?: true }

/** How many payments a full year usually has: the most frequent count, the larger one on a tie. */
function usualPayments(counts: number[]): number {
  const seen = new Map<number, number>();
  for (const count of counts) if (count > 0) seen.set(count, (seen.get(count) ?? 0) + 1);
  return [...seen].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]?.[0] ?? 0;
}

/** Amounts of the payments nearest a year, the middle one: what one payment was worth around it. */
function middle(amounts: number[]): number | null {
  const sorted = [...amounts].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : null;
}

/**
 * Years whose payments look unfinished in the stored history rather than cut: fewer than usual, though
 * the company went on paying afterwards and each payment is worth about what those next to it are. A move
 * from four payments to two doubles them, so it stays out. A dividend suspended for part of a year looks
 * the same, which is why such a year is only marked and its change left open.
 */
export function unfinishedYears(dividends: Dividends["dividends"], years: PaidYear[], thisYear: number): Set<number> {
  const usual = usualPayments(years.map(year => year.payments));
  const yearOf = (exDate: string) => Number(exDate.slice(0, 4));
  const unfinished = new Set<number>();
  if (usual < 2) return unfinished;
  const stored = new Map(years.map(({ year, payments }) => [year, payments]));
  // Of twelve or fifty-two ex-dates, one or three easily fall into the next calendar year.
  const enough = usual - (usual >= 10 ? Math.ceil(usual / 20) : 0);
  for (const { year, payments } of years) {
    if (payments >= enough) continue;
    // Three payments beside a year with five: one ex-date moved across New Year.
    if (Math.max(stored.get(year - 1) ?? 0, stored.get(year + 1) ?? 0) > usual) continue;
    const later = dividends.filter(({ exDate }) => yearOf(exDate) > year && yearOf(exDate) <= Math.max(year + 2, thisYear));
    if (!later.length) continue;
    const own = middle(dividends.filter(({ exDate }) => yearOf(exDate) === year).map(d => d.amount));
    const beside = middle(dividends.filter(({ exDate }) => Math.abs(yearOf(exDate) - year) === 1).map(d => d.amount));
    if (own != null && beside != null && (own > beside * 1.6 || own < beside * 0.6)) continue;
    unfinished.add(year);
  }
  return unfinished;
}

/** Payments of the last 365 days against the 365 before: how many fewer, when the last one is overdue. */
export function overduePayments(dividends: Dividends["dividends"], today: Date): { stored: number; before: number; last: string } | null {
  const day = (ago: number) => new Date(today.getTime() - ago * 86_400_000).toISOString().slice(0, 10);
  const between = (from: string, to: string) => dividends.filter(({ exDate }) => exDate > from && exDate <= to);
  const stored = between(day(365), day(0)).length;
  const before = between(day(730), day(365)).length;
  const last = dividends.map(d => d.exDate).filter(exDate => exDate <= day(0)).sort(compareText).at(-1);
  if (!last || before < 2 || stored >= before || stored === 0) return null;
  // Three weeks of grace: the date moves a little from year to year, and a payment is stored a few days late.
  return last < day(Math.round(365 / before) + 21) ? { stored, before, last } : null;
}

/** Calendar years by ex-date, newest first. The running year is left out: it is not over. */
export function paidByYear(dividends: Dividends["dividends"], from: string, thisYear: number): PaidYear[] {
  const years = new Map<number, { paid: number; payments: number }>();
  for (let year = Number(from.slice(0, 4)); year < thisYear; year++) years.set(year, { paid: 0, payments: 0 });
  for (const { exDate, amount } of dividends) {
    const entry = years.get(Number(exDate.slice(0, 4)));
    if (entry) { entry.paid += amount; entry.payments++; }
  }
  const paying = [...years].sort((a, b) => a[0] - b[0]);
  // Years before the first payment are not cuts to zero: the history or the dividend starts there.
  const first = paying.findIndex(([, entry]) => entry.payments > 0);
  return (first < 0 ? [] : paying.slice(first)).map(([year, entry], index, all) => {
    const before = index > 0 ? all[index - 1][1].paid : 0;
    return { year, paidPerShare: tidy(entry.paid)!, payments: entry.payments,
      changePct: index > 0 && before > 0 ? Number(((entry.paid - before) / before * 100).toFixed(2)) : null };
  }).reverse();
}

/** What went ex-dividend in the last 365 days, the window the API's own sum uses. */
export function paidLastYear(dividends: Dividends["dividends"], today: Date): number {
  const day = (date: Date) => date.toISOString().slice(0, 10);
  const after = day(new Date(today.getTime() - 365 * 86_400_000));
  return dividends.filter(({ exDate }) => exDate > after && exDate <= day(today)).reduce((sum, { amount }) => sum + amount, 0);
}

/** Complete years in a row, up to the latest, in which the yearly total met the test. */
function streak(years: PaidYear[], test: (year: PaidYear) => boolean): number {
  const end = years.findIndex(year => !test(year));
  return end < 0 ? years.length : end;
}

export function registerGetDividendHistory(server: McpServer): void {
  server.registerTool("get_dividend_history", {
    title: "Get dividend history",
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    description: "Every stored dividend of one stock or ETF by ex-dividend date, with yearly totals per share, growth, years without a cut and the trailing 12-month yield. Years that seem to lack payments are marked and never counted as cuts. Use for \"how has X's dividend grown\", \"has X ever cut its dividend\", \"how often does X pay\" or an income comparison. Covers about 19,000 listings worldwide, some back to the 1970s. Special dividends are included in the totals and not marked. For upcoming ex-dividend dates use get_corporate_calendar. Read-only.",
    inputSchema: {
      ticker: z.string().trim().min(1).max(40).describe("Bullrun stock or ETF ticker, e.g. KO, NESN, VWRL.AS. " + TICKER_CONVENTION),
      years: z.number().int().min(1).max(40).default(10).describe("Complete calendar years to look back, besides the running year."),
      includePayments: z.boolean().default(true).describe("Also list the single payments, newest first (at most 60). False returns yearly totals only."),
    },
  }, async args => {
    try {
      requirePublicScope("read:market");
      const resolution = await resolveStockTicker(args.ticker);
      if (!resolution.ticker) return { content: [{ type: "text" as const, text: tickerNotFoundText(args.ticker, resolution) }] };
      const data = await storedRead(bullrunGet<Dividends>(
        `/api/stocks/${encodeURIComponent(resolution.ticker)}/dividends`, { years: args.years }), "The dividend history");
      const payments = data?.dividends ?? [];
      const today = new Date();
      const thisYear = today.getUTCFullYear();
      const totals = data ? paidByYear(payments, data.from, thisYear) : [];
      const unfinished = unfinishedYears(payments, totals, thisYear);
      // A total that may lack payments says nothing about its own change, nor about the next year's.
      const years = totals.map(year => ({ ...year,
        ...(unfinished.has(year.year) || unfinished.has(year.year - 1) ? { changePct: null } : {}),
        ...(unfinished.has(year.year) ? { mayBeIncomplete: true as const } : {}) }));
      const whole = years.filter(year => !year.mayBeIncomplete);
      const newest = whole[0];
      const oldest = whole.at(-1);
      const span = newest && oldest ? newest.year - oldest.year : 0;
      const growth = oldest && span > 0 && oldest.paidPerShare > 0 && newest.paidPerShare > 0
        ? Number(((Math.pow(newest.paidPerShare / oldest.paidPerShare, 1 / span) - 1) * 100).toFixed(2)) : null;
      const known = (test: (year: PaidYear) => boolean) => years[0]?.mayBeIncomplete ? null
        : streak(years, year => !year.mayBeIncomplete && test(year));
      // The first year of a dividend is short because it starts there, which needs no warning.
      const doubtful = [...unfinished].filter(year => year !== totals.at(-1)?.year).sort((a, b) => a - b);
      const overdue = overduePayments(payments, today);
      const currency = data?.currency ?? resolution.stock?.currency ?? null;
      // For about 760 listings the API's figure is the dividend declared in the last four filed quarters.
      const trailing = data?.trailingPaid ?? null;
      const paid = paidLastYear(payments, today);
      const filedBasis = trailing != null && Math.abs(paid - trailing) > trailing * 0.005;
      return toolResult({
        ticker: resolution.ticker,
        ...(resolution.note ? { tickerResolution: resolution.note } : {}),
        identity: identityPayload(resolution.stock),
        currency,
        trailing12Months: { dividendPerShare: tidy(trailing), yieldPct: tidy(data?.trailingYieldPct ?? null, 5) },
        summary: {
          completeYears: whole.length,
          growthPerYearPct: growth,
          growthYears: growth == null ? null : `${oldest!.year}-${newest.year}`,
          yearsInARowWithoutACut: known(year => year.payments > 0 && (year.changePct == null || year.changePct >= 0)),
          yearsInARowOfIncreases: known(year => year.changePct != null && year.changePct > 0),
          paymentsLastCompleteYear: years[0]?.payments ?? null,
        },
        years,
        ...(args.includePayments ? { payments: payments.slice(0, 60).map(p => ({ exDate: p.exDate, amountPerShare: tidy(p.amount) })) } : {}),
        warnings: [
          ...(payments.length ? [] : ["No dividend is stored for this listing in the window. It may pay none, or its history may not be covered; this is not proof that it never paid."]),
          ...(doubtful.length ? [`${doubtful.join(", ")}: fewer payments are stored than ${resolution.ticker} usually makes in a year, although it went on paying. Payments may be missing from the stored history, or the dividend was paused. Do not report a cut or a growth rate from these years without checking the company's own reports.`] : []),
          ...(overdue && !filedBasis ? [`${overdue.stored} payments are stored for the last 12 months, ${overdue.before} for the 12 before; the last one is from ${overdue.last}. One may not be stored yet, so the trailing dividend and yield can be too low.`] : []),
          ...(filedBasis ? [`trailing12Months uses the dividend in the company's own latest reports, as bull-run.org does. The payments with an ex-date in the last 12 months add up to ${tidy(paid)} per share.`] : []),
          ...(currency === "GBX" ? ["Amounts are in pence (GBX), as the shares are quoted."] : []),
          ...(payments.length ? ["Years are calendar years of the ex-dividend date. A payment moved across New Year, or a special dividend, changes a yearly total without being a cut or a raise."] : []),
          ...(resolution.stock?.primaryTicker ? [`${resolution.ticker} is a further listing of ${resolution.stock.primaryTicker}, whose history may be longer.`] : []),
        ],
      });
    } catch (err) {
      return { isError: true, content: [{ type: "text" as const, text: errorText(err, "The dividend history",
        "The dividend history could not be loaded. Retry later; this is not a sign that the company pays no dividend.") }] };
    }
  });
}
