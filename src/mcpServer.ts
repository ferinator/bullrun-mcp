import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { registerScreenStocks } from "./tools/screenStocks.js";
import { registerSearchStocks } from "./tools/searchStocks.js";
import { registerScreenStockPresets } from "./tools/screenStockPresets.js";
import { registerFindStockPeers } from "./tools/findStockPeers.js";
import { registerGetStockPriceHistory } from "./tools/getStockPriceHistory.js";
import { registerGetCompanyNews } from "./tools/getCompanyNews.js";
import { registerQueryEtfs } from "./tools/queryEtfs.js";
import { registerSearchEtfs } from "./tools/searchEtfs.js";
import { registerScreenEtfs } from "./tools/screenEtfs.js";
import { registerGetEtfIndexGroup } from "./tools/getEtfIndexGroup.js";
import { registerGetEtfFund } from "./tools/getEtfFund.js";
import { registerGetEtfFilterOptions } from "./tools/getEtfFilterOptions.js";
import { registerGetEtfSnapshot } from "./tools/getEtfSnapshot.js";
import { registerGetEtfHoldings } from "./tools/getEtfHoldings.js";
import { registerGetEtfTimeseries } from "./tools/getEtfTimeseries.js";
import { registerGetEtfExposures } from "./tools/getEtfExposures.js";
import { registerGetEtfRisk } from "./tools/getEtfRisk.js";
import { registerCompareEtfs } from "./tools/compareEtfs.js";
import { registerAnalyzeEtfOverlap } from "./tools/analyzeEtfOverlap.js";
import { registerAnalyzePortfolioFit } from "./tools/analyzePortfolioFit.js";
import { registerSimulateEtfCost } from "./tools/simulateEtfCost.js";
import { registerGetStockMetrics } from "./tools/getStockMetrics.js";
import { registerCompareStocks } from "./tools/compareStocks.js";
import { registerGetFinancialHistory } from "./tools/getFinancialHistory.js";
import { registerGetQualityMoatMetrics } from "./tools/getQualityMoatMetrics.js";
import { registerGetForwardEstimates } from "./tools/getForwardEstimates.js";
import { registerGetOperatingKpis } from "./tools/getOperatingKpis.js";
import { registerGetRevenueBreakdown } from "./tools/getRevenueBreakdown.js";
import { registerGetEarningsCallTranscript } from "./tools/getEarningsCallTranscript.js";
import { registerListPortfolios } from "./tools/listPortfolios.js";
import { registerGetPortfolioContext } from "./tools/getPortfolioContext.js";
import { registerGetPortfolioAnalytics } from "./tools/getPortfolioAnalytics.js";
import { registerCreatePortfolioDraft } from "./tools/createPortfolioDraft.js";
import { registerCreatePositionDraft } from "./tools/createPositionDraft.js";
import { registerCreatePortfolioFromPositions } from "./tools/createPortfolioFromPositions.js";
import { registerGetCapabilities } from "./tools/getCapabilities.js";
import { registerGetCompanyRisk } from "./tools/getCompanyRisk.js";
import { registerGetCompanyRelationships } from "./tools/getCompanyRelationships.js";
import { registerCompareCompanyExposures } from "./tools/compareCompanyExposures.js";
import { registerGetCorporateCalendar } from "./tools/getCorporateCalendar.js";
import { registerGetCompanyRiskHistory } from "./tools/getCompanyRiskHistory.js";
import { registerGetCompanyDataCoverage } from "./tools/getCompanyDataCoverage.js";
import { registerScreenRiskBoard } from "./tools/screenRiskBoard.js";
import { registerGetRiskMovers } from "./tools/getRiskMovers.js";
import { registerGetGlobalMarketsOverview } from "./tools/getGlobalMarketsOverview.js";
import { registerGetCountryMacro } from "./tools/getCountryMacro.js";
import { registerGetMacroIndicators } from "./tools/getMacroIndicators.js";
import { registerGetMacroHistory } from "./tools/getMacroHistory.js";
import { registerGetValuationModel } from "./tools/getValuationModel.js";
import { registerScreenValuationModel } from "./tools/screenValuationModel.js";
import { registerPrompts } from "./prompts.js";
import { addPlatformLinks } from "./tools/platformLinks.js";
import { strictToolInput } from "./tools/strictInput.js";
import { listedTools } from "./tools/mergedTools.js";
import { registerGetDividendHistory } from "./tools/getDividendHistory.js";
import { registerGetInsiderTrades } from "./tools/getInsiderTrades.js";
import { registerGetStockEtfHolders } from "./tools/getStockEtfHolders.js";
import { registerAnalyzeBasket } from "./tools/analyzeBasket.js";
import { instrumentMcpTools } from "./usage/invocations.js";
import { boundMarketplaceResults } from "./gateway/mcprush.js";
import { SERVER_VERSION } from "./version.js";
import { registerResearchShortlist } from "./tools/researchShortlist.js";

