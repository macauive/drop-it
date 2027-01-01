import React, {
  useState,
  useEffect,
  useLayoutEffect,
  useCallback,
  useRef,
} from "react";

import { restoreWithCheck } from "./conflicts.js";
import { DropPreview } from "./drop-preview.js";
import { dropSummary } from "./drop-summary.js";
import { PoolFilter, MovePool, TagFilter } from "./pool-filter.js";
import { poolTones } from "./pool-colors.js";
import {
  LayoutSwitcher,
  readLayout,
  rememberLayout,
} from "./library-layout.js";
import {
  SidebarToggle,
  readSidebarCollapsed,
  rememberSidebarCollapsed,
} from "./sidebar.js";
import {
  ArrowRight,
  ChevronDown,
  Plus,
  Search,
  SlidersHorizontal,
  Tags,
  X,
  FolderOpen,
  Settings,
} from "lucide-react";
import {
  views,
  type Item,
  type SaveInput,
  type SearchResult,
  idSchema,
  type DraftResult,
  type SearchInput,
} from "../shared/schema.js";
import {
  client,
  ClientError,
  embedded,
  getEmbeddedState,
  subscribeEmbedded,
  connectEmbedded,
  requestEmbeddedFullscreen,
  readEmbeddedView,
  rememberEmbeddedView,
} from "./client.js";
import type { EmbeddedPresentation } from "./embedded.js";
import { GettingStarted, useOnboarding } from "./onboarding.js";
import { Capture } from "./capture.js";
import { Detail } from "./detail.js";
import {
  message,
  readSharedCapture,
  date,
  icons,
  SaveRibbon,
  deletionDate,
  Brand,
  Busy,
  Alert,
} from "./ui.js";

