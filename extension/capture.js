export function webUrl(value) {
  if (typeof value !== "string" || !value.trim())
    throw new CaptureError(
      "Open a website to capture a page or selected text.",
      0,
      "UNSUPPORTED_PAGE",
    );
  if (value.length > 2048)
    throw new Error("Use a web address of 2,048 characters or fewer.");
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Use a valid web address.");
  }
  if (!["http:", "https:"].includes(url.protocol))
    throw new CaptureError(
      "Open a website to capture a page or selected text.",
      0,
      "UNSUPPORTED_PAGE",
    );
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password
  )
    throw new Error(
      "Drop It captures HTTP and HTTPS pages without credentials in the address.",
    );
  if (url.href.length > 2048)
    throw new Error("The encoded link exceeds 2,048 characters.");
  return url.href;
}

export function makeCapture(info, tab, id = crypto.randomUUID()) {
  const kind =
    info.menuItemId === "drop-link"
      ? "link"
      : info.selectionText
        ? "selection"
        : "page";
  const url = webUrl(
    kind === "link" ? info.linkUrl : info.frameUrl || info.pageUrl || tab?.url,
  );
  const page =
    kind === "page" && info.page?.url === url ? info.page : undefined;
  const text =
    kind === "selection"
      ? info.selectionText
      : typeof page?.text === "string"
        ? page.text
        : "";
  if (typeof text !== "string" || text.length > 50000)
    throw new Error("Use up to 50,000 characters, then try again.");
  const title =
    kind === "link"
      ? new URL(url).hostname
      : kind === "selection"
        ? text.trim().slice(0, 100)
        : tab?.title;
  return {
    id,
    kind,
    tabId: tab?.id,
    pageUrl: tab?.url,
    createdAt: Date.now(),
    title: (title || new URL(url).hostname).slice(0, 200),
    url,
    text,
    summary:
      kind === "page" && text
        ? (typeof page?.description === "string" && page.description.trim()
            ? page.description
            : text
          )
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 500)
        : "",
    ...(kind === "page" ? { pageTextTruncated: page?.truncated === true } : {}),
    category: "Uncategorized",
    tags: "",
    notes: "",
  };
}

export function makeManualCapture(tab) {
  return {
    id: crypto.randomUUID(),
    kind: "page",
    tabId: tab.id,
    pageUrl: "",
    createdAt: Date.now(),
    title: "",
    url: "",
    text: "",
    summary: "",
    category: "Uncategorized",
    tags: "",
    notes: "",
    manual: true,
  };
}

export function readValues(values) {
  if (!values || typeof values !== "object" || Array.isArray(values))
    throw new Error("Review the capture before saving.");
  const lengths = {
    title: 200,
    url: 2048,
    text: 50000,
    summary: 4000,
    category: 120,
    tags: 500,
    notes: 8000,
  };
  if (Object.keys(values).some((key) => !Object.hasOwn(lengths, key)))
    throw new Error("Unexpected capture field.");
  for (const [key, limit] of Object.entries(lengths)) {
    if (typeof values[key] !== "string" || values[key].length > limit)
      throw new Error(`Check the ${key} length.`);
  }
  return Object.fromEntries(
    Object.keys(lengths).map((key) => [key, values[key]]),
  );
}