/**
 * Server instructions. Claude Code reads the first 2,048 characters and drops the rest, so the
 * longest version stays under that (test-instructions.mjs). What one tool needs to say belongs
 * in that tool's description; this is only how to choose a tool and how to read any result.
 */
export const MAX_INSTRUCTIONS = 2_048;

export interface McpServerOptions {
  /** No account, portfolio, draft or shortlist tools and no prompts: every tool works anonymously. */
  researchOnly?: boolean;
  /** An mcprush gateway session: research only, marketplace instructions and bounded results. */
  marketplace?: boolean;
  legacyTools?: boolean;
}

/** Bound collection validation work before either SDK walks tool-input schemas. */
export const MAX_TOOL_INPUT_ELEMENTS = 10_000;

/** Registration seam shared by legacy sessions and the current-protocol adapter. */
export type McpServerFactory = (
  identity: { name: string; version: string },
  options: { instructions: string; maxToolInputElements: number },
) => McpServer;

const CHOOSING = "Start with search_stocks to turn a company name or ISIN into a ticker, and get_etf_fund for a fund. "
  + "Discover with screen_stocks, find_stock_peers, screen_etfs (cheapest, largest, or holding a company) and get_etf_index_group. "
  + "One company: get_stock_metrics, get_financial_history, get_dividend_history, get_insider_trades, get_company_risk; get_company_data_coverage says what is stored. "
  + "Side by side: compare_stocks, compare_etfs. A weighted mix of funds and stocks: analyze_basket. "
  + "Macro: get_global_markets_overview first. ";
const READING = "Report source dates, currencies, coverage and warnings. Prices are daily closes, not live quotes or total returns. "
  + "Missing data is unknown, never zero; a dark risk dial is unmeasured. Risk bands and model valuation gaps describe measurements, not advice, price targets or expected returns. "
  + "Fees and yields are percentage points. Several listings of one fund are one holding. "
  + "Results may include an optional platformLink with an address to the same view on bull-run.org. ";
const ACCOUNT = "The user's own data needs sign-in at https://mcp.bull-run.org/account/mcp: list_portfolios, get_portfolio_context (holdings and value), get_portfolio_analytics (risk, or a candidate's fit). privacyMode=weights_only hides amounts. "
  + "create_portfolio_from_positions saves decided holdings: preserve the basket verbatim. create_portfolio_draft and create_position_draft propose, and never change holdings until accepted in Bullrun. "
  + "If a draft request is vague, ask once, at most three choices with defaults. Shortlist tools need write:shortlist/read:shortlist; save only tickers the user picked. ";
const LIMITS = "All Bullrun connections share 500 successful tool calls per rolling 24 hours, per free account or anonymous network; failed calls are free. Relay limit messages as given.";

