import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { bullrunGet } from "../bullrun.js";
import { requirePublicScope } from "../auth/scopes.js";
import { readCompanyRiskHistory } from "./getCompanyRiskHistory.js";
import {
  failureText,
  identityPayload,
  NOT_REQUESTED,
  resolveStockTicker,
  settle,
  TICKER_CONVENTION,
  tickerNotFoundText,
  type ReadFailure,
} from "./stockIdentity.js";
import { clipText } from "./textClip.js";
import { foldDuplicateEvents, leaveRoomForStories } from "./eventFolding.js";
import { toolResult } from "./etfData.js";
import {
  BAND_SCALE,
  RISK_METHOD_NOTE,
  compactDial,
  compactReading,
  round,
  type RiskDialCluster,
} from "./riskData.js";

const MODULES = ["dials", "risk_factors", "supplier_exposure", "events", "headline", "history"] as const;
type Module = (typeof MODULES)[number];
const DEFAULT_MODULES: Module[] = ["dials", "risk_factors", "supplier_exposure"];

interface RiskPreview {
  dials: RiskDialCluster | null;
  headline: { headline: string; url: string | null; publisher: string | null; publishedAt: string | null } | null;
}

interface RiskProfileRow {
  riskLabel: string | null;
  riskClass: string | null;
  mechanism: string | null;
  direction: string | null;
  severity: string | null;
  currentExposure: string | null;
  trigger: string | null;
  mitigation: string | null;
  thesisWorse: string | null;
  sourceQuality: string | null;
  status: string | null;
  confidence: number | null;
  sourceUrl: string | null;
  sourceTitle: string | null;
  asOfDate: string | null;
}

interface SupplierExposure {
  ticker: string;
  currency: string | null;
  suppliers: Array<{
    supplier: string;
    ticker: string | null;
    disclosedPct: number | null;
    period: string | null;
    soleSource: boolean;
    spendInSubjectCcy: number | null;
    shareOfIdentifiedPct: number | null;
  }> | null;
  identifiedSpend: number | null;
  costOfRevenue: number | null;
  costOfRevenueYear: number | null;
  coveragePctOfCogs: number | null;
  hhiOfIdentified: number | null;
  top1SharePct: number | null;
  soleSourceCount: number | null;
  unpricedSuppliers: Array<Record<string, unknown>> | null;
}

interface CompanyEvent {
  eventType: string | null;
  headline: string | null;
  summary: string | null;
  severity: string | null;
  impact: string | null;
  status: string | null;
  confidence: number | null;
  sourceUrl: string | null;
  sourceType: string | null;
  publishedAt: string | null;
  discoveredAt: string | null;
}

const SEVERITY_RANK: Record<string, number> = { HIGH: 0, MEDIUM: 1, WATCH: 1, LOW: 2, INFO: 3 };

const clip = clipText;


function bySeverityThenConfidence<T extends { severity: string | null; confidence: number | null }>(a: T, b: T): number {
  const s = (SEVERITY_RANK[a.severity ?? ""] ?? 9) - (SEVERITY_RANK[b.severity ?? ""] ?? 9);
  return s !== 0 ? s : (b.confidence ?? 0) - (a.confidence ?? 0);
}

const inputSchema = {
  ticker: z.string().min(1)
    .describe("Bullrun ticker, e.g. \"AAPL\", \"ASML\", \"NESN\", \"6324.T\" or \"0700.HK\". " + TICKER_CONVENTION),
  include: z.array(z.enum(MODULES)).min(1).optional()
    .describe("Modules to return. dials = composite + six mechanism dials (market expectation, operating pressure, cash conversion, leverage, competitive position, concentration); risk_factors = filing-derived risk factors (10-K/annual report) with severity and mechanism; supplier_exposure = identified supplier spend concentration; events = recent restructuring/legal/supply/recall events; headline = latest news headline beside the dials; history = how the scores changed over the latest stored dates and which inputs moved them (historyDates). Default: dials, risk_factors, supplier_exposure."),
  detail: z.enum(["summary", "full"]).default("summary")
    .describe("summary = scores, bands, drivers and explanations; full = also every per-input term behind each category score."),
  maxRiskFactors: z.number().int().min(1).max(50).default(10)
    .describe("Max filing risk factors to return, most severe first."),
  maxEvents: z.number().int().min(1).max(40).default(10)
    .describe("Max recent company events to return, most severe first."),
  historyDates: z.number().int().min(1).max(30).default(3)
    .describe("With history: latest stored dates to return, oldest first, each with its change from the date before. Full detail supports at most six."),
};

