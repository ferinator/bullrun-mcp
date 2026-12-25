# Bullrun: Stock Market Data & UCITS ETF Research

A free MCP server with stock market data for Claude, ChatGPT, VS Code and other AI apps: stock analysis, a stock screener, dividends, earnings, insider trades, company risk, portfolio analysis and UCITS ETF comparison, for the US, Europe and Asia. Every figure shows its date, reporting period and native currency, and missing data is reported as unknown. **Public research needs no API key or Bullrun account.** Connect your free Bullrun account when you want to save research, read your portfolios or create a reviewable paper-portfolio draft.

**Free for everyone: 500 successful MCP tool calls per rolling 24 hours.** Bullrun has no paid plans; it runs on voluntary donations, which don't change any allowance ([how it's funded](https://bull-run.org/pricing)). Connect the account endpoint through OAuth for an allowance of your own. Website screening and manual research have separate allowances.

[![Bullrun MCP server](https://mcprush.com/badge/bullrun-mcp/card.svg)](https://mcprush.com/to/bullrun-mcp?ref=badge) [![Bullrun Research MCP server](https://mcprush.com/badge/bullrun-research-mcp/card.svg)](https://mcprush.com/to/bullrun-research-mcp?ref=badge)

| | |
| --- | --- |
| Public research | `https://mcp.bull-run.org/research/mcp` (39 read-only tools, Streamable HTTP, no sign-in) |
| Personal research and portfolios | `https://mcp.bull-run.org/account/mcp` (OAuth) |
| Full catalog | `https://mcp.bull-run.org/mcp` (48 tools and prompts, account tools require sign-in) |
| Web app | [bull-run.org](https://bull-run.org) |
| Registry | [`org.bull-run/bullrun`](https://registry.modelcontextprotocol.io/v0.1/servers?search=org.bull-run%2Fbullrun) |
| Glama | [Server](https://glama.ai/mcp/servers/ferinator/bullrun-mcp) · [Connector](https://glama.ai/mcp/connectors/org.bull-run/bullrun) |
| mcprush | [Bullrun MCP](https://mcprush.com/bull-run/bullrun-mcp) · [Bullrun Research](https://mcprush.com/bull-run/bullrun-research-mcp) (research tools only, with quotas per installation) |
| Claude | [Bullrun research connector](https://claude.ai/directory/11ba8b53-a2ec-4029-87d6-030719898503) · [Setup guide](https://bull-run.org/connect-claude) |
| Setup guides | [ChatGPT, Codex, Gemini, Claude, Cursor, VS Code and other MCP clients](https://bull-run.org/mcp) |
| Privacy | [Privacy policy](https://bull-run.org/privacy) |

## Connect

Add the hosted endpoint as a remote MCP server in your client. Public market research is anonymous. To save a research shortlist or work with your portfolios, add the account endpoint above and authorize the requested OAuth scopes. These features, including AI-generated drafts, are available to signed-in free accounts. Free use includes **500 successful MCP tool calls per rolling 24 hours**, per free account or anonymous network, shared across the official public, research and OAuth endpoints. Each successful call counts once, regardless of how much data it loads; failed calls use no allowance. Allowances refill automatically as earlier calls leave the rolling window. Temporary capacity limits and tool pacing may ask you to wait; follow the reply's retry guidance. Website and marketplace allowances are unchanged. Your shortlist persists in [Research Shortlist](https://bull-run.org/short-list), and paper drafts remain pending until you review and accept them. Saving never enables monitoring or email.

```json
{
  "mcpServers": {
    "bullrun": { "url": "https://mcp.bull-run.org/research/mcp" }
  }
}
```

Configuration formats vary by client. See the [connection guide](docs/mcp-connect.md).

## Start with a research question

- “Find Nestlé's stock listing and show the available company data.”
- “List your preset stock screens, then find European companies with positive earnings and free cash flow.”
- “Show six months of Apple's daily prices, RSI and moving averages.”
- “Find peers for Microsoft and compare their fundamentals.”
- “Show recent company news for NVIDIA, with publication dates and freshness.”
- “Which UCITS funds track the S&P 500 at the lowest ongoing cost?”
- “Compare the underlying overlap of these two ETFs.”
- “Which companies share suppliers or customers with Apple?”

On the full catalog or account connection, use the prompt menu for `find_ml_candidates` (compare model candidates with business fundamentals), `compare_ucits_costs` (fund-level cost comparison) and `research_shortlist_briefing` (review your saved queue after sign-in). Saving requires your instruction.

## Tools

Version 0.10.2 exposes 49 focused tools in both hosted and local builds (40 research tools on the research-only and marketplace connections). The exact tools and parameters are available through MCP `tools/list`.

Version 0.10.2 gives the server a name, a description and a logo that apps such as VS Code can show. `get_global_markets_overview` can list what moved in the last session, `get_stock_metrics` can show how a P/E ratio compares with its past, and `screen_stocks` finds defense and nuclear companies with the evidence for each. Screens with a market cap limit reach small companies, fund symbols such as VWCE work without an exchange ending, and a tool refuses arguments it does not have instead of ignoring them.

Version 0.10.1 corrects answers and shortens two of them. A year whose dividend payments are partly missing is marked instead of read as a cut, and payout ratios of London shares no longer divide pence by pounds. `search_etfs` lists the funds that track the named index first, largest first. A daily bar of `get_stock_price_history` is its date, prices and volume; pass `includeReturns: true` for each day's change and drawdown. `get_forward_estimates` returns the newest snapshot; pass `history: true` for the older ones.

The hosted server and local stdio build support MCP 2026-07-28 and older initialization-based clients. Existing server URLs and OAuth requirements stay the same; reconnect if your client caches the catalog. Server guidance is shorter, and `get_financial_history` defaults to five fiscal years of annual statements. Request `years` (1-15) and `periodType: "quarterly"` or `"both"` explicitly when you need more detail. Responses retain dates, currencies, coverage and growth summaries.

| Workflow | Tools |
| --- | --- |
| Find stocks and screen | `search_stocks`, `screen_stocks`, `find_stock_peers` |
| Prices and news | `get_stock_price_history`, `get_company_news`, `get_stock_metrics` |
| Fundamentals | `compare_stocks`, `get_financial_history`, `get_quality_moat_metrics`, `get_revenue_breakdown` |
| Dividends, insiders and fund ownership | `get_dividend_history`, `get_insider_trades`, `get_stock_etf_holders` |
| Look through a mix of funds and stocks | `analyze_basket` |
| Coverage and optional datasets | `get_company_data_coverage`, `get_forward_estimates`, `get_earnings_call_transcript` |
| Company risk and dependencies | `get_company_risk`, `get_company_relationships`, `compare_company_exposures`, `screen_risk_board` |
| Corporate calendar | `get_corporate_calendar` |
| ETF discovery | `search_etfs`, `screen_etfs`, `get_etf_filter_options`, `get_etf_index_group`, `get_etf_fund` |
| ETF research | `get_etf_snapshot`, `get_etf_holdings`, `get_etf_timeseries`, `get_etf_exposures`, `get_etf_risk`, `compare_etfs`, `simulate_etf_cost` |
| Macro | `get_global_markets_overview`, `get_country_macro`, `get_macro_indicators`, `get_macro_history` |
| Bullrun valuation models | `get_valuation_model`, `screen_valuation_model` |
| Research Shortlist (sign-in) | `save_research_shortlist`, `list_research_shortlist` |
| Personal portfolios (sign-in) | `list_portfolios`, `get_portfolio_context`, `get_portfolio_analytics`, `get_capabilities` |
| Reviewable paper drafts (sign-in) | `create_portfolio_from_positions`, `create_portfolio_draft`, `create_position_draft` |

The consolidated tools preserve existing defaults and fetch extra analysis only when requested:

- `screen_stocks({action: "list_presets"})` lists transparent rules without running a screen. Pass a `preset` such as `profitable_value` to run it, or supply custom `rules`; do not combine preset and custom rule inputs.
- Custom `rules` cover 61 metrics: growth, margins, ROE and ROIC, debt, valuation multiples, free-cash-flow yield, price performance, volatility and the risk score. Money amounts are compared in US dollars, and every row names its currencies.
- `analyze_basket({holdings: [{ticker: "IWDA.L", weight: 70}, {ticker: "NVDA", weight: 30}]})` opens every fund and adds up the companies behind the mix, with sectors, countries, currencies, fees and how much could be opened. It needs no account and stores nothing.
- `get_global_markets_overview({sections: ["movers"]})` lists the stocks that rose and fell most in the last session, among companies above $10 billion and among all sizes, with unusual volume and sector averages.
- `get_stock_metrics` sets today's P/E against the company's own past in `peHistory`. Most US shares have daily figures since 2016, most others only since 2026; `since` and `days` say how much is stored.
- `compare_etfs` and `analyze_basket` accept a fund without its exchange ending, such as `VWCE`, when the symbol belongs to one fund.
- `compare_etfs({tickers: [...], include: ["overlap"]})` returns pairwise shared holdings, weighted overlap, snapshot dates and partial-coverage warnings. Other comparison modules can be requested alongside overlap.
- `get_portfolio_analytics({portfolioId, candidateTicker, includeLookThrough: true})` adds ETF/direct-holding duplicate exposure. It requires portfolio access and retains the selected `privacyMode`; ordinary analytics does not fetch holdings look-through.

### Migrating older clients

Version 0.10.0 merged three tools into their closest relative. The old names are no longer listed but still answer calls, so nothing needs to change right away:

| Old name | Now |
| --- | --- |
| `get_company_risk_history` | `get_company_risk` with `include: ["dials", "history"]` |
| `get_risk_movers` | `screen_risk_board` with `changedWithinDays` |
| `get_operating_kpis` | `get_revenue_breakdown`, which adds `operatingKpis` where any are stored |

Tools that filter now refuse an argument they do not have and name the ones they do, instead of running without it.

The four retired names remain available in the opt-in compatibility catalog at `https://mcp.bull-run.org/legacy/mcp`. OAuth clients that need a login challenge can use `https://mcp.bull-run.org/account/legacy/mcp`. Both retain the existing authentication rules. The modern endpoints omit these aliases:

| Legacy name | Modern call |
| --- | --- |
| `screen_stock_presets` | `screen_stocks` with `action: "list_presets"` or a named `preset` |
| `analyze_etf_overlap` | `compare_etfs` with `include: ["overlap"]` |
| `analyze_portfolio_fit` | `get_portfolio_analytics` with `candidateTicker` and `includeLookThrough: true` |
| `query_etfs` | `search_etfs`, `get_etf_snapshot`, `get_etf_holdings`, and `get_etf_timeseries`, according to the requested operation |

Reconnect after changing endpoints; modern and compatibility sessions cannot be shared. For local compatibility, run `node dist/stdio.js --legacy-tools`. Legacy responses retain their existing fields and units, including raw fractional ratios in `query_etfs`; modern ETF ratios use percentage points.

Read the returned coverage and dates. Stored prices are daily observations, not live stock quotes. Technical indicators and price returns use stored closes; an adjusted total-return series is not implied. Weekly/monthly bars are aggregated from daily data. News reads return cached articles and, except on the research endpoint, can request a bounded background refresh; an empty result is not proof that no news exists.

Consensus estimates use available revenue/EPS targets and EPS revisions; EBITDA, management guidance and revenue revisions are not supplied by this feed. Estimate reads can queue a free consensus refresh, and US transcript reads a bounded import of the latest two calls from the existing free source; the first cached response may be empty while that runs. The research endpoint (`/research/mcp`) queues nothing: its news, estimate and transcript reads return stored rows only, so every tool there is read-only. Non-US transcript coverage is not configured. Use `get_company_data_coverage` before relying on an optional dataset. Missing data is unknown. A risk band describes measured strain, and a model valuation gap describes relative pricing; neither is a price target or buy/sell recommendation.

The Zagreb Stock Exchange is the source and owner of the end-of-day prices Bullrun reads from it, and is not liable for their completeness or accuracy, or for any damage from their use. Only signed-in accounts that accepted the [terms for these prices](https://bull-run.org/terms#zagreb-prices) get them; other answers leave them out and say so.

The same UCITS fund can trade on several venues under different symbols. Resolve ISINs with `get_etf_fund` and treat those listings as one holding when evaluating overlap.

Shortlist access uses `read:shortlist` and `write:shortlist`. Reconnect the account endpoint to grant these scopes if you connected an older version. `save_research_shortlist` takes 1-20 exact stock or ETF listing tickers; confirmed saves and individual failures are returned separately.

Successful answers offer an optional contextual link to Bullrun's charts, screens, company networks or saved draft. Link descriptions identify settings that the app cannot reproduce. Opening a draft link never accepts it or changes holdings.

## Local stdio build

The remote endpoint is the simplest connection. To build the connector for local clients or directory inspection:

```sh
npm ci
npm run build
node dist/stdio.js
```

The stdio build reads public data from `https://bull-run.org` by default. Set `BULLRUN_API_BASE` to use another Bullrun API deployment. Anonymous stdio clients cannot read personal portfolios or create drafts.

## Release verification

```sh
npm test
npm run test:catalog
```

The public repository contains the MCP connector, not the application database or data services. The connector source, version and catalog are synchronized from the application repository's release process. [MIT license](LICENSE).