function instructionsFor(options: McpServerOptions): string {
  if (options.marketplace) {
    return "Bullrun market research through mcprush: stored data on global stocks, ETFs and macro. " + CHOOSING + READING +
      "Research only: personal portfolios and drafts need a separate Bullrun connection. Mcprush enforces subscription call allowances.";
  }
  if (options.researchOnly) {
    return "Bullrun: stored data on global stocks, ETFs and macro, readable without sign-in. " + CHOOSING + READING + LIMITS;
  }
  return "Bullrun: stored data on global stocks, ETFs and macro, and the signed-in user's portfolios. " + CHOOSING + READING + ACCOUNT + LIMITS;
}

/**
 * What every registration gets. The Claude directory reads a tool's display name from
 * annotations.title, not the top-level title; filter tools refuse arguments they do not have.
 */
function completeRegistrations(server: McpServer): void {
  type RegisterTool = (name: string, config: Record<string, unknown>, callback: unknown) => unknown;
  const register = server.registerTool.bind(server) as unknown as RegisterTool;
  const registerWithTitle: RegisterTool = (name, config, callback) => {
    const annotations = (config.annotations ?? {}) as Record<string, unknown>;
    const inputSchema = strictToolInput(name, config.inputSchema);
    return register(name, {
      ...config,
      ...(inputSchema === undefined ? {} : { inputSchema }),
      ...(typeof config.title === "string" && annotations.title === undefined
        ? { annotations: { ...annotations, title: config.title } } : {}),
    }, callback);
  };
  server.registerTool = registerWithTitle as unknown as typeof server.registerTool;
}