export function registerGetCompanyRisk(server: McpServer): void {
  server.registerTool(
    "get_company_risk",
    {
      title: "Get company risk profile",
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
      description:
        "Bullrun's company risk read for one stock: a 0-100 composite risk score and six mechanism dials (market expectation, operating pressure, cash conversion, leverage & coverage, competitive position, concentration) with band (Contained/Normal/Elevated/Stretched/Acute), direction vs the prior reading, the driving input and a plain-English explanation; plus filing-derived risk factors (severity, mechanism, source filing), identified supplier concentration (share of cost base covered, HHI, sole-source count, top supplier share) recent material events, and (include history) how the scores changed and which inputs moved them. Use for \"how risky is X\", \"how has X's risk changed\", \"what are the main risks for X\", \"is X's supply chain concentrated\", or before adding a stock to a portfolio. Pair with get_company_relationships for the named competitors/suppliers/customers behind the concentration dial. Bands describe measured strain, never a buy/sell view. Read-only.",
      inputSchema,
    },
    async (args) => {
      try {
        requirePublicScope("read:market");
        if (!args.ticker.trim()) return { isError: true, content: [{ type: "text", text: "ticker is required" }] };
        const resolution = await resolveStockTicker(args.ticker);
        if (!resolution.ticker) {
          return { content: [{ type: "text", text: tickerNotFoundText(args.ticker, resolution) }] };
        }
        const ticker = resolution.ticker;
        const identity = resolution.stock;
        const enc = encodeURIComponent(ticker);
        const include = new Set<Module>(args.include?.length ? args.include : DEFAULT_MODULES);
        const withTerms = args.detail === "full";
        const base = `/api/company-intelligence/${enc}`;

        // Each module keeps its own failure: during a 429 burst one read can fail while
        // the others succeed, and a failed read is never evidence that nothing is stored.
        const [previewRead, factorsRead, suppliersRead, eventsRead, historyRead] = await Promise.all([
          include.has("dials") || include.has("headline")
            ? settle(bullrunGet<RiskPreview>(`${base}/risk-preview`))
            : Promise.resolve(NOT_REQUESTED),
          include.has("risk_factors")
            ? settle(bullrunGet<RiskProfileRow[]>(`${base}/risk-profile`, { limit: 200 }))
            : Promise.resolve(NOT_REQUESTED),
          include.has("supplier_exposure")
            ? settle(bullrunGet<SupplierExposure>(`${base}/supplier-exposure`))
            : Promise.resolve(NOT_REQUESTED),
          include.has("events")
            ? settle(bullrunGet<CompanyEvent[]>(`${base}/events`, { limit: 40 }))
            : Promise.resolve(NOT_REQUESTED),
          include.has("history")
            ? readCompanyRiskHistory({ ticker, limit: args.historyDates, detail: args.detail })
            : Promise.resolve(null),
        ]);
        const preview = previewRead.data;
        const factors = factorsRead.data;
        const suppliers = suppliersRead.data;
        const events = eventsRead.data;

        const failed = new Map<Module, ReadFailure>();
        for (const [module, read] of [
          ["dials", previewRead], ["headline", previewRead], ["risk_factors", factorsRead],
          ["supplier_exposure", suppliersRead], ["events", eventsRead],
        ] as const) {
          if (include.has(module) && read.failure) failed.set(module, read.failure);
        }
        // The history reader answers in words; its text says whether nothing is stored or a read failed.
        const history = historyRead?.structuredContent ?? null;
        if (failed.size === include.size || (historyRead?.isError && !history && include.size === 1)) {
          if (!failed.size && historyRead) return { isError: true, content: historyRead.content };
          const failure = [...failed.values()].includes("quota") ? "quota" : "unavailable";
          return { isError: true, content: [{ type: "text", text: `get_company_risk: ${failureText(`Risk data for ${ticker}`, failure)}` }] };
        }

        const warnings: string[] = [];
        const modules: Record<string, unknown> = {};

        if (include.has("dials")) {
          const cluster = preview?.dials ?? null;
          if (previewRead.failure) {
            modules.dials = null;
            warnings.push(failureText("Risk dials", previewRead.failure));
          } else if (!cluster) {
            modules.dials = null;
            warnings.push("No risk dial reading was returned for this ticker; its risk is unmeasured, not low.");
          } else {
            const dark = (cluster.dials ?? []).filter((d) => d.score == null).map((d) => d.key);
            if (dark.length) {
              warnings.push(`Dark dials (no stored reading, which means unmeasured rather than safe): ${dark.join(", ")}.`);
            }
            modules.dials = {
              asOfDate: cluster.asOfDate,
              formulaVersion: cluster.formulaVersion,
              composite: cluster.composite ? compactReading(cluster.composite, withTerms) : null,
              ...(cluster.composite ? {} : { compositeAbsentWhy: cluster.compositeAbsentWhy }),
              dials: (cluster.dials ?? []).map((d) => compactDial(d, withTerms)),
            };
          }
        }

        if (historyRead) {
          modules.history = history && Array.isArray(history.history) && history.history.length
            ? { returnedDates: history.returnedDates, dates: history.history } : null;
          if (history && Array.isArray(history.warnings)) warnings.push(...history.warnings.filter((w): w is string => typeof w === "string"));
          else if (!history) warnings.push(historyRead.content[0]?.text ?? "The risk history could not be loaded.");
        }

        if (include.has("headline")) {
          modules.headline = preview?.headline ?? null;
          if (previewRead.failure && !include.has("dials")) {
            warnings.push(failureText("The latest headline", previewRead.failure));
          }
          if (preview?.headline) {
            warnings.push("The headline is context beside the dials, never an input to them; the dials read filings and market data.");
          }
        }

        if (include.has("risk_factors") && factorsRead.failure) {
          modules.riskFactors = null;
          warnings.push(failureText("Filing risk factors", factorsRead.failure));
        } else if (include.has("risk_factors")) {
          const rows = [...(factors ?? [])].sort(bySeverityThenConfidence);
          modules.riskFactors = {
            total: rows.length,
            returned: Math.min(rows.length, args.maxRiskFactors),
            bySeverity: rows.reduce<Record<string, number>>((acc, r) => {
              const k = r.severity ?? "UNKNOWN";
              acc[k] = (acc[k] ?? 0) + 1;
              return acc;
            }, {}),
            factors: rows.slice(0, args.maxRiskFactors).map((r) => ({
              risk: clip(r.riskLabel, 300),
              category: r.riskClass,
              severity: r.severity,
              confidence: round(r.confidence, 2),
              mechanism: clip(r.mechanism, 600),
              trigger: clip(r.trigger, 300),
              mitigation: clip(r.mitigation, 300),
              thesisWorse: clip(r.thesisWorse, 300),
              status: r.status,
              sourceQuality: r.sourceQuality,
              source: r.sourceTitle,
              sourceUrl: r.sourceUrl,
              asOfDate: r.asOfDate,
            })),
          };
          if (!rows.length) warnings.push("No filing-derived risk factors are stored for this company yet.");
          else if (rows.every((r) => r.status === "SUGGESTED")) {
            warnings.push("Risk factors are machine-extracted from the filing (status SUGGESTED) and not individually reviewed.");
          }
        }

        if (include.has("supplier_exposure")) {
          if (suppliersRead.failure) {
            modules.supplierExposure = null;
            warnings.push(failureText("Supplier exposure", suppliersRead.failure));
          } else if (!suppliers || !suppliers.suppliers?.length) {
            modules.supplierExposure = null;
            warnings.push("No priced supplier relationships are on file, so supplier concentration is unknown (not zero).");
          } else {
            modules.supplierExposure = {
              currency: suppliers.currency,
              identifiedSpend: suppliers.identifiedSpend,
              costOfRevenue: suppliers.costOfRevenue,
              costOfRevenueYear: suppliers.costOfRevenueYear,
              coveragePctOfCogs: suppliers.coveragePctOfCogs,
              hhiOfIdentified: suppliers.hhiOfIdentified,
              top1SharePct: suppliers.top1SharePct,
              soleSourceCount: suppliers.soleSourceCount,
              suppliers: suppliers.suppliers.map((s) => ({
                supplier: s.supplier,
                ticker: s.ticker,
                supplierRevenueFromThisCompanyPct: s.disclosedPct,
                period: s.period,
                soleSource: s.soleSource,
                estimatedSpend: s.spendInSubjectCcy != null ? Math.round(s.spendInSubjectCcy) : null,
                shareOfIdentifiedSpendPct: s.shareOfIdentifiedPct,
              })),
              unpricedSuppliers: suppliers.unpricedSuppliers ?? [],
            };
            warnings.push(
              `Supplier shares are of IDENTIFIED spend, which covers ${suppliers.coveragePctOfCogs ?? "an unknown share"}% of cost of revenue; spend is estimated from each supplier's disclosed revenue share from this company.`,
            );
          }
        }

        if (include.has("events") && eventsRead.failure) {
          modules.events = null;
          warnings.push(failureText("Company events", eventsRead.failure));
        } else if (include.has("events")) {
          const rows = [...(events ?? [])].sort(bySeverityThenConfidence);
          const stories = foldDuplicateEvents(rows, identity?.company ?? null);
          const shown = leaveRoomForStories(stories, args.maxEvents);
          modules.events = shown.map(({ event: e, alsoReportedAs }) => ({
            type: e.eventType,
            headline: clip(e.headline, 240),
            summary: clip(e.summary, 400),
            severity: e.severity,
            impact: e.impact,
            status: e.status,
            confidence: round(e.confidence, 2),
            sourceUrl: e.sourceUrl,
            ...(alsoReportedAs.length
              ? { alsoReportedAs: alsoReportedAs.map((r) => ({ headline: clip(r.headline, 160), sourceUrl: r.sourceUrl })) }
              : {}),
            publishedAt: e.publishedAt,
            discoveredAt: e.discoveredAt,
          }));
          if (!rows.length) warnings.push("No company events are stored for this ticker.");
          if (stories.length < rows.length) {
            warnings.push(`${rows.length - stories.length} further report(s) of the same stories by other outlets were folded into one event each; alsoReportedAs lists them with headline and link.`);
          }
          const undated = shown.filter(({ event }) => !event.publishedAt).length;
          if (undated) {
            warnings.push(`${undated} event(s) have no publication date from their source; discoveredAt is when Bullrun found the article, not when it was published.`);
          }
        }

        // The dials endpoint never 404s (an unknown ticker comes back as six dark dials), so
        // "found" means something was actually measured or stored for it. The claim covers
        // only the modules that were read, and none can have failed: a 429 says nothing.
        const cluster = preview?.dials ?? null;
        const measured = Boolean(cluster?.composite) || (cluster?.dials ?? []).some((d) => d.score != null)
          || Boolean(factors?.length) || Boolean(suppliers?.suppliers?.length) || Boolean(events?.length);
        const checked = ([
          ["dials", "risk dials"], ["risk_factors", "filing risk factors"],
          ["supplier_exposure", "supplier data"], ["events", "events"],
        ] as const).filter(([module]) => include.has(module)).map(([, label]) => label);
        if (!measured && !failed.size && checked.length) {
          const list = checked.length > 1 ? `${checked.slice(0, -1).join(", ")} or ${checked.at(-1)}` : checked[0];
          warnings.push(`${ticker} is a Bullrun listing, but no ${list} are stored for it yet: its risk is unmeasured, not low.`);
        }

        return toolResult({
          ticker,
          ...(resolution.note ? { tickerResolution: resolution.note } : {}),
          identity: identityPayload(identity),
          requestedModules: [...include],
          ...(failed.size ? { unavailableModules: [...failed.keys()] } : {}),
          methodology: RISK_METHOD_NOTE,
          bandScale: BAND_SCALE,
          modules,
          warnings,
          webPage: `https://bull-run.org/stocks/${enc}/analysis`,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return { isError: true, content: [{ type: "text", text: `get_company_risk failed: ${msg}` }] };
      }
    },
  );
}