const SettingsPanel = React.lazy(() => import("./settings.js"));
function safeHost(value: string) {
  try {
    return new URL(value).hostname;
  } catch {
    return "";
  }
}
function Library({ onLogout }: { onLogout: (notice?: string) => void }) {
  const [notice, setNotice] = useState("");
  const [undo, setUndo] = useState<{ id: string; revision: number } | null>(
    null,
  );
  const [known, setKnown] = useState(false);
  const [quick, setQuick] = useState("");
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(
      () => {
        setNotice("");
        setUndo(null);
      },
      undo ? 12000 : 4500,
    );
    return () => clearTimeout(timer);
  }, [notice, undo]);
  const ranking = useRef<string | undefined>(undefined);
  const [layout, setLayout] = useState(readLayout);
  const [sidebarCollapsed, setSidebarCollapsed] =
    useState(readSidebarCollapsed);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [searchDraft, setSearchDraft] = useState("");
  const [query, setQuery] = useState(""),
    [view, setView] = useState<(typeof views)[number]>(() =>
      embedded ? (readEmbeddedView() ?? "All drops") : "All drops",
    ),
    [category, setCategory] = useState("");
  const [tag, setTag] = useState(""),
    [after, setAfter] = useState(""),
    [before, setBefore] = useState("");
  const [moving, setMoving] = useState<Item | null>(null);
  // Preserve the host's selected mode when paging; new UI searches use both words and meaning.
  const [requestedSearchMode, setRequestedSearchMode] = useState<
    "keyword" | "semantic" | "hybrid"
  >("keyword");
  const [modeDraft, setModeDraft] = useState<"keyword" | "hybrid" | "semantic">(
    "keyword",
  );
  const [data, setData] = useState<SearchResult>({
    items: [],
    total: 0,
    counts: {},
    categories: [],
    aiAvailable: false,
    mode: "keyword",
  });
  const [loading, setLoading] = useState(!embedded),
    [error, setError] = useState("");
  const [selected, setSelected] = useState<string | null>(() => {
    if (embedded) return null;
    const parsed = idSchema.safeParse(
      new URLSearchParams(location.search).get("drop"),
    );
    return parsed.success ? parsed.data : null;
  });
  const openDrop = (id: string) => {
    if (!embedded) {
      const url = new URL(location.href);
      url.searchParams.set("drop", id);
      history.pushState({ dropPanel: true }, "", url);
    }
    setSelected(id);
  };
  const closeDrop = () => {
    if (!embedded) {
      if (history.state?.dropPanel) history.back();
      else {
        const url = new URL(location.href);
        url.searchParams.delete("drop");
        history.replaceState(null, "", url);
      }
    }
    setSelected(null);
    setHostDetail(undefined);
  };
  const detailDirty = useRef(false);
  useEffect(() => {
    if (embedded) return;
    const pop = () => {
      const id = idSchema.safeParse(
        new URLSearchParams(location.search).get("drop"),
      );
      if (
        selected &&
        detailDirty.current &&
        !window.confirm("Discard unsaved edits and leave this drop?")
      ) {
        const url = new URL(location.href);
        url.searchParams.set("drop", selected);
        history.pushState({ dropPanel: true }, "", url);
        return;
      }
      setSelected(id.success ? id.data : null);
    };
    window.addEventListener("popstate", pop);
    return () => window.removeEventListener("popstate", pop);
  }, [selected]);
  const [sharedCapture, setSharedCapture] = useState(readSharedCapture);
  useEffect(() => {
    document.getElementById("shared-drop")?.remove();
  }, []);
  const [adding, setAdding] = useState(Boolean(sharedCapture));
  const [hostDraft, setHostDraft] = useState<
    | {
        source: NonNullable<SaveInput["source"]>;
        draft: DraftResult;
        notice?: string;
        retrieval?: import("../shared/schema.js").CaptureDraftResult["retrieval"];
      }
    | undefined
  >();
  const [hostDetail, setHostDetail] = useState<
    Awaited<ReturnType<typeof client.get>> | undefined
  >();
  const [hostState, setHostState] = useState(getEmbeddedState);
  const [pendingPresentation, setPendingPresentation] =
    useState<EmbeddedPresentation | null>(null);
  const applyPresentation = useRef<(value: EmbeddedPresentation) => void>(
    () => {},
  );
  const occupied = useRef(false);
  useLayoutEffect(() => {
    occupied.current = adding || Boolean(selected || moving);
  }, [adding, selected, moving]);
  const [pageSize, setPageSize] = useState(30);
  const [hasRequestedSearch, setHasRequestedSearch] = useState(!embedded);
  const [offset, setOffset] = useState(0),
    [tick, setTick] = useState(0),
    [settingsPage, setSettingsPage] = useState<"home" | "connections" | null>(
      new URLSearchParams(location.search).has("chatgpt")
        ? "connections"
        : null,
    );
  const guide = useOnboarding(tick);
  const reloadGuide = guide.reload;
  const refresh = useCallback(() => {
    setHasRequestedSearch(true);
    setTick((v) => v + 1);
  }, []);
  useEffect(() => {
    if (embedded && !hasRequestedSearch) return;
    let active = true;
    // Loading reflects an external request, not a value derived from props.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true);
    setError("");
    const input: SearchInput = {
      ranking: offset ? ranking.current : undefined,
      query,
      mode:
        offset && requestedSearchMode !== "keyword" && query && !ranking.current
          ? "keyword"
          : requestedSearchMode,
      view,
      category: category || undefined,
      tag: tag || undefined,
      after: after
        ? after.includes("T")
          ? after
          : new Date(`${after}T00:00:00`).toISOString()
        : undefined,
      before: before
        ? before.includes("T")
          ? before
          : new Date(`${before}T23:59:59.999`).toISOString()
        : undefined,
      offset,
      limit: pageSize,
    };
    client
      .search(input)
      .then((value) => {
        if (!active) return;
        const lastPage =
          Math.max(0, Math.ceil(value.total / pageSize) - 1) * pageSize;
        if (offset > lastPage) {
          setOffset(lastPage);
          return;
        }
        ranking.current = value.ranking;
        setKnown(true);
        setData(value);
        if (
          !embedded &&
          query.trim() &&
          value.items.some((item) => !item.trashedAt)
        )
          reloadGuide();
      })
      .catch((e) => {
        if (!active) return;
        if (e instanceof ClientError && e.code === "RESULTS_CHANGED") {
          setNotice("Results updated. Restarted from the first page.");
          setOffset(0);
        } else setError(message(e));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [
    query,
    view,
    category,
    offset,
    tick,
    tag,
    after,
    before,
    requestedSearchMode,
    hasRequestedSearch,
    pageSize,
    reloadGuide,
  ]);
  useEffect(() => {
    if (!embedded) return;
    let presentation: EmbeddedPresentation | null = null;
    applyPresentation.current = (presentation) => {
      setPendingPresentation(null);
      setHasRequestedSearch(false);
      setLoading(false);
      setError("");
      setKnown(presentation.kind === "search");
      if (presentation.kind !== "search")
        setData({
          items: [],
          total: 0,
          counts: {},
          categories: [],
          aiAvailable: false,
          mode: "keyword",
        });
      if (presentation.kind === "search") {
        ranking.current = presentation.result.ranking;
        const input = presentation.input;
        setQuery(input.query ?? "");
        setSearchDraft(input.query ?? "");
        setView(input.view ?? "All drops");
        setCategory(input.category ?? "");
        setTag(input.tag ?? "");
        setAfter(input.after ?? "");
        setBefore(input.before ?? "");
        setRequestedSearchMode(input.mode ?? "hybrid");
        setModeDraft(input.mode ?? "hybrid");
        setOffset(input.offset ?? 0);
        setPageSize(input.limit ?? 30);
        setData(presentation.result);
        setSelected(null);
        setAdding(false);
      } else if (presentation.kind === "detail") {
        setHostDetail(presentation.detail);
        setSelected(presentation.detail.item.id);
        setAdding(false);
      } else if (presentation.kind === "draft") {
        setSelected(null);
        setHostDraft({
          source: presentation.source,
          draft: presentation.draft,
          retrieval: presentation.retrieval,
          notice: presentation.notice,
        });
        setAdding(true);
      } else if (presentation.kind === "trashed") {
        setSelected(null);
      }
    };
    const receive = () => {
      const state = getEmbeddedState();
      setHostState(state);
      if (state.error) setLoading(false);
      if (!state.presentation || state.presentation === presentation) return;
      presentation = state.presentation;
      // A model result is never permission to discard or replace an open draft.
      if (occupied.current) setPendingPresentation(presentation);
      else applyPresentation.current(presentation);
    };
    const unsubscribe = subscribeEmbedded(receive);
    receive();
    void connectEmbedded().catch(() => receive());
    return unsubscribe;
  }, []);
  const resetScope = () => {
    setCategory("");
    setTag("");
    setAfter("");
    setBefore("");
  };
  const changeView = (value: (typeof views)[number]) => {
    resetScope();
    setQuery("");
    setSearchDraft("");
    setModeDraft(requestedSearchMode);
    setView(value);
    setOffset(0);
    setHasRequestedSearch(true);
    if (embedded) rememberEmbeddedView(value);
  };
  const filterByPool = (name: string) => {
    setCategory(name);
    setOffset(0);
    setHasRequestedSearch(true);
  };
  const searchAllDrops = () => {
    resetScope();
    setView("All drops");
    if (embedded) rememberEmbeddedView("All drops");
    setOffset(0);
    setHasRequestedSearch(true);
  };
  const clearFilters = () => {
    resetScope();
    setOffset(0);
    setHasRequestedSearch(true);
  };
  const [bookmarkBusy, setBookmarkBusy] = useState<string | null>(null);
  const bookmarkLock = useRef(false);
  const toggleBookmark = async (item: Item) => {
    if (bookmarkLock.current) return;
    bookmarkLock.current = true;
    setBookmarkBusy(item.id);
    try {
      const result = await client.update(item.id, {
        revision: item.revision,
        isSaved: !item.isSaved,
      });
      const removing = view === "Saved" && !result.item.isSaved;
      const index = data.items.findIndex((row) => row.id === item.id);
      setData((current) => {
        if (
          !current.items.some(
            (row) => row.id === item.id && row.revision === item.revision,
          )
        )
          return current;
        return {
          ...current,
          counts: {
            ...current.counts,
            Saved: Math.max(
              0,
              (current.counts.Saved ?? 0) + (result.item.isSaved ? 1 : -1),
            ),
          },
          total: current.total - Number(removing),
          items: current.items.flatMap((row) =>
            row.id !== item.id
              ? [row]
              : removing
                ? []
                : [
                    {
                      ...row,
                      isSaved: result.item.isSaved,
                      revision: result.item.revision,
                      updatedAt: result.item.updatedAt,
                    },
                  ],
          ),
        };
      });
      setNotice(result.item.isSaved ? "Bookmark added." : "Bookmark removed.");
      if (removing) {
        requestAnimationFrame(() => {
          const rows = document.querySelectorAll<HTMLButtonElement>(
            ".item-row .save-ribbon",
          );
          (
            rows[index] ??
            rows[index - 1] ??
            document.querySelector<HTMLInputElement>(".search input")
          )?.focus();
        });
        refresh();
      }
    } catch (e) {
      setNotice(message(e));
      if (e instanceof ClientError && e.code === "CONFLICT") refresh();
    } finally {
      bookmarkLock.current = false;
      setBookmarkBusy(null);
    }
  };
  const restoreDrop = async (item: { id: string; revision: number }) => {
    setNotice("");
    setUndo(null);
    try {
      const result = await restoreWithCheck(client, item.id, item.revision);
      setNotice(result.notice);
      return result.detail;
    } finally {
      // Detail, list and Undo must all invalidate a stale Trash page.
      refresh();
    }
  };
  const restore = async (item: { id: string; revision: number }) => {
    try {
      await restoreDrop(item);
    } catch (e) {
      setNotice(message(e));
    }
  };
  const tones = React.useMemo(
    () => poolTones(data.categories),
    [data.categories],
  );
  const poolCounts = React.useMemo(
    () =>
      new Map(data.categories.map((name, i) => [name, data.poolCounts?.[i]])),
    [data.categories, data.poolCounts],
  );
  const [poolQuery, setPoolQuery] = useState("");
  const viewName = (value: string) => (value === "Saved" ? "Bookmarks" : value);
  const total = (data.counts["All drops"] ?? 0) + (data.counts.Trash ?? 0);
  const hasScopeFilters = Boolean(
    view !== "All drops" || category || tag || after || before,
  );
  const hasSearch = Boolean(query || hasScopeFilters);
  const emptyTrash =
    view === "Trash" &&
    data.counts.Trash === 0 &&
    !(query || category || tag || after || before);
  const filters = [
    ...(category
      ? [{ label: `Pool: ${category}`, remove: () => setCategory("") }]
      : []),
    ...(tag
      ? [
          {
            label: `Tag: ${tag}`,
            remove: () => {
              setTag("");
            },
          },
        ]
      : []),
    ...(after
      ? [{ label: `From: ${after.slice(0, 10)}`, remove: () => setAfter("") }]
      : []),
    ...(before
      ? [
          {
            label: `Through: ${before.slice(0, 10)}`,
            remove: () => setBefore(""),
          },
        ]
      : []),
  ];
  return (
    <div
      className={`app ${embedded ? "embedded" : ""} ${sidebarCollapsed ? "sidebar-collapsed" : ""}`}
    >
      <aside className="sidebar" id="library-sidebar">
        <Brand />
        <span className="sidebar-label">LIBRARY</span>
        <nav aria-label="Library views">
          {views.map((value) => {
            const Icon = icons[value];
            return (
              <button
                key={value}
                className={`nav-item ${view === value ? "active" : ""}`}
                aria-label={`${viewName(value)} ${known ? data.counts[value] : ""}`}
                aria-current={view === value ? "page" : undefined}
                title={`${viewName(value)}`}
                onClick={() => changeView(value)}
              >
                <Icon
                  size={17}
                  className={value === "Trash" ? "trash-nav-icon" : undefined}
                />
                <span className="nav-label">{viewName(value)}</span>
                <span className="nav-count">
                  {known ? data.counts[value] : ""}
                </span>
              </button>
            );
          })}
        </nav>
        {known && !sidebarCollapsed && data.categories.length > 0 && (
          <nav className="pool-nav" aria-label="Pools">
            <span className="sidebar-label">POOLS</span>
            {data.categories.length > 6 && (
              <input
                aria-label="Find pool"
                placeholder="Find a pool"
                value={poolQuery}
                onChange={(e) => setPoolQuery(e.target.value)}
              />
            )}
            {data.categories
              .filter((name) =>
                name.toLowerCase().includes(poolQuery.toLowerCase()),
              )
              .slice(0, 8)
              .map((name) => (
                <button
                  key={name}
                  className={`nav-item ${category === name ? "active" : ""}`}
                  title={name}
                  aria-pressed={category === name}
                  onClick={() => filterByPool(category === name ? "" : name)}
                >
                  <span
                    className={`pool-dot category-tag ${tones.get(name.toLowerCase())}`}
                  >
                    ●
                  </span>
                  <span className="pool-name">{name}</span>
                  {poolCounts.get(name) !== undefined && (
                    <span className="nav-count">{poolCounts.get(name)}</span>
                  )}
                </button>
              ))}
          </nav>
        )}
      </aside>
      <main className="workspace">
        <header className="topbar">
          <div className="topbar-leading">
            <SidebarToggle
              collapsed={sidebarCollapsed}
              onToggle={() => {
                const next = !sidebarCollapsed;
                setSidebarCollapsed(next);
                rememberSidebarCollapsed(next);
              }}
            />
            <span className="breadcrumb">Library</span>
          </div>
          <div className="top-actions">
            {embedded &&
              hostState.canFullscreen &&
              hostState.displayMode !== "fullscreen" && (
                <button
                  onClick={() =>
                    void requestEmbeddedFullscreen().catch((e) =>
                      setError(message(e)),
                    )
                  }
                >
                  Expand library
                </button>
              )}
            {!embedded && (
              <button
                className="icon-button"
                title="Settings"
                aria-label="Settings"
                onClick={() => setSettingsPage("home")}
              >
                <Settings size={18} />
              </button>
            )}
            <button
              className="primary"
              title="New drop"
              aria-label="New drop"
              onClick={() => {
                setHostDraft(undefined);
                setSharedCapture(undefined);
                setAdding(true);
              }}
            >
              <Plus size={17} />
              <span className="new-drop-label">New drop</span>
            </button>
          </div>
        </header>
        <section className="library-content">
          {pendingPresentation && (
            <p className="onboarding-notice" role="status">
              A new ChatGPT result is ready. Close your current drop or draft
              before opening it.{" "}
              <button
                disabled={adding || Boolean(selected)}
                onClick={() => applyPresentation.current(pendingPresentation)}
              >
                Open latest ChatGPT result
              </button>
            </p>
          )}
          {embedded && !known && !loading && !error && (
            <p className="onboarding-notice">
              Ask ChatGPT to find or save a drop, or{" "}
              <button onClick={refresh}>Browse library</button>.
            </p>
          )}
          <div className="section-heading">
            <div className="view-heading">
              <h1>
                {viewName(view)}
                {known && <span className="heading-count">{data.total}</span>}
              </h1>
              <label className="mobile-view">
                <select
                  aria-label="Library view"
                  value={view}
                  onChange={(e) =>
                    changeView(e.target.value as (typeof views)[number])
                  }
                >
                  {views.map((value) => (
                    <option key={value} value={value}>
                      {viewName(value)}
                    </option>
                  ))}
                </select>
                <ChevronDown size={17} aria-hidden="true" />
              </label>
            </div>
            <div className="heading-actions">
              <LayoutSwitcher
                value={layout}
                onChange={(value) => {
                  setLayout(value);
                  rememberLayout(value);
                }}
              />
            </div>
          </div>
          {view === "Trash" && (
            <p className="trash-notice">
              Drops in Trash are permanently deleted after 7 days.
            </p>
          )}
          {query && data.searchNotice && !loading && !error && (
            <p className="field-note" role="status">
              {data.searchNotice}
              {Boolean(data.searchIndex?.pending) && (
                <>
                  {" "}
                  <button onClick={refresh}>Refresh results</button>
                </>
              )}
            </p>
          )}
          <form
            id="search-form"
            className="filters"
            onSubmit={(event) => {
              event.preventDefault();
              setRequestedSearchMode(modeDraft);
              setQuery(searchDraft.trim());
              setOffset(0);
              refresh();
            }}
          >
            <label className="search">
              <Search size={18} />
              <input
                aria-label="Search your library"
                placeholder="Search drops"
                title="Search your saved text. AI search is optional in Settings."
                value={searchDraft}
                maxLength={300}
                onChange={(e) => {
                  setSearchDraft(e.target.value);
                }}
              />
              {query &&
              searchDraft.trim() === query &&
              modeDraft === requestedSearchMode ? (
                <button
                  type="button"
                  className="icon-button"
                  aria-label="Clear search"
                  title="Clear search"
                  onClick={() => {
                    setQuery("");
                    setSearchDraft("");
                    setOffset(0);
                    setHasRequestedSearch(true);
                  }}
                >
                  <X size={15} />
                </button>
              ) : (
                <button
                  className="icon-button"
                  type="submit"
                  aria-label="Run search"
                  title="Search"
                  disabled={loading}
                >
                  <ArrowRight size={17} />
                </button>
              )}
            </label>
            <button
              type="button"
              className="filter-toggle"
              aria-expanded={filtersOpen}
              aria-controls="search-options"
              aria-label="Filters"
              title={
                data.aiAvailable && data.aiSearchEnabled
                  ? "Filters and search mode"
                  : "Filters"
              }
              onClick={() => setFiltersOpen((open) => !open)}
            >
              <SlidersHorizontal size={18} aria-hidden="true" />
              <span>Filters</span>
            </button>
          </form>
          {(searchDraft.trim() !== query ||
            modeDraft !== requestedSearchMode) && (
            <p className="pending-query" role="status">
              Showing {query ? `“${query}”` : "current results"}. Press Enter to
              apply changes.
            </p>
          )}
          {filters.length > 0 && (
            <div className="search-scope" aria-label="Active filters">
              {filters.map((filter) => (
                <button
                  type="button"
                  className="filter-chip"
                  key={filter.label}
                  aria-label={`Remove filter ${filter.label}`}
                  onClick={() => {
                    filter.remove();
                    setOffset(0);
                    setHasRequestedSearch(true);
                  }}
                >
                  {filter.label}
                  <X size={13} aria-hidden="true" />
                </button>
              ))}
            </div>
          )}
          <div
            id="search-options"
            className="search-options"
            hidden={!filtersOpen}
          >
            {data.aiAvailable && data.aiSearchEnabled && (
              <label>
                Search mode
                <select
                  value={modeDraft}
                  onChange={(e) =>
                    setModeDraft(e.target.value as typeof modeDraft)
                  }
                >
                  <option value="keyword">Keyword only</option>
                  <option value="hybrid">Keyword + AI</option>
                  <option value="semantic">AI meaning</option>
                </select>
              </label>
            )}
            <div className="form-grid">
              <PoolFilter
                categories={data.categories}
                value={category}
                tones={tones}
                onChange={filterByPool}
              />
              {filtersOpen && (
                <TagFilter
                  key={view}
                  data={data}
                  view={view}
                  value={tag}
                  onChange={(name) => {
                    setTag(name);
                    setOffset(0);
                    setHasRequestedSearch(true);
                  }}
                />
              )}
              <label>
                Created from
                <input
                  type="date"
                  value={after.slice(0, 10)}
                  max={before.slice(0, 10) || undefined}
                  onChange={(e) => {
                    setAfter(e.target.value);
                    setOffset(0);
                    setHasRequestedSearch(true);
                  }}
                />
              </label>
              <label>
                Created through
                <input
                  type="date"
                  value={before.slice(0, 10)}
                  min={after.slice(0, 10) || undefined}
                  onChange={(e) => {
                    setBefore(e.target.value);
                    setOffset(0);
                    setHasRequestedSearch(true);
                  }}
                />
              </label>
            </div>
            <button form="search-form" type="submit">
              Apply search
            </button>
            <button type="button" onClick={clearFilters}>
              Clear filters
            </button>
          </div>
          {!embedded &&
            view !== "Trash" &&
            guide.state &&
            !guide.state.dismissed && (
              <details className="guide-compact">
                <summary>
                  Getting started ·{" "}
                  {guide.state.firstDrop
                    ? "Find a saved idea"
                    : "Save your first idea"}
                </summary>
                <GettingStarted
                  guide={guide}
                  onSave={() => {
                    setHostDraft(undefined);
                    setSharedCapture(undefined);
                    setAdding(true);
                  }}
                  onFind={(title) => {
                    setSearchDraft(title);
                    setQuery(title);
                    setView("All drops");
                    setCategory("");
                    setTag("");
                    setAfter("");
                    setBefore("");
                    setRequestedSearchMode("keyword");
                    setModeDraft("keyword");
                    setOffset(0);
                    refresh();
                    document
                      .querySelector<HTMLInputElement>(
                        'input[aria-label="Search your library"]',
                      )
                      ?.focus();
                  }}
                />
              </details>
            )}
          <div
            role="status"
            className="result-status"
            data-message={Boolean(notice)}
          >
            {notice}{" "}
            {undo && <button onClick={() => void restore(undo)}>Undo</button>}
            {loading && known ? (
              " Updating…"
            ) : known ? (
              <span className="sr-only">
                {data.total} {data.total === 1 ? "result" : "results"}
              </span>
            ) : null}
          </div>
          <Alert text={embedded ? hostState.error || error : error} />
          {(error || (embedded && hostState.error)) && (
            <button
              onClick={() => {
                if (embedded && hostState.status === "error")
                  void connectEmbedded().catch(() => undefined);
                else refresh();
              }}
            >
              Retry
            </button>
          )}
          {loading && !known ? (
            <div className="loading">
              <Busy />
            </div>
          ) : !known ? null : data.items.length ? (
            <>
              {layout === "standard" && (
                <div className="list-labels">
                  <span>DROP</span>
                  <span>{view === "Trash" ? "DELETES" : "CREATED"}</span>
                  <span aria-hidden="true"></span>
                </div>
              )}
              <div className={`item-list layout-${layout}`}>
                {data.items.map((item) => {
                  const host = safeHost(item.sourceUrl);
                  const poolClass = `category-tag ${tones.get(item.category.trim().toLowerCase()) ?? ""}`;
                  return (
                    <div key={item.id} className="item-row">
                      <div className="item-open">
                        <button
                          type="button"
                          className="open-drop"
                          aria-label={item.title}
                          title={item.title}
                          onClick={() => {
                            setHostDetail(undefined);
                            openDrop(item.id);
                          }}
                        />
                        {layout !== "compact" && (
                          <DropPreview
                            sourceId={item.sourceId}
                            hasImage={item.hasImage}
                            host={host}
                            enabled={!embedded}
                            size={layout === "icon" ? "grid" : "list"}
                          />
                        )}
                        <span className="item-copy">
                          <span className="item-title" aria-hidden="true">
                            {item.title}
                          </span>
                          {layout === "standard" && (
                            <span className="item-summary">
                              {dropSummary(item)}
                            </span>
                          )}
                          {layout === "standard" && query && item.matchType && (
                            <span className="match-evidence">
                              {item.matchType === "semantic"
                                ? "Related meaning"
                                : item.matchType === "both"
                                  ? "Text and meaning match"
                                  : "Text match"}
                              {item.matchSnippet
                                ? ` · ${item.matchSnippet}`
                                : ""}
                            </span>
                          )}
                          <span className="tags">
                            {item.trashedAt ? (
                              <span className={poolClass} title={item.category}>
                                {item.category}
                              </span>
                            ) : (
                              <button
                                type="button"
                                className={`${poolClass} move-trigger`}
                                title={`Move from ${item.category} to another pool`}
                                aria-label={`Change pool for ${item.title}, currently ${item.category}`}
                                aria-haspopup="dialog"
                                disabled={bookmarkBusy === item.id}
                                onClick={() => setMoving(item)}
                              >
                                <span>{item.category}</span>
                                <ChevronDown size={12} aria-hidden="true" />
                              </button>
                            )}
                            {item.sourceUrl && (
                              <span className="host">{host}</span>
                            )}
                            {item.fileType && (
                              <span className="file-kind">{item.fileType}</span>
                            )}
                            {item.deleteAfter && (
                              <span className="deadline">
                                Deletes {deletionDate(item.deleteAfter)}
                              </span>
                            )}
                            {layout === "standard" && item.tags.length > 0 && (
                              <>
                                <span className="item-tags">
                                  {item.tags
                                    .slice(0, 3)
                                    .map((tag) => `#${tag}`)
                                    .join("  ")}
                                </span>
                                <span className="tag-count">
                                  <Tags size={13} aria-hidden="true" />
                                  <span className="sr-only">Tags </span>
                                  {item.tags.length}
                                </span>
                              </>
                            )}
                          </span>
                        </span>
                        {layout === "standard" && (
                          <span
                            className="item-date"
                            title={
                              item.deleteAfter
                                ? deletionDate(item.deleteAfter)
                                : undefined
                            }
                          >
                            {date(item.deleteAfter ?? item.createdAt)}
                          </span>
                        )}
                      </div>
                      {item.trashedAt ? (
                        <button
                          className="restore-row"
                          onClick={() => void restore(item)}
                        >
                          Restore
                        </button>
                      ) : (
                        <SaveRibbon
                          name={item.title}
                          saved={item.isSaved}
                          disabled={bookmarkBusy !== null}
                          onClick={() => void toggleBookmark(item)}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
              {(offset > 0 || data.total > pageSize) && (
                <div className="pagination">
                  <span>
                    {offset + 1}-{Math.min(offset + pageSize, data.total)} of{" "}
                    {data.total}
                  </span>
                  <div className="actions">
                    <button
                      disabled={offset === 0}
                      onClick={() => {
                        setOffset((v) => Math.max(0, v - pageSize));
                        setHasRequestedSearch(true);
                      }}
                    >
                      Previous
                    </button>
                    <button
                      disabled={offset + pageSize >= data.total}
                      onClick={() => {
                        setOffset((v) => v + pageSize);
                        setHasRequestedSearch(true);
                      }}
                    >
                      Next
                    </button>
                  </div>
                </div>
              )}
            </>
          ) : emptyTrash ? (
            <div className="empty">
              <span className="empty-icon">
                <FolderOpen size={32} />
              </span>
              <h2>Trash is empty</h2>
              <p>There are no drops to restore.</p>
            </div>
          ) : (
            <div className="empty">
              <span className="empty-icon">
                <FolderOpen size={32} />
              </span>
              <h2>
                {hasSearch
                  ? "No matching drops"
                  : total
                    ? "Nothing here just yet."
                    : "Your next good idea goes here."}
              </h2>
              <p>
                {hasSearch
                  ? query
                    ? `No results for “${query}” in this search scope.`
                    : "No drops match these filters."
                  : total
                    ? "No drops match this view."
                    : "Keep the link. Save the screenshot. Come back to it."}
              </p>
              {hasScopeFilters && (
                <button onClick={searchAllDrops}>Search all drops</button>
              )}
              {!hasSearch && !total && (
                <form
                  className="quick-note"
                  onSubmit={(e) => {
                    e.preventDefault();
                    setSharedCapture({ title: "", url: "", text: quick });
                    setAdding(true);
                  }}
                >
                  <input
                    aria-label="Note or link"
                    value={quick}
                    onChange={(e) => setQuick(e.target.value)}
                    placeholder="Note or link, like a recipe to try"
                    maxLength={50000}
                  />
                  <button disabled={!quick.trim()}>Review</button>
                </form>
              )}
              {query && (
                <button
                  onClick={() => {
                    setQuery("");
                    setSearchDraft("");
                    setOffset(0);
                    refresh();
                  }}
                >
                  Clear search
                </button>
              )}
            </div>
          )}
        </section>
        <footer className="footer">
          <span>drop it. pick it up later.</span>
          {!embedded && (
            <nav aria-label="Library help">
              <a href="/about">About</a>
              <a href="/support">Support</a>
              <a href="/privacy">Privacy</a>
            </nav>
          )}
          <span>
            <span className="online-dot" />
            Private library
          </span>
        </footer>
      </main>
      {moving && (
        <MovePool
          item={moving}
          categories={data.categories}
          tones={tones}
          onClose={() => setMoving(null)}
          onConflict={() => {
            setMoving(null);
            setNotice(
              "This drop changed. Check its latest pool and try again.",
            );
            refresh();
          }}
          onMoved={(name) => {
            setMoving(null);
            setUndo(null);
            setNotice(`Moved to ${name}.`);
            refresh();
          }}
        />
      )}
      {adding && (
        <Capture
          categories={data.categories}
          aiAvailable={data.aiAvailable}
          pageAvailable={Boolean(data.pageAvailable)}
          initial={hostDraft}
          shared={sharedCapture}
          onOpenExisting={openDrop}
          onClose={() => {
            setAdding(false);
            setHostDraft(undefined);
            setSharedCapture(undefined);
          }}
          onSaved={(item) => {
            setQuick("");
            setAdding(false);
            setHostDraft(undefined);
            setSharedCapture(undefined);
            setHostDetail(undefined);
            refresh();
            openDrop(item.id);
          }}
        />
      )}
      {selected && (
        <Detail
          categories={data.categories}
          key={selected}
          id={selected}
          initialDetail={
            hostDetail?.item.id === selected ? hostDetail : undefined
          }
          onClose={closeDrop}
          onRestore={restoreDrop}
          dirtyRef={detailDirty}
          onTrashed={(id, revision) => {
            setUndo({ id, revision });
            setNotice("Moved to Trash.");
          }}
          onChange={refresh}
        />
      )}
      {settingsPage && !embedded && (
        <React.Suspense fallback={<Busy />}>
          <SettingsPanel
            initialPage={settingsPage}
            onGettingStarted={async () => {
              await guide.act("reopen");
              setSettingsPage(null);
              setView("All drops");
              requestAnimationFrame(() => {
                const details =
                  document.querySelector<HTMLDetailsElement>(".guide-compact");
                if (details) {
                  details.open = true;
                  details.scrollIntoView({ block: "nearest" });
                }
              });
            }}
            onClose={() => setSettingsPage(null)}
            onChanged={refresh}
            onSignedOut={(notice) => {
              setSettingsPage(null);
              onLogout(notice);
            }}
          />
        </React.Suspense>
      )}
    </div>
  );
}

export { Library };
