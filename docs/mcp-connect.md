# Connect Bullrun to your AI assistant

1. Choose public research, or your Bullrun account for saved research and portfolios.
2. Copy the server URL into your assistant's custom MCP connection settings.
3. Enable Bullrun in a chat and ask a research question.

Use the **read-only research server** for all the public setups below.

```
https://mcp.bull-run.org/research/mcp
```

It speaks **Streamable HTTP** and exposes 40 tools. **Public research needs no API key or
Bullrun account.** For personal portfolios, saved research and drafts, connect to
**`https://mcp.bull-run.org/account/mcp`** in a supported client and authorize with Google.
It offers all 49 tools and initiates OAuth. Existing connections to
`https://mcp.bull-run.org/mcp` can still discover the full catalog, but anonymous callers
cannot use the nine account tools. Choose one connection per client.

The [MCP product page](https://bull-run.org/mcp) explains the workflows and endpoint choices.

Find the existing listings on [Glama](https://glama.ai/mcp/connectors/org.bull-run/bullrun),
[mcprush Bullrun](https://mcprush.com/bull-run/bullrun-mcp) and
[mcprush Bullrun Research](https://mcprush.com/bull-run/bullrun-research-mcp).
Bullrun Research on the marketplace has separate plans and installation quotas.
For Claude, use the
[existing directory listing](https://claude.ai/directory/11ba8b53-a2ec-4029-87d6-030719898503)
or the [setup guide](https://bull-run.org/connect-claude).

<details>
<summary>Usage limits</summary>

The hosted service is free for everyone and includes **500 successful MCP tool calls per
rolling 24 hours** per account or anonymous network across the official public, research
and OAuth endpoints. Each successful call counts once, regardless of how much data it
loads. Failed calls use no allowance. Signing in enables personal tools and gives you an
individual allowance. Donations do not increase the limit. Allowances refill automatically as
earlier calls leave the rolling window. Temporary capacity limits and tool pacing may ask you
to wait; follow the retry guidance in the reply. MCP allowances are separate from website
and marketplace policies, which are unchanged.

</details>

<details>
<summary>Prices from the Zagreb Stock Exchange</summary>

The Zagreb Stock Exchange is the source and owner of the end-of-day prices Bullrun reads from
it. It is not liable for their completeness or accuracy, or for any damage from their use. The
MCP server gives them only to signed-in accounts that accepted the
[terms for these prices](https://bull-run.org/terms#zagreb-prices): personal, non-commercial
use, no resale or redistribution, no database or other product built from them, and the
Exchange named as source and owner. Connect the account endpoint and accept them once on that
page. Until then an answer leaves these prices out and says so; with them, it carries the
credit above.

</details>

> No JSON editing required for Claude — add the remote URL in the connector settings. The configs
> below are for clients that connect via a file.

## Protocol compatibility and response size

Bullrun 0.10.2 supports the current MCP 2026-07-28 protocol and older clients that use
an `initialize` handshake, over the same server URLs. Existing authentication and
tool access do not change. Reconnect if your assistant keeps an older cached catalog.

Financial history starts with five fiscal years of annual statements and a growth
summary. Ask for quarterly statements, both period types or up to 15 fiscal years
when needed; pass `periodType` and `years` explicitly in a tool call.

## What you can do once connected

- **Find the right company** by name, native ticker or ISIN (`search_stocks`), inspect
  transparent stock-screen presets (`screen_stocks` with `action=list_presets`), and discover peers with their
  selection criteria (`find_stock_peers`).
- **Inspect price history and technicals** (`get_stock_price_history`) using stored daily
  bars, optionally aggregated weekly/monthly. **Read company news** (`get_company_news`)
  with publication dates and freshness. The research endpoint reads stored data only.
  A daily bar is its date, prices and volume; `includeReturns: true` adds each day's change
  and drawdown. Forward estimates come from the newest snapshot; `history: true` adds the older ones.

- **Screen the global universe** — filter by sector / industry / country / market cap, sort by
  P/E, dividend yield, revenue or revenue growth (`screen_stocks`).
- **Pull a full company snapshot** — identity (ISIN/LEI/CIK), latest price, valuation,
  financials and a description for one ticker (`get_stock_metrics`), or 1–15 years of history
  (`get_financial_history`), quality/moat & capital-allocation metrics (`get_quality_moat_metrics`),
  revenue breakdowns and available forward revenue/EPS estimates. Stored US transcripts
  can be missing. Operating KPI observations and non-US transcripts
  remain limited; check `get_company_data_coverage` before promising these datasets.
- **Read Bullrun's valuation model** — the gap between the P/E (or price/sales) a stock's
  fundamentals typically command and what it trades at, the implied model-typical P/E, and a
  relative 1-year forecast signal, for any ticker (`get_valuation_model`) or ranked across the
  universe from either end (`screen_valuation_model`).
- **Assess company risk and relationships** — a 0-100 composite risk score and six mechanism
  dials (market expectation, operating pressure, cash conversion, leverage, competitive
  position, concentration), filing risk factors and supplier concentration
  (`get_company_risk`); named competitors, suppliers, customers and partners with verified
  evidence and quantified dependence (`get_company_relationships`); the universe ranked by any
  dial (`screen_risk_board`) and this week's band changes (the same tool with `changedWithinDays`).
- **Follow global markets and macro** — indices, policy rates, 10Y yields, FX, commodities, the
  economic calendar and news in one call (`get_global_markets_overview`); a country's macro
  stress score and its inputs (`get_country_macro`); countries ranked on GDP growth, inflation,
  debt, unemployment, housing, credit or confidence (`get_macro_indicators`); and decades of
  history for any of those series (`get_macro_history`).
- **Research ETFs and UCITS funds** — screen the whole fund universe on cost, size, yield,
  returns, volatility, liquidity and concentration, or by what a fund *holds*
  (`screen_etfs`); find the cheapest fund tracking an index with venue duplicates collapsed
  (`get_etf_index_group`); resolve an ISIN to the fund and every exchange it trades on
  (`get_etf_fund`); then drill into holdings, exposures, risk, overlap and cost scenarios
  (`get_etf_snapshot`, `get_etf_holdings`, `get_etf_exposures`, `get_etf_risk`,
  `compare_etfs` with optional `include: ["overlap"]`, `simulate_etf_cost`).
- **Analyze your real holdings** — list your portfolios, get a deep per-portfolio snapshot and
  risk/factor analytics (`list_portfolios`, `get_portfolio_context`, `get_portfolio_analytics`).
  Pass `candidateTicker` and `includeLookThrough=true` to add direct/ETF-contained duplicate-underlying analysis with separate coverage. *Requires sign-in.*
- **Draft new ideas safely** — generate a reviewable paper-portfolio or position draft from a
  plain-English brief (`create_portfolio_draft`, `create_position_draft`). **Draft-only:** these
  never change a live position — they save a pending draft you accept (or discard) in the
  Bullrun GUI. *Requires a connected free Bullrun account and draft-write permission; usage limits apply.*
- **Keep a research queue** — explicitly save exact stock/ETF tickers with
  `save_research_shortlist`, then read them with `list_research_shortlist`. These use
  `write:shortlist` / `read:shortlist`; reconnect if an older grant lacks those scopes.
  Saving a shortlist does not schedule monitoring, send email or create a portfolio.

## Version 0.8 compatibility

The modern catalog contains 49 tools. Older clients can reconnect to
`https://mcp.bull-run.org/legacy/mcp` to retain `query_etfs`,
`screen_stock_presets`, `analyze_etf_overlap`, and `analyze_portfolio_fit`.
Use `https://mcp.bull-run.org/account/legacy/mcp` when an OAuth login challenge
is required. Authentication rules and legacy response units are retained;
modern and compatibility sessions cannot be shared. Local stdio clients can
select the same compatibility catalog with `node dist/stdio.js --legacy-tools`.

For modern calls, use named presets on `screen_stocks`, the optional overlap
module on `compare_etfs`, and `includeLookThrough=true` on
`get_portfolio_analytics`. Use the focused ETF search, snapshot, holdings and
timeseries tools in place of `query_etfs`.

## Claude (claude.ai web, Desktop, mobile)

Claude supports custom remote connectors on Free, Pro, Max, Team and Enterprise;
Free is limited to one custom connector. Organization controls may apply.
See [Claude's current setup guide](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp).

1. Open **Customize → Connectors → Add custom connector** (the location can vary by client).
2. Name it `Bullrun`. For anonymous research paste `https://mcp.bull-run.org/research/mcp`;
   for portfolios and saving paste `https://mcp.bull-run.org/account/mcp`.
3. Review the detected authentication settings. The account endpoint opens Bullrun sign-in
   and authorization; anonymous research does not require that step.
4. In a chat, open the tools menu to confirm the Bullrun tools are available.

## ChatGPT on the web

1. Open [Plugins](https://chatgpt.com/plugins) and select **+ → Add custom MCP server**.
   If unavailable, check [account and workspace permissions](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt)
   with your admin.
2. Name the connection Bullrun, enter `https://mcp.bull-run.org/research/mcp` and choose
   **No authentication**. For portfolios and saved research enter
   `https://mcp.bull-run.org/account/mcp` instead, choose **OAuth** and sign in with Google.
3. Review the warning. If you agree, choose **Create as a plugin**. Review the discovered tools,
   then select Bullrun in a conversation.

## OpenAI Codex

In the desktop app, open **Settings → MCP servers → Add server**. Name it `bullrun`, choose
**Streamable HTTP**, paste `https://mcp.bull-run.org/research/mcp`, save and restart.
Use `/mcp` to check the connection.

Alternatively, set it up with the [Codex CLI](https://developers.openai.com/codex/mcp).

```bash
codex mcp add bullrun --url https://mcp.bull-run.org/research/mcp
codex mcp list
```

## Google Gemini

[Google currently requires](https://support.google.com/gemini/answer/17209137?hl=en)
English, US location, age 18 or over, a personal Google Account and History enabled.
Work and school accounts are ineligible.

1. On a computer, open [Connected Apps](https://gemini.google.com/apps) in Gemini settings.
2. Under **Custom apps**, enter `https://mcp.bull-run.org/research/mcp` and select **Next**.
3. Complete setup, then type `@` and select Bullrun in Gemini on the web or mobile.

## Claude Code (CLI)

```bash
claude mcp add --transport http bullrun https://mcp.bull-run.org/research/mcp
```

For portfolios and saved research, add the account endpoint instead:

```bash
claude mcp add --transport http bullrun https://mcp.bull-run.org/account/mcp
```

Then run `/mcp` inside Claude Code and choose **Authenticate** next to `bullrun`.
If the public endpoint is already configured, replace that configuration using the client's
server-management controls rather than adding two copies of the same tool catalog.

## Cursor / Grok Build

Cursor is now called Grok Build. Its link format and configuration files are unchanged.

One-click: use **Add to Cursor / Grok Build** on [bull-run.org/mcp](https://bull-run.org/mcp), or paste this into your browser:

```
cursor://anysphere.cursor-deeplink/mcp/install?name=bullrun&config=eyJ1cmwiOiJodHRwczovL21jcC5idWxsLXJ1bi5vcmcvcmVzZWFyY2gvbWNwIn0%3D
```

Or edit `~/.cursor/mcp.json` (global) or `.cursor/mcp.json` (per-project):

```json
{
  "mcpServers": {
    "bullrun": {
      "url": "https://mcp.bull-run.org/research/mcp"
    }
  }
}
```

This configuration is anonymous. Portfolios and saved research are not available here yet,
because the account endpoint does not accept sign-in from Cursor / Grok Build.

## VS Code (Copilot agent mode)

One-click: use **Add to VS Code** on [bull-run.org/mcp](https://bull-run.org/mcp), or paste this into your browser:

```
vscode:mcp/install?%7B%22name%22%3A%22bullrun%22%2C%22type%22%3A%22http%22%2C%22url%22%3A%22https%3A%2F%2Fmcp.bull-run.org%2Fresearch%2Fmcp%22%7D
```

Or add `.vscode/mcp.json` to your workspace (or use the global config):

```json
{
  "servers": {
    "bullrun": {
      "type": "http",
      "url": "https://mcp.bull-run.org/research/mcp"
    }
  }
}
```

The public URL above is anonymous. Replace it with
`https://mcp.bull-run.org/account/mcp` when you want VS Code to prompt for account authorization.

Then start a new chat and choose **Agent** below the text box. In **Ask** mode Copilot gets none of
Bullrun's tools and answers that it cannot reach your account.

To connect another Google account, run **Authentication: Remove Dynamic Authentication Providers** from
the command palette first. Uninstalling Bullrun or updating VS Code keeps the old sign-in.

## Other MCP clients

Add a remote server called Bullrun, choose **Streamable HTTP**, enter
`https://mcp.bull-run.org/research/mcp` and select no authentication. Leave credentials
and custom headers empty. Connect, refresh the tools and check for `search_stocks`.
Try asking Bullrun to find Nestlé's Swiss listing and show the date of its last stored close.

## MCP Inspector (to explore the tools)

```bash
npx -y @modelcontextprotocol/inspector
```

Choose **Streamable HTTP**, enter `https://mcp.bull-run.org/research/mcp` and select **Connect**.
For account authorization use `https://mcp.bull-run.org/account/mcp` instead.

## Useful starting prompts

These named MCP prompts are available on the full catalog. For the research-only connection,
ask the equivalent public research question in your own words.

- `find_ml_candidates`: discover a small list from stored ML scores, then compare fundamentals,
  quality and measured risk. Valuation gaps are descriptive context; forecast ranks are not price targets.
- `compare_ucits_costs`: resolve an index, compare distinct funds' costs and available holdings overlap.
- `research_shortlist_briefing`: review up to five saved entries with stored dates and optional company news.

These workflows reuse existing data. They do not save, schedule or create a portfolio unless
the user explicitly requests the corresponding action.

## Privacy & data

Bullrun's MCP server is a thin proxy with no database of its own. Read tools return market data
and your own portfolios; the per-user read tools accept a `privacyMode` (`full` by default, or
`weights_only` to hide absolute money and return only relative figures). Draft tools never
mutate live holdings. See the privacy policy at <https://bull-run.org/privacy>.