/** Keys whose values are maps from a name to a schema, not schemas themselves. */
const SCHEMA_MAPS = new Set(["properties", "patternProperties", "$defs", "definitions"]);
/** Keys whose values are data (defaults, constants), never walked as schemas. */
const DATA_KEYWORDS = new Set(["default", "const", "enum", "examples"]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Copy of a JSON Schema in which every plain object is closed. A node of type
 * "object" with no additionalProperties is a Zod object that strips unknown
 * keys; records, catch-alls and loose objects already state their own
 * additionalProperties and keep it. A top-level schema with no properties stays
 * open (the SDK's placeholder for tools without inputs, open before as well).
 * Builds new objects: the SDK shares that placeholder between tools.
 */
export function closeInputObjects(schema: unknown, top = true): unknown {
  if (Array.isArray(schema)) return schema.map(item => closeInputObjects(item, false));
  if (!isRecord(schema)) return schema;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (SCHEMA_MAPS.has(key) && isRecord(value)) {
      out[key] = Object.fromEntries(Object.entries(value).map(([name, sub]) => [name, closeInputObjects(sub, false)]));
    } else {
      out[key] = DATA_KEYWORDS.has(key) ? value : closeInputObjects(value, false);
    }
  }
  const empty = !isRecord(out.properties) || Object.keys(out.properties).length === 0;
  if (out.type === "object" && out.additionalProperties === undefined && !(top && empty)) {
    out.additionalProperties = false;
  }
  return out;
}

/**
 * SDK 1.x converts the catalog's Zod 4 schemas itself, and on the input side it
 * leaves plain objects open. Session clients (Claude and ChatGPT connectors, SDK
 * clients) list tools through this server, and they saw closed objects while the
 * catalog was on Zod 3. So its tools/list replies close them again, as sdkV2.ts
 * does for the current SDK: unknown keys are stripped either way, and strict
 * tool-calling clients expect closed objects. Merged tools are left out here too.
 */
function closeListedInputObjects(server: McpServer): McpServer {
  type Handler = (request: unknown, extra: unknown) => unknown;
  const protocol = server.server as unknown as { setRequestHandler: (schema: unknown, handler: Handler) => void };
  const setRequestHandler = protocol.setRequestHandler.bind(protocol);
  protocol.setRequestHandler = (schema, handler) => setRequestHandler(schema, schema !== ListToolsRequestSchema ? handler
    : async (request, extra) => {
      const result = await handler(request, extra) as { tools?: Array<Record<string, unknown>> };
      return { ...result, tools: listedTools(result.tools)?.map(tool => ({ ...tool, inputSchema: closeInputObjects(tool.inputSchema) })) };
    });
  return server;
}

/**
 * Build a fresh MCP server instance with the market-data and portfolio tools registered.
 *
 * A new instance is created per session (the transport is stateless), so this must stay
 * cheap — it only wires tool definitions, no I/O. Per-request auth (and the caller's
 * forwarded token) is supplied out-of-band via the AsyncLocalStorage context, so the
 * ordinary public/OAuth sessions use the same wiring. Research-only sessions (the public
 * /research/mcp path and marketplace sessions) deliberately register research tools only.
 */
export function createMcpServer(
  requested: McpServerOptions = {},
  buildServer: McpServerFactory = (identity, options) => closeListedInputObjects(new McpServer(identity, options)),
): McpServer {
  const options = { ...requested, researchOnly: requested.researchOnly || requested.marketplace };
  const server = buildServer(
    { name: "bullrun-mcp", version: SERVER_VERSION },
    {
      instructions: instructionsFor(options),
      maxToolInputElements: MAX_TOOL_INPUT_ELEMENTS,
    },
  );

  completeRegistrations(server);
  instrumentMcpTools(server);
  if (options.marketplace) boundMarketplaceResults(server);
  addPlatformLinks(server);
  // Research-only catalogs stay strictly read-only: their news, estimates and transcript reads
  // do not queue the background refresh that full sessions trigger.
  const feeds = { refresh: !options.researchOnly };

  registerScreenStocks(server);
  registerSearchStocks(server);
  if (options.legacyTools) registerScreenStockPresets(server);
  registerFindStockPeers(server);
  registerGetStockPriceHistory(server);
  registerGetCompanyNews(server, feeds);
  registerSearchEtfs(server);
  registerScreenEtfs(server);
  registerGetEtfIndexGroup(server);
  registerGetEtfFund(server);
  registerGetEtfFilterOptions(server);
  registerGetEtfSnapshot(server);
  registerGetEtfHoldings(server);
  registerGetEtfTimeseries(server);
  registerGetEtfExposures(server);
  registerGetEtfRisk(server);
  registerCompareEtfs(server);
  if (options.legacyTools) registerAnalyzeEtfOverlap(server);
  if (options.legacyTools && !options.researchOnly) registerAnalyzePortfolioFit(server);
  registerSimulateEtfCost(server);
  if (options.legacyTools) registerQueryEtfs(server);
  registerGetStockMetrics(server);
  registerCompareStocks(server);
  registerGetFinancialHistory(server);
  registerGetDividendHistory(server);
  registerGetInsiderTrades(server);
  registerGetStockEtfHolders(server);
  registerAnalyzeBasket(server);
  registerGetQualityMoatMetrics(server);
  registerGetForwardEstimates(server, feeds);
  registerGetOperatingKpis(server);
  registerGetRevenueBreakdown(server);
  registerGetEarningsCallTranscript(server, feeds);
  if (!options.researchOnly) {
    registerResearchShortlist(server);
    registerListPortfolios(server);
    registerGetPortfolioContext(server);
    registerGetPortfolioAnalytics(server);
    registerCreatePortfolioDraft(server);
    registerCreatePositionDraft(server);
    registerCreatePortfolioFromPositions(server);
    registerGetCapabilities(server);
  }
  registerGetCompanyRisk(server);
  registerGetCompanyRelationships(server);
  registerCompareCompanyExposures(server);
  registerGetCorporateCalendar(server);
  registerGetCompanyRiskHistory(server);
  registerGetCompanyDataCoverage(server);
  registerScreenRiskBoard(server);
  registerGetRiskMovers(server);
  registerGetGlobalMarketsOverview(server);
  registerGetCountryMacro(server);
  registerGetMacroIndicators(server);
  registerGetMacroHistory(server);
  registerGetValuationModel(server);
  registerScreenValuationModel(server);

  // Explicit, user-selectable entry points (Build / Suggest / Analyze) that appear
  // in the client's prompt menu and prime the scoping playbook above.
  if (!options.researchOnly) registerPrompts(server);

  return server;
}
