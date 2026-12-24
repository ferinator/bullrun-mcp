import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer, MAX_INSTRUCTIONS } from "../dist/mcpServer.js";
import { MERGED_TOOLS } from "../dist/tools/mergedTools.js";

async function connect(options) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const server = createMcpServer(options);
  const client = new Client({ name: "instructions-test", version: "1" });
  await server.connect(b);
  await client.connect(a);
  return { client, close: async () => { await client.close(); await server.close(); } };
}

test("instructions fit what Claude Code reads and name only tools the client can see", async () => {
  for (const options of [{}, { researchOnly: true }, { marketplace: true }]) {
    const { client, close } = await connect(options);
    try {
      const text = client.getInstructions();
      assert.ok(text.length <= MAX_INSTRUCTIONS, `${JSON.stringify(options)}: ${text.length} characters`);
      const names = new Set((await client.listTools()).tools.map(tool => tool.name));
      for (const [name] of text.matchAll(/\b(?:get|list|search|screen|compare|find|create|save|analyze)_[a-z_]+/g)) {
        assert.ok(names.has(name), `${JSON.stringify(options)} names ${name}, which it does not list`);
      }
      if (options.marketplace) assert.doesNotMatch(text, /500 successful/);
      else assert.match(text, /500 successful tool calls per rolling 24 hours/);
    } finally { await close(); }
  }
});

test("merged tools are not listed but still answer, and their successors are listed", async () => {
  const { client, close } = await connect({ researchOnly: true });
  try {
    const names = (await client.listTools()).tools.map(tool => tool.name);
    for (const [old, successor] of Object.entries(MERGED_TOOLS)) {
      assert.equal(names.includes(old), false, old);
      assert.ok(names.includes(successor), successor);
      const answer = await client.callTool({ name: old, arguments: { ticker: "" } });
      assert.doesNotMatch(answer.content[0].text, /not found|unknown tool/i, old);
    }
  } finally { await close(); }
});
