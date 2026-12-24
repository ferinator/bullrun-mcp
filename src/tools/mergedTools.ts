/**
 * Tools whose job another tool now does, by the tool that does it. They are left out of
 * tools/list, so a client chooses between fewer near-identical tools, and still answer calls:
 * saved prompts, agents and clients with a cached list keep working.
 */
export const MERGED_TOOLS: Readonly<Record<string, string>> = {
  get_operating_kpis: "get_revenue_breakdown",
  get_company_risk_history: "get_company_risk",
  get_risk_movers: "screen_risk_board",
};

export function listedTools<T extends { name?: unknown }>(tools: T[] | undefined): T[] | undefined {
  return tools?.filter(tool => typeof tool.name !== "string" || !(tool.name in MERGED_TOOLS));
}
