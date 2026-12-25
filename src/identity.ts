import { config } from "./bullrun.js";
import { SERVER_VERSION } from "./version.js";

/** How to connect, for a person. */
export const SETUP_PAGE = "https://bull-run.org/mcp";
export const LOGO_FILE = "https://bull-run.org/bullrun-icon.png";
/** VS Code drops a logo from any host but the server's own, so the server forwards to the file. */
export const LOGO_PATH = "/icon.png";

/** What an app shows for this server. The description repeats server.json; a test compares them. */
export const SERVER_IDENTITY = {
  name: "bullrun-mcp",
  title: "Bullrun",
  version: SERVER_VERSION,
  description: "Stock market data, stock analysis, stock screener, dividends and ETF comparison. Free, no sign-up.",
  websiteUrl: SETUP_PAGE,
  icons: [{ src: config.publicUrl + LOGO_PATH, mimeType: "image/png", sizes: ["384x384"] }],
};