export function savePayload(draft, input, allowDuplicate = false) {
  const values = readValues(input);
  if (!values.title.trim()) throw new Error("Add a title before saving.");
  if (!values.url.trim()) throw new Error("Add a source link before saving.");
  const tags = [
    ...new Set(
      values.tags
        .split(",")
        .map((tag) => tag.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
  if (tags.length > 12 || tags.some((tag) => tag.length > 40))
    throw new Error("Use up to 12 tags, each 40 characters or fewer.");
  const category =
    values.category.normalize("NFKC").trim().replace(/ +/g, " ") ||
    "Uncategorized";
  if (
    category.length > 60 ||
    !/^[\p{L}\p{M}\p{N} &+/'().,-]+$/u.test(category) ||
    !/[\p{L}\p{N}]/u.test(category)
  )
    throw new Error(
      "Use a pool name of up to 60 characters without special control characters.",
    );
  return {
    requestId: draft.id,
    title: values.title.trim(),
    summary: values.summary.trim(),
    category,
    tags,
    notes: values.notes.trim(),
    source: {
      originalText: values.text,
      url: webUrl(values.url.trim()),
      ...(draft.retrieval &&
      webUrl(draft.retrieval.snapshot.requestedUrl) ===
        webUrl(values.url.trim())
        ? { retrievalId: draft.retrieval.id }
        : {}),
    },
    allowDuplicate,
  };
}

export class CaptureError extends Error {
  constructor(message, status = 0, code = "", items = []) {
    super(message);
    this.status = status;
    this.code = code;
    this.items = items;
  }
}

export async function jsonRequest(origin, path, init = {}, transport = fetch) {
  // All network destinations are fixed paths on the build's one service origin.
  let response;
  try {
    response = await transport(`${origin}${path}`, {
      ...init,
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(
        path === "/extension/v1/draft" ? 55000 : 20000,
      ),
    });
  } catch {
    throw new CaptureError(
      "Could not reach Drop It. Check your connection and retry.",
    );
  }
  let data;
  try {
    data = await response.json();
  } catch {
    throw new CaptureError(
      "Drop It returned an unreadable response. Retry the request.",
    );
  }
  if (!response.ok) {
    // Only known capture errors may supply text. OAuth/provider errors never
    // echo request bodies, tokens, internal details, or arbitrary server text.
    const messages = {
      DUPLICATE: "This source is already in your library.",
      VALIDATION: "Check the capture fields and their lengths.",
      REQUEST_REUSED:
        "This capture was already saved with different details. Check your library.",
      ORIGIN: "This extension is not enabled on this Drop It server yet.",
      SCOPE: "Reconnect Drop It to allow saving captures.",
      ACCOUNT_CHANGED:
        "This capture belongs to another Drop It account. Start a new capture.",
      PAGE_EXPIRED:
        "The page snapshot expired or its link changed. Retrieve again or save without it.",
    };
    const message =
      response.status === 401
        ? "Reconnect your Drop It account."
        : (Object.hasOwn(messages, data?.code) ? messages[data.code] : "") ||
          (path === "/register"
            ? "The server has not enabled this extension’s sign-in callback. See extension setup."
            : response.status === 429
              ? "Too many requests. Wait a minute and retry."
              : "Drop It could not complete the request. Please retry.");
    const items =
      data?.code === "DUPLICATE" && Array.isArray(data.items)
        ? data.items
            .slice(0, 5)
            .filter(
              (item) =>
                typeof item?.id === "string" &&
                /^[a-f0-9-]{36}$/.test(item.id) &&
                typeof item.title === "string" &&
                item.title.length <= 200,
            )
        : [];
    throw new CaptureError(
      message,
      response.status,
      typeof data?.code === "string" ? data.code : "",
      items,
    );
  }
  return data;
}

// Merge each suggestion only if that field still matches the request's input.
// Originals, notes and URL are never generated fields.
export function applyDraftSuggestions(current, before, result) {
  if (current.url !== before.url || current.text !== before.text)
    return current;
  const next = {
    ...current,
    retrieval: result.retrieval,
    retrievalNotice: [result.retrievalNotice, result.draftNotice]
      .filter(Boolean)
      .join(" "),
  };
  if (result.retrievalNotice || result.draftNotice) return next;
  for (const key of ["title", "summary", "category", "tags"]) {
    if (!current.editedFields?.includes(key) && current[key] === before[key])
      next[key] =
        key === "tags" ? result.draft.tags.join(", ") : result.draft[key];
  }
  return next;
}
