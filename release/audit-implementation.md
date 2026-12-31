# Drop It audit implementation

Branch `drop-it-improvements` starts at `7cb7cf0` on upstream main. The changes preserve one service and the existing data model. This record describes local verification with synthetic data. No production deploy, data conversion or provider setting change is included.

## What changed

| Audit | Implementation | Where to verify |
| --- | --- | --- |
| 01 | New writes validate the serialized link and lowercased tags. Bounded historical readers preserve expanded Unicode values and fragments. | `shared/schema.ts`, `shared/portable.ts`, `tests/portability.test.ts` |
| 02 | The share target inserts escaped content literally, including dollar signs. Shares open an unsaved draft. | `server/app.ts`, `tests/launch-http.test.ts` |
| 03 | Chrome compares canonical links when saving a retrieval. Host-only URLs work, and fragments survive. | `extension/capture.js`, `tests/extension-client.test.ts` |
| 04 | Changing source invalidates the previous duplicate approval. A retry of an uncertain save keeps its request identity. | `web/capture.tsx`, `extension/controller.js`, `tests/library-journey.html` |
| 05 | Suggestions are optional. Automatic preparation requires a device preference. Manual capture remains available during a delay or failure. Canceling a web request propagates to the provider where supported. | `web/capture.tsx`, `extension/popup.js`, `tests/ai.test.ts` |
| 06 | Semantic and hybrid continuation checks the ordered result, scope and permission generation. A changed ranking triggers a visible restart from page one. | `server/semantic.ts`, `tests/scalable-search.test.ts` |
| 07 | Search checks the scoped query cache before embedding. The worker yields after a batch and leaves capacity for interactive work. | `server/library.ts`, `server/search-index.ts` |
| 08 | List previews carry bounded text and pool suggestions. Transcriptions load on open. MCP originals require an explicit request with fresh owner checks. The current widget also accepts prior search responses. | `server/item-views.ts`, `shared/mcp-results.ts`, `tests/widget-lifecycle.test.ts` |
| 09 | A widget without a search result offers Browse library. Host updates protect edits, preserve draft notices and avoid assuming a zero total. | `web/embedded.ts`, `web/library.tsx` |
| 10 | The library keeps capture and search above the compact setup guide. Settings shows a recovery reminder in the Account & recovery row only when needed. | `web/library.tsx`, `web/settings.tsx` |
| 11 | Capture opens on a focused note or link. File attachment, local title suggestions and direct save work without AI. | `web/capture.tsx`, `tests/capture-title.test.ts` |
| 12 | Pending text is distinguished from the applied query. Active filters are visible and removable. The browser starts in Keyword mode. | `web/library.tsx` |
| 13 | Refresh keeps existing rows mounted. Bookmark actions preserve focus and announce changes. | `web/library.tsx`, `tests/library-journey.html` |
| 14 | Bookmarks, pools, source hosts, file types, readable phone controls, combined editing, Trash deadlines, Restore and Undo share the revised layout. | `web/detail.tsx`, `web/workspace.css` |
| 15 | Settings has direct sections and sign-out. Detail links follow browser history. Shared drafts stay on the current page during password sign-in. | `web/settings.tsx`, `web/auth.tsx`, `web/library.tsx` |
| 16 | Authentication, capture, detail, settings, library and UI primitives now have separate modules. HTTP library routes, query projections, import batches and operational reporting have distinct owners. | `web/main.tsx`, `server/library-routes.ts`, `server/import-batches.ts` |
| 17 | Imports batch source lookups and inserts. Text-only imports avoid file-capacity locking. Bookmark-only writes check the revision without recomputing library usage. | `server/portability.ts`, `server/library.ts`, `tests/postgres-scale.ts` |
| 18 | Thumbnail admission precedes original reads. A separate bounded preview budget protects ordinary API traffic. No persisted variants were added without storage and load evidence. | `server/thumbnails.ts`, `tests/image-decode.test.ts`, `tests/launch-http.test.ts` |
| 19 | Browser assets are fingerprinted and cacheable. Settings and the host SDK load separately. HTML and private data remain uncached. The standalone widget retains the v6 resource alias. Colors, font, spacing and focus use shared CSS. | `vite.config.ts`, `shared/brand.css`, `web/pool-colors.ts` |
| 20 | Production reports aggregate route timings, search fallback, queue age, storage and cleanup counts. PostgreSQL serializes migrations. Bounded cleanup leaves expiry checks on reads. | `server/operations.ts`, `server/db.ts`, `server/maintenance.ts` |
| 21 | The Docker build includes ZIP and extension inputs. CI adds browser, PostgreSQL and clean package jobs. The runbook separates local recovery evidence from a timed managed drill. | `.github/workflows/check.yml`, [Operations](operations-runbook.md) |

## Measured locally

| Synthetic case | Audit baseline | Branch |
| --- | ---: | ---: |
| Preview of 100 text drops, application database calls | 101 | 2 |
| Apply of 100 text drops, application database calls | 206 | 7 |
| 30 rows with 50,000 reviewed ASCII characters each, raw JSON bytes | 1,514,073 | 19,564 |

The PostgreSQL 16 scale fixture imports into a fresh owner alongside another owner's upload. Two runs gave the following ranges. Apply includes waiting for the concurrent upload. These local timings do not predict hosted latency.

| Drops | Preview | Apply |
| ---: | ---: | ---: |
| 100 | 16–21 ms | 10–13 ms |
| 1,000 | 91–218 ms | 85–127 ms |
| 10,000 | 572–2,159 ms | 827–1,226 ms |

The browser build emits 1.28 kB HTML, 425.28 kB main JavaScript and 34.22 kB CSS before compression, plus separately cached icons. Settings adds 19.24 kB on demand. A conditional asset request returned 304. The self-contained widget grew from the audit’s 662.98 kB to 751.76 kB (245.31 kB gzip). Track this cost separately from website navigation.

## Verification and release limits

1. Run `npm run check` for lint, type checking, both web builds, extension packaging and the test suite. Build the Dockerfile from the allowlisted context and verify the ZIP root manifest and both HTML outputs.
2. Use `DROP_IT_PG_BIN` with a disposable PostgreSQL 16 installation containing pgvector and pg_trgm. Run `node --import tsx tests/postgres-portability.ts`, `npm run test:postgres-auth` and `node --import tsx tests/postgres-scale.ts`. Local verification included 5 portability and 10 authentication/recovery checks, forced termination before and after commit, a stalled export disconnect, dump/restore and service startup on restored data.
3. Run `node --import tsx tests/onboarding-preview.ts` and open the fixture’s `/verification` page in an isolated browser. It self-checks save, combined edit, Back, layout, bookmark focus and duplicate reset. Use the [widget harness](../tests/widget-fixture/README.md) and [extension preview](../extension/README.md) to check host hydration, filtered paging, connection and capture. These checks use synthetic adapters. Test native extension installation, an actual ChatGPT host, a screen reader and physical mobile sharing separately.
4. Before release, confirm the reviewed commit and hosted CI outcome, run a managed recovery drill and measure mixed workloads on constrained staging infrastructure. Keep provider calls opt-in. Record the actual live revision separately. The branch does not change the trigger on main or provision infrastructure.
