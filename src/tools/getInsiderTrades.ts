import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { bullrunGet } from "../bullrun.js";
import { requirePublicScope } from "../auth/scopes.js";
import { toolResult } from "./etfData.js";
import { errorText, identityPayload, resolveStockTicker, storedRead, TICKER_CONVENTION, tickerNotFoundText } from "./stockIdentity.js";

interface Trade {
  tradeDate: string; filingDate: string; code: string; security: string | null;
  shares: number | null; price: number | null; sharesAfter: number | null; direct: boolean;
  insider: string | null; title: string | null; director: boolean; officer: boolean;
  tenPercentOwner: boolean; plan10b51: boolean | null; filingUrl: string | null;
}
interface InsiderTrades { filesWithSec: boolean; from: string; newestFilingRead: string | null; more: boolean; trades: Trade[] }

const round = (value: number, digits = 0) => Number(value.toFixed(digits));

/** One order is often filed as many lines at slightly different prices: one row per insider, day and direction. */
export function groupTrades(trades: Trade[]) {
  const groups = new Map<string, Trade[]>();
  for (const trade of trades) {
    const key = JSON.stringify([trade.insider, trade.tradeDate, trade.code, trade.direct, trade.plan10b51, trade.security]);
    groups.set(key, [...(groups.get(key) ?? []), trade]);
  }
  return [...groups.values()].map(lines => {
    const first = lines[0];
    const shares = lines.reduce((sum, line) => sum + (line.shares ?? 0), 0);
    const priced = lines.filter(line => line.price != null && line.price > 0 && line.shares != null);
    const value = priced.reduce((sum, line) => sum + line.price! * line.shares!, 0);
    const pricedShares = priced.reduce((sum, line) => sum + line.shares!, 0);
    return {
      tradeDate: first.tradeDate, filingDate: first.filingDate,
      action: first.code === "P" ? "buy" : "sell",
      insider: first.insider,
      role: first.title ?? (first.director ? "Director" : first.tenPercentOwner ? "Owner of 10% or more" : first.officer ? "Officer" : null),
      shares: round(shares), averagePriceUsd: pricedShares ? round(value / pricedShares, 2) : null,
      valueUsd: priced.length === lines.length ? round(value) : null,
      sharesHeldAfter: lines.reduce<number | null>((least, line) => line.sharesAfter == null ? least
        : least == null ? line.sharesAfter : first.code === "P" ? Math.max(least, line.sharesAfter) : Math.min(least, line.sharesAfter), null),
      heldDirectly: first.direct,
      prearrangedPlan: first.plan10b51,
      security: first.security, filingUrl: first.filingUrl,
    };
  });
}

export function registerGetInsiderTrades(server: McpServer): void {
  server.registerTool("get_insider_trades", {
    title: "Get insider trades",
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    description: "Open-market share purchases and sales by a company's own directors, officers and large owners, from SEC Form 4 filings, usually public within two business days of the trade. Returns who traded, when, how many shares, price, holding afterwards, whether it was a pre-arranged 10b5-1 plan, and a link to each filing, plus buy and sell totals. Use for \"are insiders buying X\" or \"did the CEO sell\". Covers companies that file Form 4 with the SEC, which is mostly US companies. Grants, option exercises and tax withholding are left out. They are not a proven predictor of returns: report them as facts, not as a signal. Read-only.",
    inputSchema: {
      ticker: z.string().trim().min(1).max(40).describe("Bullrun stock ticker, e.g. NVDA. " + TICKER_CONVENTION),
      days: z.number().int().min(7).max(1095).default(180).describe("Look-back window in days, by filing date."),
      action: z.enum(["all", "buy", "sell"]).default("all").describe("Keep only purchases or only sales in the list. Totals always cover both."),
      limit: z.number().int().min(1).max(100).default(30).describe("Maximum rows, newest filing first. One row is one insider's trades of one day."),
    },
  }, async args => {
    try {
      requirePublicScope("read:market");
      const resolution = await resolveStockTicker(args.ticker);
      if (!resolution.ticker) return { content: [{ type: "text" as const, text: tickerNotFoundText(args.ticker, resolution) }] };
      const data = await storedRead(bullrunGet<InsiderTrades>(
        `/api/stocks/${encodeURIComponent(resolution.ticker)}/insider-trades`, { days: args.days, limit: 500 }), "Insider trades");
      const groups = groupTrades(data?.trades ?? []);
      const side = (action: string) => {
        const rows = groups.filter(row => row.action === action);
        return {
          insiders: new Set(rows.map(row => row.insider)).size,
          shares: rows.reduce((sum, row) => sum + row.shares, 0),
          valueUsd: rows.reduce((sum, row) => sum + (row.valueUsd ?? 0), 0),
          prearrangedPlanSharesPct: rows.length && rows.every(row => row.prearrangedPlan != null)
            ? round(rows.reduce((sum, row) => sum + (row.prearrangedPlan ? row.shares : 0), 0)
              / Math.max(1, rows.reduce((sum, row) => sum + row.shares, 0)) * 100, 1) : null,
        };
      };
      const listed = groups.filter(row => args.action === "all" || row.action === args.action);
      return toolResult({
        ticker: resolution.ticker,
        ...(resolution.note ? { tickerResolution: resolution.note } : {}),
        identity: identityPayload(resolution.stock),
        status: data?.filesWithSec === false ? "not_covered" : groups.length ? "available" : "none_in_window",
        window: { days: args.days, from: data?.from ?? null, newestFilingRead: data?.newestFilingRead ?? null },
        totals: { bought: side("buy"), sold: side("sell") },
        returned: Math.min(listed.length, args.limit),
        trades: listed.slice(0, args.limit),
        source: "SEC EDGAR, Form 4",
        warnings: [
          ...(data?.filesWithSec === false ? [`Bullrun has no SEC registration for ${resolution.ticker}, so it has no insider filings for it. That says nothing about whether its insiders traded.`] : []),
          ...(data?.filesWithSec !== false && !groups.length ? [`No open-market purchase or sale was filed in the last ${args.days} days. Foreign companies listed in the US often do not have to file Form 4.`] : []),
          ...(data?.more ? ["The window holds more filings than one answer reads, so the totals are for the newest 500 lines. Use a shorter window for complete totals."] : []),
          ...(listed.length > args.limit ? [`${listed.length - args.limit} further rows match; raise limit to see them.`] : []),
          ...(groups.length ? ["Sales have many ordinary reasons (tax, diversification, pre-arranged plans). A joint filing can list the same shares under more than one owner."] : []),
        ],
      });
    } catch (err) {
      return { isError: true, content: [{ type: "text" as const, text: errorText(err, "Insider trades",
        "Insider trades could not be loaded. Retry later; this is not a sign that no insider traded.") }] };
    }
  });
}
