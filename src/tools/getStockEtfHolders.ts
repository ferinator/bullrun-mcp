import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { bullrunGet } from "../bullrun.js";
import { requirePublicScope } from "../auth/scopes.js";
import { fractionToPct, toolResult } from "./etfData.js";
import { roundMetric } from "./etfAnalytics.js";
import { errorText, identityPayload, resolveStockTicker, storedRead, TICKER_CONVENTION, tickerNotFoundText } from "./stockIdentity.js";

interface Holders {
  fundCount: number;
  funds: Array<{ isin: string; name: string; weightPct: number; expenseRatio: number | null; indexKey: string | null }>;
  indexes: Array<{ indexKey: string; label: string; fundCount: number }>;
  usFundCount?: number;
  usFunds?: Array<{ ticker: string; name: string; weightPct: number; expenseRatio: number | null; asOf: string | null }>;
}

export function registerGetStockEtfHolders(server: McpServer): void {
  server.registerTool("get_stock_etf_holders", {
    title: "Find ETFs holding a stock",
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    description: "The ETFs that hold one company among their ten largest positions, with its weight and each fund's fee: European (UCITS) funds and US funds separately, how many there are, and the index families they track. Use for \"which ETFs hold NVIDIA\" or \"how do I own X through a fund\". For funds holding it at any weight, or with your own filters, use screen_etfs with holdingSearch. Read-only.",
    inputSchema: {
      ticker: z.string().trim().min(1).max(40).describe("Bullrun stock ticker, e.g. NVDA, ASML.AS, NESN. " + TICKER_CONVENTION),
    },
  }, async args => {
    try {
      requirePublicScope("read:market");
      const resolution = await resolveStockTicker(args.ticker);
      if (!resolution.ticker) return { content: [{ type: "text" as const, text: tickerNotFoundText(args.ticker, resolution) }] };
      // The list is kept for a company's primary listing only.
      const page = resolution.stock?.primaryTicker ?? resolution.ticker;
      const data = await storedRead(bullrunGet<Holders>(`/api/stocks/${encodeURIComponent(page)}/etf-holders`), "The list of funds");
      const european = data?.funds ?? [];
      const us = data?.usFunds ?? [];
      return toolResult({
        ticker: page,
        ...(resolution.note ? { tickerResolution: resolution.note } : {}),
        identity: identityPayload(resolution.stock),
        ucitsFunds: {
          total: data?.fundCount ?? 0, returned: european.length,
          funds: european.map(fund => ({ fundIsin: fund.isin, name: fund.name, weightPct: roundMetric(fund.weightPct, 3),
            expenseRatioPct: fractionToPct(fund.expenseRatio), indexKey: fund.indexKey })),
        },
        usFunds: {
          total: data?.usFundCount ?? us.length, returned: us.length,
          funds: us.map(fund => ({ ticker: fund.ticker, name: fund.name, weightPct: roundMetric(fund.weightPct, 3),
            expenseRatioPct: fractionToPct(fund.expenseRatio), holdingsAsOf: fund.asOf })),
        },
        indexes: data?.indexes ?? [],
        warnings: [
          ...(page !== resolution.ticker ? [`Shown for ${page}, the company's primary listing.`] : []),
          ...(european.length || us.length ? ["Counts cover funds with the company in their ten largest positions; smaller holdings are not counted. The listed funds are a selection of the largest, not a ranking by weight."]
            : ["No stored fund has this company among its ten largest positions. Funds may still hold it with a smaller weight: try screen_etfs with holdingSearch."]),
        ],
      });
    } catch (err) {
      return { isError: true, content: [{ type: "text" as const, text: errorText(err, "The list of funds",
        "The funds holding this stock could not be loaded. Retry later.") }] };
    }
  });
}
