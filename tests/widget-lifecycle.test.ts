import { searchResultSchema } from "../shared/mcp-results.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { conflictScrollPosition } from "../web/conflict-scroll.js";
import {
  draftFrom,
  mergeDraft,
  readAfterFailure,
  restoreWithCheck,
} from "../web/conflicts.js";
import {
  ClientError,
  EmbeddedController,
  presentationFromResponse,
  readEmbeddedView,
  rememberEmbeddedView,
  responseError,
  type EmbeddedBridge,
  type ToolResponse,
} from "../web/embedded.js";
import type { McpUiHostContext } from "@modelcontextprotocol/ext-apps";

test("a short card keeps both endings visible after a temporary expansion", () => {
  const saved = { scrollHeight: 400, clientHeight: 121, scrollTop: 0 };
  const draft = { ...saved };
  const left = conflictScrollPosition(saved);
  const right = conflictScrollPosition(draft);
  saved.scrollTop = 279;
  draft.scrollTop = 278.5;
  left.onScroll();
  right.onScroll();
  for (const pane of [saved, draft]) {
    pane.clientHeight = 168;
    pane.scrollTop = 232; // Native scroll range contracts before resize delivery.
  }
  left.onScroll();
  left.onResize();
  right.onResize();
  right.onScroll();
  saved.clientHeight = draft.clientHeight = 121;
  left.onResize();
  right.onResize();
  assert.equal(saved.scrollTop, 279);
  assert.equal(draft.scrollTop, 279);

  // Moving back up in one pane releases only that pane's end position.
  saved.scrollTop = 90;
  left.onScroll();
  saved.scrollHeight = draft.scrollHeight = 600;
  left.onResize();
  right.onResize();
  assert.equal(saved.scrollTop, 90);
  assert.equal(draft.scrollTop, 479);
});

test("rapid reflows do not turn a delayed clamp into a reader scroll", () => {
  const pane = { scrollHeight: 400, clientHeight: 121, scrollTop: 279 };
  const position = conflictScrollPosition(pane);
  for (let cycle = 0; cycle < 3; cycle++) {
    // The narrow card wraps the notes onto more lines.
    pane.scrollHeight = 780;
    pane.clientHeight = 40;
    position.onResize();
    assert.equal(pane.scrollTop, 740);

    // The browser clamps at 179 in an intermediate layout. By the time
    // scroll fires, the final layout is in place but the observer hasn't run.
    pane.scrollTop = 179;
    pane.scrollHeight = 400;
    pane.clientHeight = 121;
    position.onScroll();
    position.onResize();
    position.onScroll();
    assert.equal(pane.scrollTop, 279);
  }
});

test("a reader's partial offset survives a delayed clamp and can still change", () => {
  const pane = { scrollHeight: 400, clientHeight: 121, scrollTop: 0 };
  const position = conflictScrollPosition(pane);
  pane.scrollTop = 210.5;
  position.onScroll();
  pane.scrollTop = 179;
  pane.scrollHeight = 500;
  position.onScroll();
  position.onResize();
  assert.equal(pane.scrollTop, 210.5);

  pane.scrollTop = 64;
  position.onScroll();
  pane.scrollHeight = 400;
  position.onResize();
  assert.equal(pane.scrollTop, 64);
});

test("an expanded comparison that fits preserves the reader's previous position", () => {
  for (const top of [0, 65, 79]) {
    const pane = { scrollHeight: 200, clientHeight: 121, scrollTop: top };
    const position = conflictScrollPosition(pane);
    pane.clientHeight = 200;
    pane.scrollTop = 0;
    position.onScroll();
    position.onResize();
    pane.clientHeight = 100;
    position.onResize();
    assert.equal(pane.scrollTop, top === 79 ? 100 : top);
  }
  const short = { scrollHeight: 100, clientHeight: 100, scrollTop: 0 };
  const position = conflictScrollPosition(short);
  short.clientHeight = 40;
  position.onResize();
  assert.equal(short.scrollTop, 0);
});

const id = randomUUID(),
  sourceId = randomUUID(),
  stamp = "2026-10-01T00:00:00.000Z";
