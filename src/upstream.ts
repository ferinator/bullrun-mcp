/**
 * A release restarts the API for about half a minute. Until 2026-12-25 every question an assistant
 * asked in that time failed at once with "could not confirm your research allowance".
 *
 * A connection that is refused, or a host without an address, never carried the request, so any
 * request can be sent again until the API answers. A connection that broke off may have carried it:
 * only reads are repeated then.
 */
const RESTART_PATIENCE_MS = Number(process.env.BULLRUN_API_RESTART_PATIENCE_MS ?? 40_000);

const NEVER_SENT = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH"]);
const BROKEN_OFF = new Set(["ECONNRESET", "UND_ERR_SOCKET", "EPIPE"]);

function code(error: unknown): string {
  const cause = error instanceof Error ? error.cause as { code?: unknown } | undefined : undefined;
  return typeof cause?.code === "string" ? cause.code : "";
}

/** fetch, repeated while the API restarts. {@code init} is called for each attempt: a timeout and a signature age. */
export async function fetchWhenUp(url: URL, init: () => RequestInit, patienceMs = RESTART_PATIENCE_MS): Promise<Response> {
  const giveUpAt = Date.now() + patienceMs;
  for (let pause = 250; ; pause = Math.min(pause * 2, 2_000)) {
    const request = init();
    try {
      return await fetch(url, request);
    } catch (error) {
      const again = NEVER_SENT.has(code(error)) || (request.method ?? "GET") === "GET" && BROKEN_OFF.has(code(error));
      if (!again || Date.now() + pause > giveUpAt) throw error;
      await new Promise(resolve => setTimeout(resolve, pause));
    }
  }
}
