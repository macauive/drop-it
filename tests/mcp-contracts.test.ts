import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer, prepareWidget } from "../server/mcp.js";
import type { Library } from "../server/library.js";
import type { Config } from "../server/config.js";
import { AppError } from "../server/errors.js";
import { mcpOutputSchemas, mcpErrorSchema } from "../shared/mcp-results.js";

const owner = randomUUID(),
  id = randomUUID(),
  sourceId = randomUUID(),
  attachmentId = randomUUID();
const item = {
  id,
  sourceId,
  title: "Synthetic contract sample",
  summary: "Reviewed summary",
  category: "Projects",
  isSaved: false,
  trashedAt: null,
  deleteAfter: null,
  tags: ["test"],
  notes: "Synthetic notes",
  revision: 1,
  createdAt: new Date("2026-10-01T00:00:00.000Z"),
  updatedAt: new Date("2026-10-01T00:00:00.000Z"),
  sourceUrl: "",
  hasImage: false,
  reviewedTranscription: null,
  transcriptionUpdatedAt: null,
  transcriptionProvenance: "original",
};
const source = {
  id: sourceId,
  originalText: "Synthetic original",
  url: "",
  attachmentId,
  createdAt: new Date("2026-10-01T00:00:00.000Z"),
  hasImage: false,
  hasFile: true,
  filename: "synthetic.txt",
  mime: "text/plain",
};
const draft = {
  title: "Synthetic draft",
  summary: "Draft summary",
  category: "Projects",
  tags: [],
  extractedText: "Synthetic original",
  sourceUrl: "",
};
const fixture = () => ({
  search: async () => ({
    items: [item],
    total: 1,
    counts: { "All drops": 1, Saved: 0, Trash: 0 },
    categories: ["Projects"],
    aiAvailable: true,
    aiSearchEnabled: false,
    mode: "keyword",
  }),
  get: async () => ({ item, source }),
  file: async () => ({
    bytes: Buffer.from("Synthetic original"),
    mime: "text/plain",
    filename: "synthetic.txt",
  }),
  save: async () => ({ item, source, replayed: false }),
  update: async () => ({ item, source }),
  delete: async () => ({ trashed: true }),
  restore: async () => ({ item, source }),
  draft: async () => ({ draft }),
  upload: async () => ({ attachmentId, originalText: "Synthetic original" }),
  profile: async (resolvedOwner: string) => ({
    id: resolvedOwner,
    username: "synthetic-reviewer",
  }),
});
async function connect(
  library = fixture(),
  scopes = ["library:read", "library:write"],
  html = "<html>synthetic</html>",
) {
  const server = createMcpServer(
    library as unknown as Library,
    {
      origin: "https://synthetic.example.test",
      local: false,
    } as Config,
    prepareWidget(html),
    owner,
    scopes,
  );
  const client = new Client({ name: "contract-test", version: "1" });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await server.connect(st);
  await client.connect(ct);
  return {
    client,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

test("MCP rejects oversized arrays and object members before schema validation or scope dispatch", { timeout: 5000 }, async () => {
  const lib = fixture();
  let saves = 0;
  lib.save = async () => { saves++; throw new Error("Must not save"); };
  const { client, close } = await connect(lib, []);
  try {
    const base = { requestId: randomUUID(), title: "Synthetic", source: { originalText: "Synthetic" } };
    for (const arguments_ of [
      { ...base, tags: Array(24000).fill("a") },
      { ...base, source: Object.fromEntries(Array.from({ length: 12000 }, (_, i) => [String(i), 1])) },
    ]) {
      const result = await client.callTool({ name: "save_drop", arguments: arguments_ });
      assert.equal(result.isError, true);
      assert.match(JSON.stringify(result.content), /10000/);
      assert.ok(JSON.stringify(result).length < 2000);
    }
    const malformed = await client.callTool({ name: "save_drop", arguments: { ...base, tags: Array(13).fill("a") } });
    assert.equal(malformed.isError, true);
    assert.match(JSON.stringify(malformed.content), /validation/i);
    const denied = await client.callTool({ name: "save_drop", arguments: base });
    assert.equal(denied.isError, true);
    assert.ok(denied._meta?.["mcp/www_authenticate"]);
    assert.equal(saves, 0);
  } finally { await close(); }
});

test("all nine MCP tools publish strict success and error alternatives and only useful results attach widgets", async () => {
  const { client, close } = await connect();
  try {
    const { tools } = await client.listTools();
    assert.equal(tools.length, 9);
    for (const tool of tools) {
      const success = mcpOutputSchemas[tool.name as keyof typeof mcpOutputSchemas];
      const expected = z.toJSONSchema(z.union([success, mcpErrorSchema]), {
        target: "draft-7",
      });
      assert.deepEqual(tool.outputSchema, { type: "object", ...expected }, tool.name);
      assert.equal(
        Boolean(tool._meta?.ui),
        !["upload_source", "get_profile"].includes(tool.name),
        tool.name,
      );
    }
    const profile = tools.find((tool) => tool.name === "get_profile")!;
    assert.equal(profile._meta?.["openai/profile"], true);
  } finally {
    await close();
  }
});

test("search advertises indexing work while retaining library:read access", async () => {
  const { client, close } = await connect(fixture(), ["library:read"]);
  try {
    const { tools } = await client.listTools();
    const search = tools.find((tool) => tool.name === "search_drops");
    assert.ok(search);
    assert.deepEqual(search.annotations, {
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: true,
      idempotentHint: false,
    });
    assert.deepEqual(search._meta?.securitySchemes, [
      { type: "oauth2", scopes: ["library:read"] },
    ]);
    assert.match(search.description ?? "", /queue background indexing/i);
    for (const mode of ["keyword", "hybrid", "semantic"]) {
      const result = await client.callTool({
        name: "search_drops",
        arguments: { query: "sample", mode },
      });
      assert.notEqual(result.isError, true, mode);
      const page = mcpOutputSchemas.search_drops.parse(result.structuredContent);
      assert.equal(page.total, 1);
    }
  } finally {
    await close();
  }
});

test("search cannot start indexing without library:read access", async (t) => {
  const lib = fixture();
  const search = t.mock.method(lib, "search");
  const { client, close } = await connect(lib, ["library:write"]);
  try {
    const result = await client.callTool({
      name: "search_drops",
      arguments: { query: "sample", mode: "hybrid" },
    });
    assert.equal(result.isError, true);
    assert.ok(result._meta?.["mcp/www_authenticate"]);
    assert.equal(search.mock.callCount(), 0);
  } finally {
    await close();
  }
});

test("successful tool results validate, serialize DB timestamps and keep source bytes out of model context", async (t) => {
  const { client, close } = await connect();
  t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response("Synthetic original", {
        headers: { "content-type": "text/plain", "content-length": "18" },
      }),
  );
  try {
    await client.listTools();
    const calls = [
      {
        name: "search_drops",
        arguments: {
          query: "synthetic",
          view: "Saved",
          category: "Projects",
          limit: 10,
        },
      },
      {
        name: "draft_drop",
        arguments: { source: { originalText: "Synthetic original" } },
      },
      { name: "get_drop", arguments: { id } },
      {
        name: "save_drop",
        arguments: {
          requestId: randomUUID(),
          title: "Synthetic",
          source: { originalText: "Synthetic original" },
        },
      },
      {
        name: "update_drop",
        arguments: { id, revision: 1, notes: "Synthetic notes" },
      },
      { name: "wipe_drop", arguments: { id, revision: 1 } },
      { name: "restore_drop", arguments: { id, revision: 1 } },
      {
        name: "upload_source",
        arguments: {
          file: {
            download_url: "https://files.oaiusercontent.com/synthetic.txt",
            file_id: "synthetic",
            file_name: "synthetic.txt",
            mime_type: "text/plain",
          },
        },
      },
      { name: "get_profile", arguments: {} },
    ] as const;
    for (const call of calls) {
      const result = await client.callTool(call);
      assert.notEqual(
        result.isError,
        true,
        `${call.name}: ${JSON.stringify(result.structuredContent)}`,
      );
      assert.equal(
        mcpOutputSchemas[call.name].safeParse(result.structuredContent).success,
        true,
        call.name,
      );
      assert.equal(
        JSON.stringify(result.structuredContent).includes(
          "data:text/plain;base64",
        ),
        false,
      );
      if (call.name === "get_drop") {
        assert.equal(
          result._meta?.fileData,undefined);
        const download=await client.callTool({...call,arguments:{...call.arguments,includeFile:true}});
        assert.equal(download._meta?.fileData,
          `data:text/plain;base64,${Buffer.from("Synthetic original").toString("base64")}`,
        );
        assert.equal(
          mcpOutputSchemas.get_drop.parse(result.structuredContent).item
            .createdAt,
          "2026-10-01T00:00:00.000Z",
        );
      }
      if (call.name === "search_drops")
        assert.deepEqual(result._meta?.dropIt, {
          tool: "search_drops",
          input: { ...call.arguments, mode: "hybrid", offset: 0 },
        });
      if (call.name === "get_profile")
        assert.deepEqual(result.structuredContent, {
          id: owner,
          nickname: "synthetic-reviewer",
        });
    }
  } finally {
    await close();
  }
});

test("MCP output validation rejects unexpected database fields without leaking them", async () => {
  const lib = fixture();
  lib.get = async () => ({
    item: { ...item, unexpected: "sensitive unexpected field" },
    source,
  });
  const { client, close } = await connect(lib);
  try {
    await client.listTools();
    const result = await client.callTool({
      name: "get_drop",
      arguments: { id },
    });
    assert.equal(result.isError, true);
    assert.equal(
      mcpErrorSchema.parse(result.structuredContent).code,
      "INVALID_RESPONSE",
    );
    assert.equal(
      JSON.stringify(result).includes("sensitive unexpected field"),
      false,
    );
  } finally {
    await close();
  }
});

test("MCP errors preserve only safe duplicate details and scope failures never call profile lookup", async () => {
  const lib = fixture();
  lib.save = async () => {
    throw new AppError(
      409,
      "DUPLICATE",
      "This source is already in your library.",
      {
        items: [{ id, title: "Synthetic duplicate" }],
        internal: "must not leak",
      },
    );
  };
  const full = await connect(lib);
  try {
    await full.client.listTools();
    const result = await full.client.callTool({
      name: "save_drop",
      arguments: {
        requestId: randomUUID(),
        title: "Synthetic",
        source: { originalText: "Synthetic" },
      },
    });
    assert.equal(result.isError, true);
    assert.deepEqual(result.structuredContent, {
      error: "This source is already in your library.",
      code: "DUPLICATE",
      items: [{ id, title: "Synthetic duplicate" }],
    });
  } finally {
    await full.close();
  }
  lib.profile = async () => {
    throw new Error("Must not read profile without read scope");
  };
  const denied = await connect(lib, ["library:write"]);
  try {
    const result = await denied.client.callTool({
      name: "get_profile",
      arguments: {},
    });
    assert.equal(result.isError, true);
    assert.ok(result._meta?.["mcp/www_authenticate"]);
  } finally {
    await denied.close();
  }
});

test("all rendering tools share one build URI and legacy addresses retain the same sandbox", async () => {
  const { client, close } = await connect(fixture(), ["library:read"]);
  try {
    const { tools } = await client.listTools();
    const widget = prepareWidget("<html>synthetic</html>");
    assert.match(widget.uri, /^ui:\/\/drop-it\/library-[a-f0-9]{24}\.html$/);
    for (const tool of tools) {
      const renders = !["upload_source", "get_profile"].includes(tool.name);
      assert.deepEqual(
        tool._meta?.ui,
        renders ? { resourceUri: widget.uri } : undefined,
        tool.name,
      );
    }
    const { resources } = await client.listResources();
    assert.equal(resources.filter((r) => r.uri === widget.uri).length, 1);
    const current = (await client.readResource({ uri: widget.uri })).contents[0];
    assert.equal(current.mimeType, "text/html;profile=mcp-app");
    assert.ok("text" in current);
    assert.equal(current.text, widget.html);
    assert.deepEqual(current._meta?.ui, {
      prefersBorder: true,
      domain: "https://synthetic.example.test",
      csp: { connectDomains: [], resourceDomains: [] },
    });
    for (const version of ["6", "7", "7.1", "7.2", "7.3", "8"]) {
      const uri = `ui://drop-it/library-v${version}.html`;
      const { contents } = await client.readResource({ uri });
      assert.deepEqual(contents, [{ ...current, uri }]);
    }
  } finally {
    await close();
  }
});

test("a warm widget cache loads changed assets and old descriptors can still read the current build", async () => {
  const cache = new Map<string, string>();
  const original = "<style>body{color:blue}</style><script>start()</script>";
  let previous = "";
  for (const html of [
    original,
    original,
    original.replace("blue", "red"),
    original,
    original.replace("start", "run"),
    original + "<main></main>",
  ]) {
    const { client, close } = await connect(fixture(), ["library:read"], html);
    try {
      const { tools } = await client.listTools();
      const search = tools.find((tool) => tool.name === "search_drops");
      const { resourceUri } = z
        .object({ resourceUri: z.string() })
        .parse(search?._meta?.ui);
      if (!cache.has(resourceUri)) {
        const { contents } = await client.readResource({ uri: resourceUri });
        assert.ok("text" in contents[0]);
        cache.set(resourceUri, contents[0].text);
      }
      assert.equal(cache.get(resourceUri), html);
      if (previous) {
        const { contents } = await client.readResource({ uri: previous });
        assert.equal(contents[0].uri, previous);
        assert.ok("text" in contents[0]);
        assert.equal(contents[0].text, html);
      }
      previous = resourceUri;
    } finally {
      await close();
    }
  }
  assert.equal(cache.size, 4);
});

test("unrecognized build addresses cannot select arbitrary resources", async () => {
  const { client, close } = await connect();
  try {
    for (const key of [
      "v99",
      "abcd",
      "g".repeat(24),
      "a".repeat(25),
      "a".repeat(24) + ".html?x=1",
      "a%2fb",
    ]) {
      await assert.rejects(
        client.readResource({ uri: `ui://drop-it/library-${key}.html` }),
      );
    }
  } finally {
    await close();
  }
});