const item = {
  id,
  sourceId,
  title: "Synthetic",
  summary: "",
  category: "Projects",
  isSaved: false,
  trashedAt: null,
  deleteAfter: null,
  tags: [],
  notes: "",
  revision: 1,
  createdAt: stamp,
  updatedAt: stamp,
  sourceUrl: "",
  hasImage: true,
};
const source = {
  id: sourceId,
  originalText: "Synthetic screenshot text",
  url: "",
  createdAt: stamp,
  hasImage: true,
  hasFile: true,
  filename: "synthetic.png",
  mime: "image/png",
};
const empty = {
  items: [],
  total: 0,
  counts: { "All drops": 2, Saved: 1, Trash: 0 },
  categories: ["Projects"],
  aiAvailable: true,
  aiSearchEnabled: false,
  mode: "keyword",
};
const searchResult: ToolResponse = {
  structuredContent: empty,
  _meta: {
    dropIt: {
      tool: "search_drops",
      input: {
        query: "no match",
        view: "Saved",
        category: "Projects",
        tag: "synthetic",
        after: stamp,
        limit: 10,
        offset: 10,
      },
    },
  },
};
function fakeHost(result: ToolResponse = searchResult) {
  let closes = 0,
    calls = 0,
    observers = 0;
  const context: McpUiHostContext = {
    theme: "light",
    displayMode: "inline",
    availableDisplayModes: ["inline", "fullscreen"],
  };
  const bridge: EmbeddedBridge = {
    connect: async () => {},
    close: async () => {
      closes++;
    },
    callServerTool: async () => {
      calls++;
      return result as Awaited<ReturnType<EmbeddedBridge["callServerTool"]>>;
    },
    getHostContext: () => context,
    requestDisplayMode: async ({ mode }) => ({ mode }),
    getHostCapabilities: () => ({}),
    downloadFile: async () => ({}),
    openLink: async () => ({}),
    setupSizeChangedNotifications: () => {
      observers++;
      return () => {
        observers--;
      };
    },
    ontoolinput: undefined,
    ontoolresult: undefined,
    ontoolcancelled: undefined,
    onhostcontextchanged: undefined,
    onclose: undefined,
  };
  return { bridge, context, counts: () => ({ closes, calls, observers }) };
}

test("initial empty search remains exact and retains all initiating filters without fetching All drops", () => {
  const state = presentationFromResponse(searchResult);
  assert.equal(state?.kind, "search");
  if (state?.kind !== "search") throw new Error("Expected search");
  assert.deepEqual(state.result.items, []);
  assert.equal(state.result.total, 0);
  assert.deepEqual(state.input, {
    query: "no match",
    view: "Saved",
    category: "Projects",
    tag: "synthetic",
    after: stamp,
    limit: 10,
    offset: 10,
    mode: "hybrid",
  });
});

test("draft hydration preserves unsaved source and proposed fields without saving", () => {
  const draft = {
    title: "Suggested title",
    summary: "Suggestion",
    category: "Projects",
    tags: ["test"],
    extractedText: "OCR suggestion",
    sourceUrl: "",
  };
  const supplied = {
    originalText: "Exact supplied source",
    url: "",
    attachmentId: randomUUID(),
  };
  const warning=presentationFromResponse({structuredContent:{draft,retrievalNotice:"Page unavailable.",draftNotice:"Try again."},_meta:{dropIt:{tool:"draft_drop",input:{source:supplied}}}});
  assert.equal(warning?.kind==="draft"&&warning.notice,"Try again. Page unavailable.");
  assert.deepEqual(
    presentationFromResponse({
      structuredContent: { draft },
      _meta: { dropIt: { tool: "draft_drop", input: { source: supplied } } },
    }),
    { kind: "draft", source: supplied, draft },
  );
});

test("initial detail retains hidden original bytes and treats model-visible source as data", () => {
  const imageData = `data:image/png;base64,${Buffer.from("synthetic bytes").toString("base64")}`;
  const state = presentationFromResponse({
    structuredContent: { item, source },
    _meta: {
      dropIt: { tool: "get_drop", input: { id } },
      imageData,
      downloadPageUrl: `https://synthetic.example.test/?drop=${id}`,
    },
  });
  assert.equal(state?.kind, "detail");
  if (state?.kind !== "detail") throw new Error("Expected detail");
  assert.equal(state.detail.imageData, imageData);
  assert.equal(state.detail.source.originalText, source.originalText);
  const invalid = presentationFromResponse({
    structuredContent: { item, source },
    _meta: {
      dropIt: { tool: "get_drop", input: { id } },
      imageData: "data:text/html;base64,PHNjcmlwdD4=",
    },
  });
  assert.equal(
    invalid?.kind === "detail" && invalid.detail.imageData,
    undefined,
  );
});

