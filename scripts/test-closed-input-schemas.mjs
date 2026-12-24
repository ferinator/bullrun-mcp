import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { closeInputObjects, createMcpServer } from "../dist/mcpServer.js";

/** Paths of plain objects (type object, some properties, no additionalProperties) left open. */
function openObjects(schema, path = "$") {
  if (Array.isArray(schema)) return schema.flatMap((item, i) => openObjects(item, `${path}[${i}]`));
  if (!schema || typeof schema !== "object") return [];
  const found = [];
  const hasProperties = schema.properties && Object.keys(schema.properties).length > 0;
  if (schema.type === "object" && hasProperties && schema.additionalProperties === undefined) found.push(path);
  for (const [key, value] of Object.entries(schema)) {
    if (["default", "const", "enum", "examples"].includes(key)) continue;
    found.push(...openObjects(value, `${path}.${key}`));
  }
  return found;
}

async function listTools(options) {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const server = createMcpServer(options);
  const client = new Client({ name: "closed-input-schemas", version: "1.0.0" });
  await server.connect(serverSide);
  await client.connect(clientSide);
  try {
    return (await client.listTools()).tools;
  } finally {
    await client.close();
    await server.close();
  }
}

test("session-path tools/list advertises closed input objects in every catalog", async () => {
  for (const options of [{}, { legacyTools: true }, { researchOnly: true }, { marketplace: true }]) {
    const tools = await listTools(options);
    assert.ok(tools.length > 30, `catalog ${JSON.stringify(options)} lists ${tools.length} tools`);
    const open = tools.flatMap(tool => openObjects(tool.inputSchema).map(path => `${tool.name} ${path}`));
    assert.deepEqual(open, [], `open input objects in catalog ${JSON.stringify(options)}`);
    const closedTop = tools.filter(tool => tool.inputSchema.additionalProperties === false).length;
    const withInputs = tools.filter(tool => Object.keys(tool.inputSchema.properties ?? {}).length > 0).length;
    assert.equal(closedTop, withInputs, "every tool that takes inputs closes its top-level object");
  }
});

test("tools without inputs stay open as before, and listing twice gives the same schemas", async () => {
  const first = await listTools({});
  const second = await listTools({});
  assert.deepEqual(second, first);
  const empty = first.filter(tool => Object.keys(tool.inputSchema.properties ?? {}).length === 0);
  assert.ok(empty.length > 0, "the catalog has tools without inputs");
  for (const tool of empty) {
    assert.equal(tool.inputSchema.type, "object", tool.name);
    assert.equal(tool.inputSchema.additionalProperties, undefined, `${tool.name} stays open`);
  }
});

test("closeInputObjects closes plain objects only and never mutates its input", () => {
  const input = {
    type: "object",
    properties: {
      nested: { type: "object", properties: { a: { type: "string" } } },
      record: { type: "object", propertyNames: { type: "string" }, additionalProperties: { type: "object", properties: { b: { type: "number" } } } },
      loose: { type: "object", properties: { c: { type: "string" } }, additionalProperties: {} },
      list: { type: "array", items: { type: "object", properties: { d: { type: "string" } } } },
      either: { anyOf: [{ type: "object", properties: { e: { type: "string" } } }, { type: "null" }] },
      default: { type: "object", properties: { f: { type: "string" } } },
      withDefault: { type: "object", properties: { g: { type: "string" } }, default: { type: "object" } },
      empty: { type: "object", properties: {} },
    },
  };
  const before = JSON.stringify(input);
  const out = closeInputObjects(input);
  assert.equal(JSON.stringify(input), before, "input untouched");
  const p = out.properties;
  assert.equal(out.additionalProperties, false);
  assert.equal(p.nested.additionalProperties, false);
  assert.deepEqual(p.record.additionalProperties, { type: "object", properties: { b: { type: "number" } }, additionalProperties: false });
  assert.deepEqual(p.loose.additionalProperties, {});
  assert.equal(p.list.items.additionalProperties, false);
  assert.equal(p.either.anyOf[0].additionalProperties, false);
  assert.equal(p.default.additionalProperties, false, "a property named default is still a schema");
  assert.deepEqual(p.withDefault.default, { type: "object" }, "default values are data");
  assert.equal(p.empty.additionalProperties, false, "a nested empty object is closed");
  assert.deepEqual(closeInputObjects({ type: "object", properties: {} }), { type: "object", properties: {} }, "top-level placeholder stays open");
});
