// While the API restarts, a question waits for it instead of failing.
import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";

process.env.BULLRUN_API_RESTART_PATIENCE_MS = "4000";
const { fetchWhenUp } = await import("../dist/upstream.js");

const listen = (handler, port = 0) => new Promise((resolve, reject) => {
  const server = http.createServer(handler);
  server.on("error", reject);
  server.listen(port, "127.0.0.1", () => resolve(server));
});
const close = server => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); };
const freePort = async () => { const server = await listen(() => {}), { port } = server.address(); await close(server); return port; };

test("a refused connection is repeated until the API is back, whatever the request", async () => {
  for (const method of ["GET", "POST"]) {
    const port = await freePort();
    let attempts = 0, received = 0;
    const answer = fetchWhenUp(new URL(`http://127.0.0.1:${port}/api/x`), () => { attempts++; return { method, ...(method === "POST" ? { body: "{}" } : {}) }; });
    await new Promise(resolve => setTimeout(resolve, 700));
    const server = await listen((req, res) => { received++; res.end("back"); }, port);
    assert.equal(await (await answer).text(), "back");
    assert.equal(received, 1, "the API sees the request once");
    assert.ok(attempts >= 3, `${attempts} attempts, each with a fresh timeout and signature`);
    await close(server);
  }
});

test("it gives up when the API stays away, and at once without patience", async () => {
  const url = new URL(`http://127.0.0.1:${await freePort()}/`);
  const started = Date.now();
  await assert.rejects(fetchWhenUp(url, () => ({}), 600), /fetch failed/);
  assert.ok(Date.now() - started < 3000);
  let attempts = 0;
  await assert.rejects(fetchWhenUp(url, () => { attempts++; return {}; }, 0));
  assert.equal(attempts, 1);
});

test("a connection that broke off is repeated for a read, never for a write", async () => {
  let received = 0;
  const server = await listen((req, res) => { if (++received === 1) req.socket.destroy(); else res.end("second"); });
  const url = new URL(`http://127.0.0.1:${server.address().port}/`);
  assert.equal(await (await fetchWhenUp(url, () => ({}))).text(), "second");
  received = 0;
  await assert.rejects(fetchWhenUp(url, () => ({ method: "POST", body: "{}" })), /fetch failed/);
  assert.equal(received, 1, "a write may have been done, so it is not sent again");
  await close(server);
});

test("an error answer and a timeout are answers, not a restart", async () => {
  let received = 0;
  const server = await listen((req, res) => { received++; if (req.url === "/slow") return; res.writeHead(503); res.end(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await fetchWhenUp(new URL(`${base}/busy`), () => ({}))).status, 503);
  await assert.rejects(fetchWhenUp(new URL(`${base}/slow`), () => ({ signal: AbortSignal.timeout(200) })), { name: "TimeoutError" });
  assert.equal(received, 2);
  await close(server);
});