test("result received during initialization is retained for late subscribers; UI calls do not replay it", async () => {
  const host = fakeHost();
  host.bridge.connect = async () => {
    host.bridge.ontoolresult?.(
      searchResult as Parameters<
        NonNullable<EmbeddedBridge["ontoolresult"]>
      >[0],
    );
  };
  const controller = new EmbeddedController(() => host.bridge);
  await controller.connect();
  const original = controller.getState();
  assert.equal(original.presentation?.kind, "search");
  assert.equal(original.version, 1);
  let updates = 0;
  const unsubscribe = controller.subscribe(() => {
    updates++;
  });
  await controller.call("search_drops", {});
  assert.equal(controller.getState(), original);
  assert.equal(updates, 0);
  assert.equal(host.counts().calls, 1);
  unsubscribe();
  await controller.close();
  assert.equal(updates, 0);
  assert.equal(host.counts().observers, 0);
});

test("connection timeout closes old transport and a real Retry can initialize a new host", async () => {
  const first = fakeHost(),
    second = fakeHost();
  first.bridge.connect = () => new Promise(() => {});
  let attempts = 0;
  const controller = new EmbeddedController(
    () => (++attempts === 1 ? first.bridge : second.bridge),
    undefined,
    10,
  );
  await assert.rejects(controller.connect(), /Retry to reconnect/);
  assert.equal(controller.getState().status, "error");
  assert.equal(first.counts().closes, 1);
  assert.equal(first.bridge.ontoolresult, undefined);
  await controller.connect();
  assert.equal(controller.getState().status, "ready");
  assert.equal(attempts, 2);
  assert.equal(second.counts().observers, 1);
  await controller.close();
  assert.equal(second.counts().observers, 0);
});

for (const failure of [
  "cancelled",
  "tool error",
  "malformed result",
] as const) {
  test(`Retry recovers a connected ${failure} without replaying any tool`, async () => {
    const host = fakeHost();
    let connections = 0;
    host.bridge.connect = async () => {
      connections++;
    };
    const controller = new EmbeddedController(() => host.bridge);
    await controller.connect();
    host.bridge.ontoolresult?.(
      searchResult as Parameters<
        NonNullable<EmbeddedBridge["ontoolresult"]>
      >[0],
    );
    const original = controller.getState().presentation;
    if (failure === "cancelled")
      host.bridge.ontoolcancelled?.({ reason: "Synthetic cancellation" });
    else
      host.bridge.ontoolresult?.(
        (failure === "tool error"
          ? {
              isError: true,
              structuredContent: {
                error: "Synthetic failure",
                code: "TEST_FAILURE",
              },
            }
          : {
              structuredContent: { items: "invalid" },
              _meta: searchResult._meta,
            }) as Parameters<NonNullable<EmbeddedBridge["ontoolresult"]>>[0],
      );
    assert.equal(controller.getState().status, "error");
    assert.notEqual(controller.getState().error, "");

    await controller.connect();
    assert.equal(controller.getState().status, "ready");
    assert.equal(controller.getState().error, "");
    assert.equal(connections, 1);
    assert.deepEqual(host.counts(), { closes: 0, calls: 0, observers: 1 });
    assert.equal(
      controller.getState().presentation,
      failure === "cancelled" ? original : null,
    );

    // Recovery leaves the bridge usable for a later explicit user request.
    await controller.call("search_drops", {});
    assert.equal(host.counts().calls, 1);
    await controller.close();
    assert.equal(host.counts().observers, 0);
  });
}

test("host context changes update theme and fullscreen only when advertised", async () => {
  const host = fakeHost();
  const received: McpUiHostContext[] = [];
  const controller = new EmbeddedController(
    () => host.bridge,
    (context) => received.push(context),
  );
  await controller.connect();
  host.bridge.onhostcontextchanged?.({
    theme: "dark",
    styles: { variables: { "--color-text-primary": "#fff" } },
  } as McpUiHostContext);
  assert.equal(received.at(-1)?.theme, "dark");
  assert.equal(await controller.requestFullscreen(), true);
  assert.equal(controller.getState().displayMode, "fullscreen");
  host.bridge.onhostcontextchanged?.({
    availableDisplayModes: ["inline"],
    displayMode: "inline",
  });
  assert.equal(await controller.requestFullscreen(), false);
  await controller.close();
});

