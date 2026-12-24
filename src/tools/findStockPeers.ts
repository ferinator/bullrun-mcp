import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { bullrunGet } from "../bullrun.js";
import { requirePublicScope } from "../auth/scopes.js";
import { toolResult } from "./etfData.js";
import { cleanText, discoveryIdentity, discoveryRows, finiteNumber, sameClassification, sameIssuer, sameText, type DiscoveryStock } from "./stockDiscoveryData.js";
import { errorText, resolveStockTicker, TICKER_CONVENTION, tickerNotFoundText } from "./stockIdentity.js";

const CANDIDATE_CAP = 500;

// GET /api/stocks?closestTo= ranks the whole classification before its cap (StockPeerRanking
// in the API). It replaced a name order that gave SAP a $1.8 million company as its closest peer.
const ORDER = "Closest first, over the whole classification: on a sector match the subject's own industry leads; "
  + "then the nearest market cap in US dollars (newest stored exchange rate), measured as a size ratio, "
  + "a company outside the subject's country needing to be twice as close in size to rank ahead of a same-country one; "
  + "companies whose size cannot be compared (no stored cap or no dollar rate) follow, the subject's country and the largest first; "
  + "ticker breaks ties. Not ranked by business similarity or investment merit.";

export function registerFindStockPeers(server: McpServer): void {
  server.registerTool("find_stock_peers", {
    title: "Discover comparable stock candidates",
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    description: "Discover stock comparison candidates for one exact Bullrun ticker using stored industry or sector classification, closest first: nearest market cap in US dollars, a company from the subject's country counting as twice as close in size. Discloses the chosen classification, country preference, selection order, scan cap and issuer/listing exclusions. Excludes the subject, secondary listings and identifiable duplicate issuers/share classes. Returns compact stored multiples/growth plus ready-to-use compare_stocks arguments. Classification peers ranked by size are not verified competitors or a business-similarity ranking; no generated peers or paid graph discovery. Read-only.",
    inputSchema: {
      ticker: z.string().trim().min(1).max(80).describe("Bullrun equity ticker, e.g. AAPL, BMW or 6324.T. " + TICKER_CONVENTION),
      matchBy: z.enum(["auto", "industry", "sector"]).default("auto").describe("auto uses the stored industry when present, otherwise sector. Labels match without case, spaces or punctuation (\"Software - Application\" is \"Software-Application\"). It does not silently widen an empty industry result to the entire sector."),
      sameCountryOnly: z.boolean().default(false).describe("Restrict to the subject's exact stored country. Otherwise every country is ranked together, a company from the subject's country counting as twice as close in size."),
      limit: z.number().int().min(1).max(10).default(4).describe("Maximum peers. compare_stocks supports the subject plus at most four selected peers."),
    },
  }, async args => {
    try { requirePublicScope("read:market"); }
    catch { return { isError: true, content: [{ type: "text" as const, text: 'find_stock_peers requires the "read:market" scope.' }] }; }
    try {
      const resolution = await resolveStockTicker(args.ticker);
      if (!resolution.ticker || !resolution.stock) {
        return { isError: true, content: [{ type: "text" as const, text: tickerNotFoundText(args.ticker, resolution) }] };
      }
      const ticker = resolution.ticker.toUpperCase();
      // GET /api/stocks/{ticker} returns the whole listing row, search summary fields included.
      const subject = resolution.stock as DiscoveryStock;
      if (subject.quoteType != null && !sameText(subject.quoteType, "EQUITY")) {
        return { isError: true, content: [{ type: "text" as const, text: `${ticker} is listed as ${cleanText(subject.quoteType, 30)}, not a stock; peers are found for equities only.` }] };
      }
      const classification = args.matchBy === "auto" ? cleanText(subject.industry) ? "industry" : "sector" : args.matchBy;
      const classificationValue = cleanText(subject[classification], 140);
      if (!classificationValue || args.sameCountryOnly && !cleanText(subject.country)) {
        return { isError: true, content: [{ type: "text" as const, text: "The subject lacks the requested stored classification or country. Choose another explicit matching scope; no broader peer set was inferred." }] };
      }
      const raw = discoveryRows(await bullrunGet<unknown>("/api/stocks", { quoteType: "EQUITY", [classification]: classificationValue,
        country: args.sameCountryOnly ? subject.country : undefined, includeSecondary: false, includeInactive: false,
        closestTo: ticker, limit: CANDIDATE_CAP }, 10_000));
      let duplicateExclusions = 0;
      let otherExclusions = 0;
      // The rows arrive closest first; filtering keeps that order and the closest line of an issuer.
      const eligible = raw.filter(row => {
        const lifecycle = cleanText(row.lifecycleStatus)?.toUpperCase();
        if (row.primaryTicker || row.quoteType != null && !sameText(row.quoteType, "EQUITY")
          || !sameClassification(row[classification], classificationValue)
          || args.sameCountryOnly && !sameText(row.country, subject.country)
          || lifecycle != null && lifecycle !== "ACTIVE"
          || row.succeededBy) { otherExclusions++; return false; }
        if (sameIssuer(subject, row)) { duplicateExclusions++; return false; }
        return true;
      });
      const unique: DiscoveryStock[] = [];
      for (const row of eligible) {
        if (unique.some(other => sameIssuer(other, row))) duplicateExclusions++;
        else unique.push(row);
      }
      const peers = unique.slice(0, args.limit);
      return toolResult({
        ticker, ...(resolution.note ? { tickerResolution: resolution.note } : {}),
        subject: discoveryIdentity(subject), retrievedAt: new Date().toISOString(),
        selection: { matchByRequested: args.matchBy, effectiveMatchBy: classification, classificationValue,
          sameCountryOnly: args.sameCountryOnly, primaryListingsOnly: true, includeInactive: false,
          order: ORDER,
          issuerDeduplication: "Exclude matching canonical tickers, ISIN, LEI, CIK or normalized company names where available. Different share classes, preferred and depositary lines of a known same issuer are excluded; the line closest in size is kept." },
        returnedCount: peers.length,
        peers: peers.map(row => {
          const marketCap = finiteNumber(row.marketCap);
          const storedLabel = cleanText(row[classification], 140);
          return { ...discoveryIdentity(row),
            matchReason: `Same stored ${classification}${sameText(row.country, subject.country) ? " and country" : ""}`
              + (storedLabel && !sameText(storedLabel, classificationValue) ? ` (stored as "${storedLabel}")` : ""),
            storedMetrics: { peRatio: finiteNumber(row.peRatio), revenueGrowthPct: finiteNumber(row.revenueGrowthPct),
              marketCap, marketCapCurrency: marketCap == null ? null : cleanText(row.currency, 12), asOfDate: null,
              growthBasis: "Backend stock-search summary; fiscal period and source date are not exposed." } };
        }),
        comparison: peers.length ? { tool: "compare_stocks", arguments: { tickers: [ticker, ...peers.slice(0, 4).map(row => row.ticker)],
          include: ["fundamentals", "quality", "valuation", "risk"] }, omittedPeers: Math.max(0, peers.length - 4) } : null,
        coverage: { candidatesReturnedByBackend: raw.length, candidateCap: CANDIDATE_CAP, backendMayBeTruncated: raw.length >= CANDIDATE_CAP,
          eligibleUniqueCandidates: unique.length, duplicateIssuerExclusions: duplicateExclusions, otherExclusions,
          outputTruncated: unique.length > args.limit, completeUniverse: false },
        warnings: ["Shared industry/sector is a screening heuristic, not evidence that these companies compete directly. Use get_company_relationships for cached competitor evidence.",
          "Issuer exclusions are best-effort: identifiers/company names may be missing, stale or inconsistent. A surviving candidate is not proof of an independent economic issuer.",
          "Market caps are the latest stored value in each listing's own currency (marketCapCurrency; GBX, USX, ZAC and ILA are hundredths), converted to US dollars only to rank. Stock-search metric dates and reporting periods are not supplied by this endpoint; use compare_stocks to inspect source periods and currency differences.",
          ...(raw.length >= CANDIDATE_CAP ? ["The backend returned its maximum of 500 candidates, closest first. Farther eligible companies were not scanned."] : []),
          ...(peers.length ? [] : ["No eligible peers were found in this bounded classification search. This does not establish that the company has no competitors or comparable businesses."]),
          ...(subject.quoteType == null ? ["The subject's quote type is unclassified; the backend treats it as equity, but this is not a confirmed instrument classification."] : []),
        ],
      });
    } catch (err) {
      return { isError: true, content: [{ type: "text" as const, text: errorText(err, "Stock peers",
        "Stock peers could not be loaded. Check the exact ticker and retry. No graph enrichment or paid discovery was started.") }] };
    }
  });
}
