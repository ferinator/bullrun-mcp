import { z } from "zod";

/**
 * The SDK drops an argument a tool does not have and runs the call without it. The answer then looks
 * right and covers something else: maxExpenseRatioPct belongs to search_etfs, and screen_etfs answered
 * it with funds of any fee; get_macro_history takes from and to, get_stock_price_history startDate and
 * endDate, and either answered the other's names with its default period. So every tool with arguments
 * refuses such a call with the names that do exist, before anything runs. The schemas in tools/list
 * have always been closed.
 */
const HINTS: Record<string, string> = {
  screen_stocks: 'Numeric limits go in rules, e.g. {"metric":"dividendYield","operator":">=","value":3}.',
  screen_etfs: 'Numeric limits go in rules, e.g. {"metric":"expenseRatioPct","operator":"<=","value":0.1}.',
};

/** Names the arguments that do not exist and the ones that do; every other issue keeps Zod's message. */
function unknownArguments(where: string, accepted: string[], hint = "") {
  return (issue: { code?: string; keys?: unknown }): string | undefined => issue.code !== "unrecognized_keys" ? undefined
    : `${where} has no ${(issue.keys as string[]).join(", ")}. Nothing was run. It accepts: ${accepted.join(", ")}.${hint ? ` ${hint}` : ""}`;
}

/** One entry of a list argument, e.g. "A rule": "op" instead of "operator" must not run as the default operator. */
export function strictItem<T extends z.ZodRawShape>(what: string, shape: T) {
  return z.strictObject(shape, { error: unknownArguments(what, Object.keys(shape)) });
}

export function strictToolInput(toolName: string, inputSchema: unknown): unknown {
  if (inputSchema === undefined || inputSchema instanceof z.ZodType) return inputSchema;
  const shape = inputSchema as z.ZodRawShape;
  if (Object.keys(shape).length === 0) return inputSchema;
  return z.strictObject(shape, { error: unknownArguments(toolName, Object.keys(shape), HINTS[toolName]) });
}