test("connector error wrappers preserve Drop It codes without accepting arbitrary fields", () => {
  const body = { code: "CONFLICT", error: "Changed elsewhere" };
  for (const extra of [{}, { error_code: "INVALID_ARGUMENT" }]) {
    const error = responseError({ isError: true, structuredContent: { ...body, ...extra } });
    assert.equal(error.code, "CONFLICT");
    assert.equal(error.message, body.error);
  }
  for (const extra of [
    { error_code: "CONFLICT" },
    { error_code: 42 },
    { error_code: "INVALID_ARGUMENT", unexpected: true },
  ]) {
    const error = responseError({ isError: true, structuredContent: { ...body, ...extra } });
    assert.equal(error.code, undefined);
    assert.notEqual(error.message, body.error);
  }
});

test("draft recovery preserves local changes, updates untouched fields and flags only divergent edits", () => {
  const base = draftFrom({ item, source });
  const mine = { ...base, notes: "Friday", category: "Garden", title: "Herbs" };
  const saved = { ...base, notes: "Thursday", summary: "Kitchen", title: "Herbs" };
  const result = mergeDraft(base, mine, saved);
  assert.deepEqual(result.conflicts, ["notes"]);
  assert.deepEqual(result.draft, { ...mine, summary: "Kitchen" });
  assert.deepEqual(mergeDraft(base, mine, mine).conflicts, []);
  assert.deepEqual(mergeDraft(base, mine, base).draft, mine);
});

test("clearing tags and reverting a transcription are edits even on a second conflict", () => {
  const base = draftFrom({
    item: { ...item, tags: ["mint"], reviewedTranscription: "First" },
    source,
  });
  const mine = { ...base, tags: "", reviewedText: source.originalText };
  const saved = { ...base, tags: "sage", reviewedText: "Second" };
  const first = mergeDraft(base, mine, saved);
  assert.deepEqual(first.conflicts, ["tags", "reviewedText"]);
  assert.deepEqual(first.draft, mine);
  const next = mergeDraft(saved, first.draft, { ...saved, tags: "thyme" });
  assert.deepEqual(next.conflicts, ["tags"]);
});

test("rejected widget writes read the latest drop once without replaying", async (t) => {
  const latest = {
    item: { ...item, revision: 2, notes: "Tuesday", summary: "New summary" },
    source,
  };
  const host = fakeHost({ structuredContent: latest });
  const respond = host.bridge.callServerTool;
  const calls: string[] = [];
  host.bridge.callServerTool = async (request, options) => {
    calls.push(request.name);
    if (request.name !== "get_drop") throw new Error("Private host error");
    assert.deepEqual(request.arguments, { id });
    return respond(request, options);
  };
  const controller = new EmbeddedController(() => host.bridge);
  t.after(() => controller.close());
  const api = {
    get: (id: string) => controller.call<typeof latest>("get_drop", { id }),
    restore: (id: string, revision: number) =>
      controller.call<typeof latest>("restore_drop", { id, revision }),
  };
  const base = draftFrom({ item, source });
  const mine = { ...base, notes: "Friday" };
  const saved = await controller
    .call<typeof latest>("update_drop", { id, revision: 1, notes: mine.notes })
    .catch((error) => {
      assert.equal(error.code, "WRITE_RESULT_UNKNOWN");
      assert.doesNotMatch(error.message, /Private host error/);
      return readAfterFailure(api, id, 1, error);
    });
  assert.deepEqual(calls, ["update_drop", "get_drop"]);
  assert.deepEqual(mergeDraft(base, mine, draftFrom(saved)), {
    conflicts: ["notes"],
    draft: { ...mine, summary: "New summary" },
  });
  calls.length = 0;
  assert.deepEqual(await restoreWithCheck(api, id, 1), {
    detail: latest,
    notice: "This drop is back in your library.",
  });
  assert.deepEqual(calls, ["restore_drop", "get_drop"]);
});

test("missing replies never turn inconclusive reads into successful writes", async () => {
  const failure = new ClientError("Unconfirmed", "WRITE_RESULT_UNKNOWN");
  const restore = async () => { throw failure; };
  for (const record of [
    item,
    { ...item, revision: 2, id: randomUUID() },
    { ...item, revision: 2, sourceId: randomUUID() },
    { ...item, revision: NaN },
  ]) {
    const get = async () => ({ item: record, source });
    await assert.rejects(readAfterFailure({ get }, id, 1, failure), failure);
    await assert.rejects(restoreWithCheck({ restore, get }, id, 1), failure);
  }
  const trashed = async () => ({
    item: { ...item, revision: 2, trashedAt: stamp }, source,
  });
  await assert.rejects(restoreWithCheck({ restore, get: trashed }, id, 1), /still in Trash/);
  let reads = 0;
  const get = async () => {
    reads++;
    throw new ClientError("Read failed", "CONNECTION_FAILED");
  };
  await assert.rejects(restoreWithCheck({ restore, get }, id, 1), /Read failed/);
  assert.equal(reads, 1);
});

