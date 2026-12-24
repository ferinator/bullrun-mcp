import { z } from "zod";

/**
 * Tools whose arguments decide which rows come back. The SDK drops an argument a tool does not
 * have, so a filter with the wrong name ran the search without it: maxExpenseRatioPct belongs to
 * search_etfs, and screen_etfs answered it with funds of any fee. Here such a call is refused
 * with the names that do exist, before anything runs. Every tool already lists closed schemas,
 * so this only holds callers to what tools/list says.
 */
const FILTER_TOOLS: Record<string, string> = {
  screen_stocks: 'Numeric limits go in rules, e.g. {"metric":"dividendYield","operator":">=","value":3}.',
  screen_etfs: 'Numeric limits go in rules, e.g. {"metric":"expenseRatioPct","operator":"<=","value":0.1}.',
  search_stocks: "",
  search_etfs: "",
  find_stock_peers: "",
  get_etf_index_group: "",
  get_corporate_calendar: "",
  get_macro_indicators: "",
  screen_risk_board: "",
  get_risk_movers: "",
  screen_valuation_model: "",
};

/** Names the arguments that do not exist and the ones that do; every other issue keeps Zod's message. */
function unknownArguments(where: string, accepted: string[], hint = "") {
  return (issue: { code?: string; keys?: unknown }): string | undefined => issue.code !== "unrecognized_keys" ? undefined
    : `${where} has no ${(issue.keys as string[]).join(", ")}. Nothing was run. It accepts: ${accepted.join(", ")}.${hint ? ` ${hint}` : ""}`;
}

/** One rule of a screen: "op" instead of "operator" must not run as the default operator. */
export function strictRule<T extends z.ZodRawShape>(shape: T) {
  return z.strictObject(shape, { error: unknownArguments("A rule", Object.keys(shape)) });
}

export function strictToolInput(toolName: string, inputSchema: unknown): unknown {
  const hint = FILTER_TOOLS[toolName];
  if (hint === undefined || inputSchema === undefined || inputSchema instanceof z.ZodType) return inputSchema;
  const shape = inputSchema as z.ZodRawShape;
  return z.strictObject(shape, { error: unknownArguments(toolName, Object.keys(shape), hint) });
}
