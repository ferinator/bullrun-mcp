import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { bullrunGet } from "../bullrun.js";
import { requirePublicScope } from "../auth/scopes.js";
import { toolResult } from "./etfData.js";
import { errorText, identityPayload, resolveStockTicker, storedRead, tidy, TICKER_CONVENTION, tickerNotFoundText } from "./stockIdentity.js";

interface Dividends {
  currency: string | null;
  from: string;
  dividends: Array<{ exDate: string; amount: number }>;
  trailingPaid: number | null;
  trailingYieldPct: number | null;
}

interface PaidYear { year: number; paidPerShare: number; payments: number; changePct: number | null }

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
    description: "Every stored dividend of one stock or ETF by ex-dividend date, with yearly totals per share, growth, years without a cut and the trailing 12-month yield. Use for \"how has X's dividend grown\", \"has X ever cut its dividend\", \"how often does X pay\" or an income comparison. Covers about 19,000 listings worldwide, some back to the 1970s. Special dividends are included in the totals and not marked. For upcoming ex-dividend dates use get_corporate_calendar. Read-only.",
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
      const years = data ? paidByYear(payments, data.from, new Date().getUTCFullYear()) : [];
      const oldest = years.at(-1);
      const span = years.length - 1;
      const growth = oldest && span > 0 && oldest.paidPerShare > 0 && years[0].paidPerShare > 0
        ? Number(((Math.pow(years[0].paidPerShare / oldest.paidPerShare, 1 / span) - 1) * 100).toFixed(2)) : null;
      const currency = data?.currency ?? resolution.stock?.currency ?? null;
      // For about 760 listings the API's figure is the dividend declared in the last four filed quarters.
      const trailing = data?.trailingPaid ?? null;
      const paid = paidLastYear(payments, new Date());
      const filedBasis = trailing != null && Math.abs(paid - trailing) > trailing * 0.005;
      return toolResult({
        ticker: resolution.ticker,
        ...(resolution.note ? { tickerResolution: resolution.note } : {}),
        identity: identityPayload(resolution.stock),
        currency,
        trailing12Months: { dividendPerShare: tidy(trailing), yieldPct: tidy(data?.trailingYieldPct ?? null, 5) },
        summary: {
          completeYears: years.length,
          growthPerYearPct: growth,
          yearsInARowWithoutACut: streak(years, year => year.payments > 0 && (year.changePct == null || year.changePct >= 0)),
          yearsInARowOfIncreases: streak(years, year => year.changePct != null && year.changePct > 0),
          paymentsLastCompleteYear: years[0]?.payments ?? null,
        },
        years,
        ...(args.includePayments ? { payments: payments.slice(0, 60).map(p => ({ exDate: p.exDate, amountPerShare: tidy(p.amount) })) } : {}),
        warnings: [
          ...(payments.length ? [] : ["No dividend is stored for this listing in the window. It may pay none, or its history may not be covered; this is not proof that it never paid."]),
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