test("connect failures, ordinary errors and unrelated tool failures skip recovery", async (t) => {
  const host = fakeHost();
  host.bridge.callServerTool = async () => { throw new Error("Unavailable"); };
  const controller = new EmbeddedController(() => host.bridge);
  t.after(() => controller.close());
  const api = { get: async () => assert.fail("Unexpected verification read") };
  for (const code of ["CONNECTION_FAILED", "NOT_FOUND", "FORBIDDEN", "INVALID_RESPONSE"]) {
    const error = new ClientError("Failed", code);
    await assert.rejects(readAfterFailure(api, id, 1, error), error);
  }
  for (const tool of ["save_drop", "get_drop", "wipe_drop"] as const) {
    await assert.rejects(controller.call(tool, {}), { code: "CONNECTION_FAILED" });
  }
});

test("restore verifies structured and text-only conflicts without a second write", async () => {
  for (const code of ["CONFLICT", undefined]) {
    let writes = 0;
    const api = {
      restore: async () => {
        writes++;
        throw new ClientError("Changed", code);
      },
      get: async (key: string) => {
        assert.equal(key, id);
        return { item: { ...item, revision: 2 }, source };
      },
    };
    const result = await restoreWithCheck(api, id, 1);
    assert.equal(result.notice, "This drop was already restored.");
    assert.equal(result.detail.item.revision, 2);
    assert.equal(writes, 1);
  }
});

test("restore never reports success for stale, missing, unrelated or still-trashed records", async () => {
  const restore = async () => { throw new ClientError("Changed", "CONFLICT"); };
  for (const record of [
    item,
    { ...item, id: randomUUID(), revision: 2 },
    { ...item, revision: 2, trashedAt: stamp },
  ]) {
    const get = async () => ({ item: record, source });
    await assert.rejects(restoreWithCheck({ restore, get }, id, 1), ClientError);
  }
  const missing = async () => { throw new ClientError("Gone", "NOT_FOUND"); };
  await assert.rejects(restoreWithCheck({ restore, get: missing }, id, 1), /Gone/);
  const noRead = async () => { throw new Error("Unexpected read"); };
  await assert.rejects(restoreWithCheck({ restore: missing, get: noRead }, id, 1), /Gone/);
  const result = await restoreWithCheck({ restore: async () => ({ item, source }), get: noRead }, id, 1);
  assert.equal(result.notice, "Drop restored.");
  assert.deepEqual(result.detail, { item, source });
});

test("safe duplicate details survive for review while arbitrary error fields are rejected", () => {
  const error = responseError({
    isError: true,
    structuredContent: {
      error: "Already saved",
      code: "DUPLICATE",
      items: [{ id, title: "Synthetic duplicate" }],
    },
  });
  assert.ok(error instanceof ClientError);
  assert.deepEqual(error.details, {
    items: [{ id, title: "Synthetic duplicate" }],
  });
  const unsafe = responseError({
    isError: true,
    structuredContent: {
      error: "Internal detail",
      code: "ERROR",
      private: "must not leak",
    },
  });
  assert.equal(unsafe.details, undefined);
  assert.equal(unsafe.message.includes("Internal detail"), false);
});

test("optional widget state persists only the non-sensitive library view", () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  let written: unknown;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      openai: {
        widgetState: { dropItView: "Saved" },
        setWidgetState: (state: unknown) => {
          written = state;
        },
      },
    },
  });
  try {
    assert.equal(readEmbeddedView(), "Saved");
    rememberEmbeddedView("Trash");
    assert.deepEqual(written, { dropItView: "Trash" });
    Object.assign(window.openai!, {
      widgetState: { dropItView: "Saved", query: "private query" },
    });
    assert.equal(readEmbeddedView(), null);
  } finally {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  }
});

test("old search responses still open, while new tools require bounded previews", () => {
  const oldPage = {
    ...empty,
    items: [{ ...item, reviewedTranscription: "a".repeat(50000) }],
    total: 1,
  };
  assert.equal(searchResultSchema.safeParse(oldPage).success, false);
  assert.equal(
    presentationFromResponse({ ...searchResult, structuredContent: oldPage })?.kind,
    "search",
  );
});
