import {
  selection,
  exportSelection,
  browseSelection,
  searchSelection,
  withEvidence,
  type SearchItem,
} from "./item-views.js";
import { createHash, randomUUID } from "node:crypto";
import sharp from "sharp";
import { imageDecodeOptions, withImageDecode } from "./image-decode.js";
import type { Database, Queryable } from "./db.js";
import {
  saveSchema,
  searchSchema,
  updateSchema,
  deleteSchema,
  idSchema,
  categorySchema,
  draftSchema,
  draftResultSchema,
  preferencesSchema,
  storageSchema,
  type Item,
  type Source,
  type SearchResult,
  type SearchInput,
  type CaptureDraftResult,
} from "../shared/schema.js";
import { pageSnapshotSchema, type PageSnapshot } from "../shared/page.js";
import { publicPageUrl, type PageExtractor } from "./page-extraction.js";
import { AppError } from "./errors.js";
import type { AIProvider } from "./ai.js";
import {
  embeddingVersion,
  indexSearchBatch,
  normalizedVector,
  requireSearchPermission,
  searchIndexStatus,
  semanticPage,
} from "./semantic.js";
import { SearchIndexer } from "./search-index.js";
import { searchScope, scopeFilter, literalPattern } from "./search-scope.js";
import { validateUpload } from "./uploads.js";
import { isImageMime } from "../shared/files.js";

export const digest = (value: string | Buffer) =>
  createHash("sha256").update(value).digest("hex");
export const normalizeSourceUrl = (value: string) => {
  if (!value) return "";
  const url = new URL(value);
  url.hash = "";
  return url.href;
};
export type LibraryLimits = {
  ownerAttachmentBytes: number;
  ownerDropCount: number;
  ownerTextBytes: number;
  serviceAttachmentBytes: number;
  aiConcurrent: number;
  aiStartsPerMinute: number;
};
export const defaultLibraryLimits: LibraryLimits = {
  ownerAttachmentBytes: 250 * 1024 ** 2,
  ownerDropCount: 10000,
  ownerTextBytes: 25 * 1024 ** 2,
  serviceAttachmentBytes: 3 * 1024 ** 3,
  aiConcurrent: 4,
  aiStartsPerMinute: 120,
};
// A source reference is eligible until its exact deadline. A new upload may be
// used before its first save for 24 hours; old/expired references cannot turn
// an attachment back into an abandoned upload and renew that grace period.
const eligibleAttachment = `(
  EXISTS(SELECT 1 FROM sources s JOIN items i ON i.owner=s.owner AND i.source_id=s.id
    WHERE s.owner=a.owner AND s.attachment_id=a.id
    AND (i.trashed_at IS NULL OR i.trashed_at > clock_timestamp()-interval '7 days'))
  OR (a.created_at > clock_timestamp()-interval '24 hours'
    AND NOT EXISTS(SELECT 1 FROM sources s WHERE s.owner=a.owner AND s.attachment_id=a.id))
)`;
type ExportSourceRow = Pick<
  Source,
  "id" | "originalText" | "url" | "createdAt" | "filename" | "mime"
> & {
  attachmentId: string | null;
  fileBytes: number | null;
  sha256: string | null;
};
export class Library {
  readonly limits: LibraryLimits;
  readonly searchIndexer: SearchIndexer;
  constructor(
    readonly db: Database,
    private readonly ai?: AIProvider,
    limits: Partial<LibraryLimits> = {},
    private readonly resolveAI?: (
      owner: string,
    ) => Promise<AIProvider | undefined>,
    private readonly pageExtractor?: PageExtractor,
  ) {
    this.limits = { ...defaultLibraryLimits, ...limits };
    this.searchIndexer = new SearchIndexer(db, (owner, run) =>
      this.withAI(owner, run, true),
    );
    for (const value of Object.values(this.limits))
      if (!Number.isSafeInteger(value) || value < 1)
        throw new Error("Library limits must be positive safe integers.");
  }
  // One Library instance owns all tenants in the single-process deployment.
  private readonly serviceAI = { start: 0, count: 0, busy: 0 };
  // Bounded, short-lived query vectors let an existing search page refresh
  // while its owner is indexing. Keys contain a digest, never the query text.
  private readonly searchQueries = new Map<
    string,
    { epoch: number; vector: number[]; expires: number }
  >();
  private readonly aiUsage = new Map<
    string,
    { start: number; count: number; busy: boolean }
  >();
  get aiAvailable() {
    return Boolean(this.ai);
  }
  async aiForOwner(owner: string) {
    return this.resolveAI ? this.resolveAI(owner) : this.ai;
  }
  async profile(owner: string) {
    const { rows } = await this.db.query<{
      id: string;
      username: string | null;
    }>("SELECT id,username FROM users WHERE id=$1", [idSchema.parse(owner)]);
    if (!rows[0]) throw new AppError(404, "NOT_FOUND", "Account unavailable.");
    return rows[0];
  }
  async preferences(owner: string) {
    const { rows } = await this.db.query<{ aiSearchEnabled: boolean }>(
      'SELECT ai_search_enabled AS "aiSearchEnabled" FROM users WHERE id=$1',
      [idSchema.parse(owner)],
    );
    if (!rows[0]) throw new AppError(404, "NOT_FOUND", "Account unavailable.");
    return preferencesSchema.parse(rows[0]);
  }
  async setPreferences(owner: string, input: unknown) {
    const value = preferencesSchema.parse(input);
    return this.db.transaction(async (tx) => {
      const { rows } = await tx.query(
        "UPDATE users SET ai_search_epoch=ai_search_epoch+CASE WHEN ai_search_enabled<>$2 THEN 1 ELSE 0 END,ai_search_enabled=$2 WHERE id=$1 RETURNING id",
        [idSchema.parse(owner), value.aiSearchEnabled],
      );
      if (!rows.length)
        throw new AppError(404, "NOT_FOUND", "Account unavailable.");
      if (!value.aiSearchEnabled) {
        for (const key of this.searchQueries.keys())
          if (key.startsWith(`${owner}:`)) this.searchQueries.delete(key);
        await tx.query("DELETE FROM item_embeddings WHERE owner=$1", [owner]);
        await tx.query("DELETE FROM search_index_jobs WHERE owner=$1", [owner]);
      }
      return value;
    });
  }
  async storage(owner: string, tx: Queryable = this.db) {
    idSchema.parse(owner);
    const { rows } = await tx.query<Record<string, string>>(
      `SELECT
      (SELECT count(*) FROM items WHERE owner=$1) AS drops,
      COALESCE((SELECT sum(octet_length(title)+octet_length(summary)+octet_length(category)
        +octet_length(array_to_string(tags,''))+octet_length(notes)+COALESCE(octet_length(reviewed_transcription),0)) FROM items WHERE owner=$1),0)
      +COALESCE((SELECT sum(octet_length(original_text)+octet_length(url)+COALESCE(octet_length(page_snapshot::text),0)) FROM sources WHERE owner=$1),0)
      +COALESCE((SELECT sum(octet_length(original_text)) FROM attachments WHERE owner=$1),0) AS text,
      COALESCE(sum(octet_length(a.bytes)),0) AS attachments,
      COALESCE(sum(octet_length(a.bytes)) FILTER(WHERE state.active),0) AS active,
      COALESCE(sum(octet_length(a.bytes)) FILTER(WHERE NOT state.active AND state.trash),0) AS trash,
      COALESCE(sum(octet_length(a.bytes)) FILTER(WHERE NOT state.used),0) AS abandoned,
      COALESCE(sum(octet_length(a.bytes)) FILTER(WHERE state.used AND NOT state.active AND NOT state.trash),0) AS expired
      FROM attachments a CROSS JOIN LATERAL (SELECT
        EXISTS(SELECT 1 FROM sources s JOIN items i ON i.owner=s.owner AND i.source_id=s.id WHERE s.owner=a.owner AND s.attachment_id=a.id AND i.trashed_at IS NULL) AS active,
        EXISTS(SELECT 1 FROM sources s JOIN items i ON i.owner=s.owner AND i.source_id=s.id WHERE s.owner=a.owner AND s.attachment_id=a.id AND i.trashed_at>clock_timestamp()-interval '7 days') AS trash,
        EXISTS(SELECT 1 FROM sources s WHERE s.owner=a.owner AND s.attachment_id=a.id) AS used
      ) state WHERE a.owner=$1`,
      [owner],
    );
    const row = rows[0];
    return storageSchema.parse({
      attachmentBytes: Number(row.attachments),
      activeBytes: Number(row.active),
      trashBytes: Number(row.trash),
      abandonedBytes: Number(row.abandoned),
      expiredBytes: Number(row.expired),
      attachmentLimitBytes: this.limits.ownerAttachmentBytes,
      dropCount: Number(row.drops),
      dropLimit: this.limits.ownerDropCount,
      textBytes: Number(row.text),
      textLimitBytes: this.limits.ownerTextBytes,
    });
  }
  private async capacityUsage(owner: string, tx: Queryable) {
    // Writes need aggregate bounds only; avoid the per-file presentation
    // breakdown on every save or edit.
    const { rows } = await tx.query<{
      drops: string;
      text: string;
      attachments: string;
    }>(
      `SELECT
      (SELECT count(*) FROM items WHERE owner=$1) AS drops,
      COALESCE((SELECT sum(octet_length(title)+octet_length(summary)+octet_length(category)
        +octet_length(array_to_string(tags,''))+octet_length(notes)+COALESCE(octet_length(reviewed_transcription),0)) FROM items WHERE owner=$1),0)
      +COALESCE((SELECT sum(octet_length(original_text)+octet_length(url)+COALESCE(octet_length(page_snapshot::text),0)) FROM sources WHERE owner=$1),0)
      +COALESCE((SELECT sum(octet_length(original_text)) FROM attachments WHERE owner=$1),0) AS text,
      COALESCE((SELECT sum(octet_length(bytes)) FROM attachments WHERE owner=$1),0) AS attachments`,
      [owner],
    );
    return {
      drops: Number(rows[0].drops),
      text: Number(rows[0].text),
      attachments: Number(rows[0].attachments),
    };
  }
  private async checkOwnerCapacity(
    owner: string,
    tx: Queryable,
    previous?: { drops: number; text: number; attachments: number },
  ) {
    const usage = await this.capacityUsage(owner, tx);
    if (
      usage.drops > Math.max(this.limits.ownerDropCount, previous?.drops ?? 0)
    )
      throw new AppError(
        413,
        "DROP_QUOTA",
        "Your drop limit has been reached. Drops in Trash count until permanent deletion.",
      );
    if (usage.text > Math.max(this.limits.ownerTextBytes, previous?.text ?? 0))
      throw new AppError(
        413,
        "TEXT_QUOTA",
        "Your saved text limit has been reached.",
      );
    if (
      usage.attachments >
      Math.max(this.limits.ownerAttachmentBytes, previous?.attachments ?? 0)
    )
      throw new AppError(
        413,
        "QUOTA",
        "Your attachment storage limit has been reached. Review storage in Settings.",
      );
  }
  async discardUpload(owner: string, attachmentId: string) {
    idSchema.parse(owner);
    idSchema.parse(attachmentId);
    return this.db.transaction(async (tx) => {
      await tx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [owner]);
      const { rows } = await tx.query(
        `DELETE FROM attachments a WHERE a.owner=$1 AND a.id=$2
        AND NOT EXISTS(SELECT 1 FROM sources s WHERE s.owner=a.owner AND s.attachment_id=a.id) RETURNING id`,
        [owner, attachmentId],
      );
      return { discarded: rows.length > 0 };
    });
  }
  private async withAI<T>(
    owner: string,
    run: (ai: AIProvider) => Promise<T>,
    background = false,
  ) {
    const provider = await this.aiForOwner(owner);
    if (!provider)
      throw new AppError(
        503,
        "AI_UNAVAILABLE",
        "AI is not configured. Manual entry and keyword search are still available.",
      );
    const key = background ? `index:${owner}` : owner;
    const now = Date.now();
    if (now - this.serviceAI.start >= 60000) {
      this.serviceAI.start = now;
      this.serviceAI.count = 0;
    }
    if (
      this.serviceAI.busy >=
        Math.max(1, this.limits.aiConcurrent - Number(background)) ||
      (background && this.aiUsage.get(owner)?.busy) ||
      this.serviceAI.count >= this.limits.aiStartsPerMinute
    )
      throw new AppError(
        429,
        "AI_BUSY",
        "AI is busy. Try again shortly or use keyword search.",
      );
    for (const [id, usage] of this.aiUsage)
      if (!usage.busy && now - usage.start >= 60000) this.aiUsage.delete(id);
    const usage = this.aiUsage.get(key) ?? {
      start: now,
      count: 0,
      busy: false,
    };
    const other = this.aiUsage.get(background ? owner : `index:${owner}`);
    if (
      usage.busy ||
      usage.count + (other?.count ?? 0) >= (background ? 16 : 20)
    )
      throw new AppError(
        429,
        "AI_BUSY",
        "Please wait before starting another AI request.",
      );
    usage.count++;
    usage.busy = true;
    this.aiUsage.set(key, usage);
    this.serviceAI.busy++;
    this.serviceAI.count++;
    try {
      return await run(provider);
    } finally {
      usage.busy = false;
      this.serviceAI.busy--;
    }
  }
  async draft(
    owner: string,
    input: unknown,
    signal?: AbortSignal,
  ): Promise<CaptureDraftResult> {
    signal?.throwIfAborted();
    const { source, fetchPage } = draftSchema.parse(input);
    let retrieval: CaptureDraftResult["retrieval"];
    let retrievalNotice: string | undefined;
    if (fetchPage) {
      if (!source.url || source.attachmentId || source.retrievalId)
        throw new AppError(
          400,
          "PAGE_INPUT",
          "Retrieve a public link without a file attached.",
        );
      try {
        retrieval = await this.retrievePage(owner, source.url, signal);
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        retrievalNotice = error.message;
      }
    } else if (source.retrievalId) {
      retrieval = {
        id: source.retrievalId,
        snapshot: await this.pageForSave(owner, source, this.db),
      };
    }
    const fallbackDraft = () => ({
      title: retrieval?.snapshot.title || new URL(source.url).hostname,
      summary: "",
      category: "Uncategorized",
      tags: [],
      extractedText: "",
      sourceUrl: source.url,
    });
    // Do not send a rejected/private URL or failed retrieval to another provider.
    if (retrievalNotice) return { draft: fallbackDraft(), retrievalNotice };
    try {
      const result = await this.withAI(owner, async (ai) => {
        let image: string | undefined;
        let pdf: { filename: string; data: string } | undefined;
        let fileText = "";
        if (source.attachmentId) {
          const { rows } = await this.db.transaction(async (tx) => {
            await tx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [
              owner,
            ]);
            return tx.query<{
              bytes: Uint8Array;
              mime: string;
              filename: string;
              original_text: string;
            }>(
              `SELECT a.bytes,a.mime,a.filename,a.original_text FROM attachments a WHERE a.owner=$1 AND a.id=$2 AND ${eligibleAttachment} FOR UPDATE OF a`,
              [owner, source.attachmentId],
            );
          });
          if (!rows[0])
            throw new AppError(404, "NOT_FOUND", "Attachment unavailable.");
          if (isImageMime(rows[0].mime)) {
            const preview = await withImageDecode(() =>
              sharp(Buffer.from(rows[0].bytes), imageDecodeOptions)
                .rotate()
                .resize({
                  width: 1536,
                  height: 1536,
                  fit: "inside",
                  withoutEnlargement: true,
                })
                .jpeg({ quality: 85 })
                .timeout({ seconds: 5 })
                .toBuffer(),
            );
            image = `data:image/jpeg;base64,${preview.toString("base64")}`;
          } else if (rows[0].mime === "application/pdf") {
            pdf = {
              filename: rows[0].filename,
              data: `data:application/pdf;base64,${Buffer.from(rows[0].bytes).toString("base64")}`,
            };
          } else fileText = rows[0].original_text;
        }
        const { rows } = await this.db.query<{ category: string }>(
          "SELECT category FROM items WHERE owner=$1 AND (trashed_at IS NULL OR trashed_at>clock_timestamp()-interval '7 days') GROUP BY category ORDER BY count(*) DESC,category LIMIT 100",
          [owner],
        );
        const url = source.url ? new URL(source.url) : null;
        signal?.throwIfAborted();
        const draft = draftResultSchema.parse(
          await ai.draft(
            {
              text: (source.originalText || fileText).slice(0, 16000),
              url: url ? `${url.origin}${url.pathname}` : "",
              categories: rows.map((row) => categorySchema.parse(row.category)),
              image,
              pdf,
              page: retrieval?.snapshot,
            },
            signal,
          ),
        );
        draft.category = await this.canonicalCategory(
          owner,
          draft.category,
          this.db,
        );
        if (source.url) draft.sourceUrl = source.url;
        return { draft };
      });
      return {
        ...result,
        ...(retrieval ? { retrieval } : {}),
        ...(retrievalNotice ? { retrievalNotice } : {}),
      };
    } catch (error) {
      if (
        !fetchPage ||
        !(error instanceof AppError) ||
        !error.code.startsWith("AI_")
      )
        throw error;
      // A successful extraction is useful even when drafting is unavailable.
      return {
        draft: fallbackDraft(),
        ...(retrieval ? { retrieval } : {}),
        ...(retrievalNotice ? { retrievalNotice } : {}),
        draftNotice: error.message,
      };
    }
  }
  private pageBusy = new Set<string>();
  private async retrievePage(owner: string, url: string, signal?: AbortSignal) {
    publicPageUrl(url);
    if (!this.pageExtractor)
      throw new AppError(
        503,
        "PAGE_UNAVAILABLE",
        "Page retrieval is not configured. Keep the link or enter details manually.",
      );
    if (this.pageBusy.has(owner) || this.pageBusy.size >= 2)
      throw new AppError(
        429,
        "PAGE_LIMIT",
        "Page retrieval is busy. Try later or save manually.",
      );
    this.pageBusy.add(owner);
    const id = randomUUID();
    try {
      await this.db.transaction(async (tx) => {
        // Serialize admission across owners and processes; do not hold while fetching.
        await tx.query("SELECT pg_advisory_xact_lock(431713)");
        const { rows } = await tx.query<{
          minute: string;
          day: string;
          service_minute: string;
          service_day: string;
        }>(
          `SELECT
          count(*) FILTER (WHERE owner=$1 AND created_at>clock_timestamp()-interval '1 minute') AS minute,
          count(*) FILTER (WHERE owner=$1) AS day,
          count(*) FILTER (WHERE created_at>clock_timestamp()-interval '1 minute') AS service_minute,
          count(*) AS service_day FROM page_captures WHERE created_at>clock_timestamp()-interval '24 hours'`,
          [owner],
        );
        const r = rows[0];
        if (
          +r.minute >= 5 ||
          +r.day >= 30 ||
          +r.service_minute >= 30 ||
          +r.service_day >= 300
        )
          throw new AppError(
            429,
            "PAGE_LIMIT",
            "Page retrieval has reached its usage limit. Try later or save manually.",
          );
        await tx.query(
          "INSERT INTO page_captures(id,owner,url) VALUES($1,$2,$3)",
          [id, owner, url],
        );
      });
      const snapshot = pageSnapshotSchema.parse(
        await this.pageExtractor.extract(url, signal),
      );
      if (snapshot.requestedUrl !== url)
        throw new AppError(
          502,
          "PAGE_FAILED",
          "Page retrieval could not complete. Save manually or retry.",
        );
      await this.db.query(
        "UPDATE page_captures SET snapshot=$3 WHERE owner=$1 AND id=$2",
        [owner, id, JSON.stringify(snapshot)],
      );
      return { id, snapshot };
    } finally {
      this.pageBusy.delete(owner);
    }
  }
  private async pageForSave(
    owner: string,
    source: { url: string; retrievalId?: string; attachmentId?: string },
    tx: Queryable,
  ): Promise<PageSnapshot> {
    const { rows } = await tx.query<{ snapshot: unknown }>(
      "SELECT snapshot FROM page_captures WHERE owner=$1 AND id=$2 AND url=$3 AND snapshot IS NOT NULL AND created_at>clock_timestamp()-interval '24 hours'",
      [owner, source.retrievalId, source.url],
    );
    if (source.attachmentId || !rows[0])
      throw new AppError(
        400,
        "PAGE_EXPIRED",
        "The page snapshot expired or its link changed. Retrieve it again or save without it.",
      );
    return pageSnapshotSchema.parse(rows[0].snapshot);
  }
  private async canonicalCategory(
    owner: string,
    category: string,
    tx: Queryable,
  ) {
    const { rows } = await tx.query<{ category: string }>(
      "SELECT category FROM items WHERE owner=$1 AND lower(category)=lower($2) AND (trashed_at IS NULL OR trashed_at>clock_timestamp()-interval '7 days') ORDER BY created_at,id LIMIT 1",
      [owner, category],
    );
    return categorySchema.parse(rows[0]?.category ?? category);
  }
  async upload(
    owner: string,
    bytes: Buffer,
    declaredMime: string,
    name?: string,
  ) {
    const { mime, filename, originalText } = await validateUpload(
      bytes,
      declaredMime,
      name,
    );
    const id = randomUUID();
    await this.db.transaction(async (tx) => {
      // A shared row serializes aggregate quota checks across owners/processes.
      // Always acquire it before the owner lock (also used by import).
      await tx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [owner]);
      await tx.query("SELECT id FROM capacity_lock WHERE id=1 FOR UPDATE");
      const { rows } = await tx.query<{ size: string }>(
        "SELECT COALESCE(sum(octet_length(bytes)),0) AS size FROM attachments",
      );
      if (
        Number(rows[0].size) + bytes.length >
        this.limits.serviceAttachmentBytes
      )
        throw new AppError(
          503,
          "SERVICE_CAPACITY",
          "File storage is temporarily full. Try again later or contact support.",
        );
      await tx.query(
        "INSERT INTO attachments(id,owner,bytes,mime,digest,filename,original_text) VALUES($1,$2,$3,$4,$5,$6,$7)",
        [id, owner, bytes, mime, digest(bytes), filename, originalText],
      );
      await this.checkOwnerCapacity(owner, tx);
    });
    return { attachmentId: id, originalText };
  }
  async get(owner: string, id: string, tx: Queryable = this.db) {
    idSchema.parse(id);
    const { rows } = await tx.query<Item>(
      `${selection} WHERE i.owner=$1 AND i.id=$2 AND (i.trashed_at IS NULL OR i.trashed_at > clock_timestamp()-interval '7 days')`,
      [owner, id],
    );
    if (!rows[0])
      throw new AppError(404, "NOT_FOUND", "This item is no longer available.");
    const result = await tx.query<Source & { attachmentId: string | null }>(
      `SELECT s.id, s.original_text AS "originalText", s.page_snapshot AS "pageSnapshot", s.url, s.created_at AS "createdAt", s.attachment_id AS "attachmentId", s.attachment_id IS NOT NULL AS "hasFile", COALESCE(a.mime IN ('image/png','image/jpeg','image/webp'),false) AS "hasImage", a.filename,a.mime FROM sources s LEFT JOIN attachments a ON a.id=s.attachment_id AND a.owner=s.owner WHERE s.owner=$1 AND s.id=$2`,
      [owner, rows[0].sourceId],
    );
    return { item: rows[0], source: result.rows[0] };
  }
  async image(owner: string, sourceId: string) {
    const file = await this.file(owner, sourceId);
    if (!isImageMime(file.mime))
      throw new AppError(404, "NOT_FOUND", "Image unavailable.");
    return file;
  }
  async file(owner: string, sourceId: string) {
    const { rows } = await this.db.query<{
      bytes: Uint8Array;
      mime: string;
      filename: string;
    }>(
      `SELECT a.bytes,a.mime,a.filename FROM attachments a JOIN sources s ON s.attachment_id=a.id AND s.owner=a.owner WHERE s.owner=$1 AND s.id=$2
      AND EXISTS(SELECT 1 FROM items i WHERE i.owner=s.owner AND i.source_id=s.id AND (i.trashed_at IS NULL OR i.trashed_at > clock_timestamp()-interval '7 days'))`,
      [owner, idSchema.parse(sourceId)],
    );
    if (!rows[0]) throw new AppError(404, "NOT_FOUND", "File unavailable.");
    return {
      bytes: Buffer.from(rows[0].bytes),
      mime: rows[0].mime,
      filename: rows[0].filename,
    };
  }
  // Suggest across the whole active view, even when search results are paginated.
  async suggestedTags(owner: string, view: SearchInput["view"]) {
    const { filtered, params } = scopeFilter(
      owner,
      searchScope(searchSchema.parse({ view })),
    );
    const { rows } = await this.db.query<{ tag: string }>(
      `SELECT t.tag FROM items i CROSS JOIN LATERAL unnest(i.tags) AS t(tag)
       WHERE ${filtered} AND length(t.tag) BETWEEN 1 AND 40
       GROUP BY t.tag ORDER BY count(*) DESC, t.tag LIMIT 100`,
      params,
    );
    return rows
      .map((row) => row.tag)
      .filter(
        (tag) =>
          typeof tag === "string" && tag.length <= 40 && tag.trim().length > 0,
      );
  }
  async search(owner: string, input: unknown): Promise<SearchResult> {
    const q = searchSchema.parse(input);
    const { aiSearchEnabled } = await this.preferences(owner);
    const changed = () =>
      new AppError(
        409,
        "RESULTS_CHANGED",
        "Search results changed. Restart from the first page.",
      );
    if (
      q.offset &&
      q.query &&
      q.mode !== "keyword" &&
      !q.ranking &&
      aiSearchEnabled
    )
      throw changed();
    const keywordFallback = async (searchNotice: string) => {
      if (q.offset && q.ranking) throw changed();
      return {
        ...(await this.search(owner, { ...q, mode: "keyword" })),
        searchNotice,
      };
    };
    if (q.mode !== "keyword" && q.query && !aiSearchEnabled)
      return keywordFallback(
        "Showing keyword matches. AI search is turned off in Settings.",
      );
    if (q.mode === "hybrid" && q.query && !(await this.aiForOwner(owner)))
      return keywordFallback(
        "Showing keyword matches. AI search is unavailable.",
      );
    const scope = searchScope(q);
    const scoped = scopeFilter(owner, scope);
    const params = scoped.params;
    const where = [scoped.filtered];
    const add = (expression: string, value: unknown) => {
      params.push(value);
      where.push(expression.replace("?", `$${params.length}`));
    };
    const semantic = q.mode !== "keyword" && Boolean(q.query);
    const terms = q.query.toLowerCase().split(/\s+/).slice(0, 12);
    if (q.query && !semantic) {
      // Literal substring terms: SQL wildcards from input do not widen the search.
      for (const term of terms) {
        add("i.search_text LIKE ? ESCAPE '!'", literalPattern(term));
      }
    }
    const filtered = where.join(" AND ");
    const total = semantic
      ? { rows: [{ count: "0" }] }
      : await this.db.query<{ count: string }>(
          `SELECT count(*) FROM items i JOIN sources s ON s.id=i.source_id AND s.owner=i.owner WHERE ${filtered}`,
          params,
        );
    const resultParams = [...params];
    let order = "i.created_at DESC,i.id";
    if (q.query && !semantic) {
      resultParams.push(q.query.toLowerCase(), terms);
      const phrase = `$${params.length + 1}`;
      const termList = `$${params.length + 2}::text[]`;
      const matches = (expression: string) =>
        `(SELECT count(*) FROM unnest(${termList}) AS term WHERE strpos(lower(${expression}),term)>0) DESC`;
      order = [
        `(lower(i.title)=${phrase}) DESC`,
        `(strpos(lower(i.title),${phrase})>0) DESC`,
        matches("i.title"),
        matches("array_to_string(i.tags,' ')"),
        matches("i.summary"),
        matches(
          "concat_ws(' ',i.notes,concat_ws(' ',COALESCE(i.reviewed_transcription,s.original_text),s.page_snapshot->>'text'),s.url)",
        ),
        order,
      ].join(",");
    }
    let items: SearchItem[] = [];
    if (!semantic)
      ({ rows: items } = await this.db.query<SearchItem>(
        `${q.query ? searchSelection : browseSelection} WHERE ${filtered} ORDER BY ${order} LIMIT $${resultParams.length + 1} OFFSET $${resultParams.length + 2}`,
        [...resultParams, q.limit, q.offset],
      ));
    let resultTotal = Number(total.rows[0].count);
    let ranking: string | undefined;
    let searchIndex: SearchResult["searchIndex"];
    let searchNotice: string | undefined;
    if (semantic) {
      try {
        const cacheKey = `${owner}:${embeddingVersion}:${digest(q.query)}`;
        const runSearch = () =>
          this.withAI(owner, async (ai) => {
            const { rows } = await this.db.query<{ epoch: number }>(
              "SELECT ai_search_epoch AS epoch FROM users WHERE id=$1 AND ai_search_enabled=true",
              [owner],
            );
            if (!rows.length)
              throw new AppError(
                403,
                "AI_DISABLED",
                "AI search is turned off in Settings.",
              );
            const epoch = rows[0].epoch;
            // At most one 32-document batch is prepared on the request path.
            // Large/cold libraries continue in the resumable background worker.
            if (!this.aiUsage.get(`index:${owner}`)?.busy)
              await indexSearchBatch(this.db, ai, owner, scope, epoch);
            const status = await searchIndexStatus(this.db, owner, scope);
            if (status.pending)
              await this.searchIndexer.enqueue(owner, scope, epoch);
            await requireSearchPermission(this.db, owner, epoch);
            const [rawQuery] = await ai.embed([q.query]);
            const vector = normalizedVector(rawQuery);
            await requireSearchPermission(this.db, owner, epoch);
            const page = await semanticPage(
              this.db,
              owner,
              scope,
              epoch,
              vector,
              terms,
              q.mode === "hybrid",
              q.limit,
              q.offset,
            );
            if (this.searchQueries.size >= 128)
              this.searchQueries.delete(
                this.searchQueries.keys().next().value!,
              );
            this.searchQueries.set(cacheKey, {
              epoch,
              vector,
              expires: Date.now() + 5 * 60000,
            });
            return { page, status, epoch };
          });
        let result: Awaited<ReturnType<typeof runSearch>>;
        const cached = this.searchQueries.get(cacheKey);
        if (!cached || cached.expires <= Date.now()) result = await runSearch();
        else {
          await requireSearchPermission(this.db, owner, cached.epoch);
          let status = await searchIndexStatus(this.db, owner, scope);
          // Reuse the query vector, but give edits and newly selected pools the
          // same one-batch budget as a cold query. Never duplicate a running job.
          if (
            !q.offset &&
            status.pending &&
            !this.aiUsage.get(`index:${owner}`)?.busy
          ) {
            try {
              await this.withAI(owner, (ai) =>
                indexSearchBatch(this.db, ai, owner, scope, cached.epoch),
              );
              status = await searchIndexStatus(this.db, owner, scope);
            } catch (error) {
              if (!(error instanceof AppError && error.code === "AI_BUSY"))
                throw error;
            }
          }
          if (status.pending)
            await this.searchIndexer.enqueue(owner, scope, cached.epoch);
          const page = await semanticPage(
            this.db,
            owner,
            scope,
            cached.epoch,
            cached.vector,
            terms,
            q.mode === "hybrid",
            q.limit,
            q.offset,
          );
          result = { page, status, epoch: cached.epoch };
        }
        ranking = digest(
          JSON.stringify([
            owner,
            q.query,
            q.mode,
            scope,
            result.epoch,
            result.page.ordering,
          ]),
        );
        if (q.offset && q.ranking !== ranking) throw changed();
        searchIndex = result.status;
        if (searchIndex.pending)
          searchNotice = `AI search has indexed ${searchIndex.indexed.toLocaleString("en-US")} of ${searchIndex.total.toLocaleString("en-US")} drops in this view. Indexing continues in the background; search again for updated matches.`;
        const { matches } = result.page;
        const current = await this.db.query<SearchItem>(
          `${searchSelection} WHERE ${filtered} AND i.id=ANY($${params.length + 1}::uuid[])
          AND EXISTS(SELECT 1 FROM users WHERE id=$1 AND ai_search_enabled=true AND ai_search_epoch=$${params.length + 2})`,
          [...params, matches.map((entry) => entry.id), result.epoch],
        );
        await requireSearchPermission(this.db, owner, result.epoch);
        const byId = new Map(current.rows.map((item) => [item.id, item]));
        items = matches.flatMap((entry) => {
          const item = byId.get(entry.id);
          return item && item.revision === entry.revision
            ? [
                {
                  ...item,
                  matchType: (entry.keyword
                    ? entry.semantic
                      ? "both"
                      : "keyword"
                    : "semantic") as "both" | "keyword" | "semantic",
                },
              ]
            : [];
        });
        resultTotal = result.page.total;
      } catch (error) {
        if (
          q.mode === "hybrid" &&
          error instanceof AppError &&
          error.code.startsWith("AI_")
        )
          return keywordFallback(
            "Showing keyword matches. AI search could not complete; try again shortly.",
          );
        throw error;
      }
    }
    const stats = await this.db.query<{
      all: string;
      saved: string;
      trash: string;
    }>(
      `SELECT count(*) FILTER (WHERE trashed_at IS NULL) AS all,
      count(*) FILTER (WHERE trashed_at IS NULL AND is_saved) AS saved,
      count(*) FILTER (WHERE trashed_at > clock_timestamp()-interval '7 days') AS trash FROM items WHERE owner=$1`,
      [owner],
    );
    // Keep the suggestion order stable across views. Counts describe that view
    // before applying the current query or pool, just like the sidebar totals.
    const categoryRows = await this.db.query<{
      category: string;
      matches: number;
    }>(
      `SELECT category, count(*) FILTER (WHERE CASE
         WHEN $2::text='Trash' THEN trashed_at IS NOT NULL
         WHEN $2::text='Saved' THEN trashed_at IS NULL AND is_saved
         ELSE trashed_at IS NULL END)::int AS matches
       FROM items WHERE owner=$1 AND (trashed_at IS NULL OR trashed_at > clock_timestamp()-interval '7 days')
       GROUP BY category ORDER BY count(*) DESC,category LIMIT 100`,
      [owner, q.view],
    );
    return {
      items: items.map((item) =>
        withEvidence(
          q.query && !semantic ? { ...item, matchType: "keyword" } : item,
          q.query,
        ),
      ),
      aiAvailable: Boolean(await this.aiForOwner(owner)),
      pageAvailable: Boolean(this.pageExtractor),
      ...(ranking ? { ranking } : {}),
      aiSearchEnabled,
      mode: semantic ? q.mode : ("keyword" as const),
      categories: categoryRows.rows.map((row) =>
        categorySchema.parse(row.category),
      ),
      poolCounts: categoryRows.rows.map((row) => row.matches),
      total: resultTotal,
      ...(searchIndex ? { searchIndex } : {}),
      ...(searchNotice ? { searchNotice } : {}),
      counts: {
        "All drops": Number(stats.rows[0].all),
        Saved: Number(stats.rows[0].saved),
        Trash: Number(stats.rows[0].trash),
      },
    };
  }
  async save(owner: string, input: unknown) {
    const data = saveSchema.parse(input);
    const fingerprint = digest(JSON.stringify(data));
    // Preserve retries of pre-migration requests that omitted the old default.
    const legacyFingerprint =
      (input as { category?: unknown }).category === undefined
        ? digest(JSON.stringify({ ...data, category: "Other" }))
        : fingerprint;
    return this.db.transaction(async (tx) => {
      // Serializes saves for one owner, covering idempotency and duplicate detection.
      await tx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [owner]);
      const request = await tx.query<{ fingerprint: string; item_id: string }>(
        "SELECT fingerprint,item_id FROM save_requests WHERE owner=$1 AND request_id=$2",
        [owner, data.requestId],
      );
      if (request.rows[0]) {
        if (
          request.rows[0].fingerprint !== fingerprint &&
          request.rows[0].fingerprint !== legacyFingerprint
        )
          throw new AppError(
            409,
            "REQUEST_REUSED",
            "This save request was already used for different content.",
          );
        const result = await this.get(owner, request.rows[0].item_id, tx).catch(
          (error: unknown) => {
            if (error instanceof AppError && error.code === "NOT_FOUND")
              throw new AppError(
                410,
                "DELETED",
                "This saved item has since been deleted.",
              );
            throw error;
          },
        );
        if (result.item.trashedAt)
          throw new AppError(
            409,
            "IN_TRASH",
            "This drop is in Trash. Restore it to use it again.",
          );
        return { ...result, replayed: true };
      }
      let sourceId = data.sourceId;
      if (sourceId) {
        const source = await tx.query(
          "SELECT s.id FROM sources s WHERE s.owner=$1 AND s.id=$2 AND EXISTS(SELECT 1 FROM items i WHERE i.owner=s.owner AND i.source_id=s.id AND (i.trashed_at IS NULL OR i.trashed_at > clock_timestamp()-interval '7 days'))",
          [owner, sourceId],
        );
        if (!source.rows.length)
          throw new AppError(404, "NOT_FOUND", "Source unavailable.");
      } else {
        const source = data.source!;
        const snapshot = source.retrievalId
          ? await this.pageForSave(owner, source, tx)
          : null;
        let imageDigest = "";
        if (source.attachmentId) {
          const image = await tx.query<{
            digest: string;
            original_text: string;
          }>(
            `SELECT a.digest,a.original_text FROM attachments a WHERE a.owner=$1 AND a.id=$2 AND ${eligibleAttachment} FOR UPDATE OF a`,
            [owner, source.attachmentId],
          );
          if (!image.rows[0])
            throw new AppError(404, "NOT_FOUND", "Attachment unavailable.");
          imageDigest = image.rows[0].digest;
          if (!source.originalText)
            source.originalText = image.rows[0].original_text;
        }
        const url = source.url ? new URL(source.url).href : "";
        const normalizedUrl = normalizeSourceUrl(url);
        const sourceFingerprint = digest(
          JSON.stringify([
            source.originalText.trim(),
            normalizedUrl,
            imageDigest,
            !source.originalText.trim() && !url && !imageDigest
              ? data.title
              : "",
          ]),
        );
        const duplicates = await tx.query<{ id: string; title: string }>(
          `SELECT i.id,i.title FROM items i JOIN sources s ON s.id=i.source_id AND s.owner=i.owner WHERE i.owner=$1 AND (i.trashed_at IS NULL OR i.trashed_at > clock_timestamp()-interval '7 days') AND (s.fingerprint=$2 OR ($3<>'' AND s.normalized_url=$3)) LIMIT 5`,
          [owner, sourceFingerprint, normalizedUrl],
        );
        if (!data.allowDuplicate && duplicates.rows.length)
          throw new AppError(
            409,
            "DUPLICATE",
            "This source is already in your library.",
            { items: duplicates.rows },
          );
        sourceId = randomUUID();
        await tx.query(
          "INSERT INTO sources(id,owner,original_text,url,attachment_id,fingerprint,normalized_url,page_snapshot) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
          [
            sourceId,
            owner,
            source.originalText,
            url,
            source.attachmentId ?? null,
            sourceFingerprint,
            normalizedUrl,
            snapshot ? JSON.stringify(snapshot) : null,
          ],
        );
      }
      const id = randomUUID();
      await tx.query(
        "INSERT INTO items(id,owner,source_id,title,summary,category,tags,notes,reviewed_transcription,transcription_updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,CASE WHEN $9::text IS NULL THEN NULL ELSE clock_timestamp() END)",
        [
          id,
          owner,
          sourceId,
          data.title,
          data.summary,
          await this.canonicalCategory(owner, data.category, tx),
          data.tags,
          data.notes,
          data.reviewedTranscription ?? null,
        ],
      );
      await tx.query(
        "INSERT INTO save_requests(owner,request_id,fingerprint,item_id) VALUES($1,$2,$3,$4)",
        [owner, data.requestId, fingerprint, id],
      );
      await this.checkOwnerCapacity(owner, tx);
      return { ...(await this.get(owner, id, tx)), replayed: false };
    });
  }
  async update(owner: string, input: unknown) {
    const data = updateSchema.parse(input);
    return this.db.transaction(async (tx) => {
      await tx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [owner]);
      if (typeof data.isSaved === "boolean" && Object.keys(data).length === 3) {
        const changed = await tx.query(
          "UPDATE items SET is_saved=$4,revision=revision+1,updated_at=now() WHERE owner=$1 AND id=$2 AND revision=$3 AND trashed_at IS NULL RETURNING id",
          [owner, data.id, data.revision, data.isSaved],
        );
        if (!changed.rows.length) {
          const { item } = await this.get(owner, data.id, tx);
          if (item.trashedAt)
            throw new AppError(
              409,
              "IN_TRASH",
              "Restore this drop before editing it.",
            );
          throw new AppError(
            409,
            "CONFLICT",
            "This item changed elsewhere. Reopen it before editing.",
          );
        }
        await tx.query(
          "UPDATE item_embeddings SET indexed_revision=indexed_revision+1 WHERE owner=$1 AND item_id=$2 AND indexed_revision=$3",
          [owner, data.id, data.revision],
        );
        return this.get(owner, data.id, tx);
      }
      const current = await this.get(owner, data.id, tx);
      const { item } = current;
      if (item.trashedAt)
        throw new AppError(
          409,
          "IN_TRASH",
          "Restore this drop before editing it.",
        );
      // An ID and revision alone do not constitute an edit.
      if (Object.keys(data).length === 2) {
        if (item.revision !== data.revision)
          throw new AppError(
            409,
            "CONFLICT",
            "This item changed elsewhere. Reopen it before editing.",
          );
        return current;
      }
      const previousUsage = await this.capacityUsage(owner, tx);
      const merged = { ...item, ...data };
      const { rows } = await tx.query(
        "UPDATE items SET title=$1,summary=$2,category=$3,tags=$4,notes=$5,is_saved=$6,revision=revision+1,updated_at=now(),reviewed_transcription=$10,transcription_updated_at=CASE WHEN $10::text IS NULL THEN NULL WHEN $11 THEN clock_timestamp() ELSE transcription_updated_at END WHERE owner=$7 AND id=$8 AND revision=$9 RETURNING id",
        [
          merged.title,
          merged.summary,
          await this.canonicalCategory(owner, merged.category, tx),
          merged.tags,
          merged.notes,
          merged.isSaved,
          owner,
          data.id,
          data.revision,
          merged.reviewedTranscription ?? null,
          "reviewedTranscription" in data,
        ],
      );
      if (!rows.length)
        throw new AppError(
          409,
          "CONFLICT",
          "This item changed elsewhere. Reopen it before editing.",
        );
      if (
        [
          "title",
          "summary",
          "category",
          "tags",
          "notes",
          "reviewedTranscription",
        ].some((field) => field in data)
      )
        await tx.query(
          "DELETE FROM item_embeddings WHERE owner=$1 AND item_id=$2",
          [owner, data.id],
        );
      // New limits must not prevent existing owners from reducing content or
      // changing a bookmark without growing already-over-limit data.
      await this.checkOwnerCapacity(owner, tx, previousUsage);
      return this.get(owner, data.id, tx);
    });
  }
  async delete(owner: string, input: unknown) {
    const data = deleteSchema.parse(input);
    return this.db.transaction(async (tx) => {
      await tx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [owner]);
      const { item } = await this.get(owner, data.id, tx);
      if (item.revision !== data.revision)
        throw new AppError(
          409,
          "CONFLICT",
          "This drop changed elsewhere. Reopen it before wiping.",
        );
      if (item.trashedAt) return { trashed: true };
      const result = await tx.query(
        "UPDATE items SET trashed_at=now(),revision=revision+1,updated_at=now() WHERE owner=$1 AND id=$2 AND revision=$3 RETURNING id",
        [owner, data.id, data.revision],
      );
      if (!result.rows.length)
        throw new AppError(
          409,
          "CONFLICT",
          "This item changed elsewhere. Reopen it before deleting.",
        );
      await tx.query(
        "DELETE FROM item_embeddings WHERE owner=$1 AND item_id=$2",
        [owner, data.id],
      );
      return { trashed: true };
    });
  }
  async restore(owner: string, input: unknown) {
    const data = deleteSchema.parse(input);
    return this.db.transaction(async (tx) => {
      await tx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [owner]);
      const { item } = await this.get(owner, data.id, tx);
      if (item.revision !== data.revision)
        throw new AppError(
          409,
          "CONFLICT",
          "This drop changed elsewhere. Reopen it before restoring.",
        );
      if (item.trashedAt)
        await tx.query(
          "UPDATE items SET trashed_at=NULL,revision=revision+1,updated_at=now() WHERE owner=$1 AND id=$2",
          [owner, data.id],
        );
      return this.get(owner, data.id, tx);
    });
  }
  async export(
    owner: string,
    write: (chunk: string) => Promise<void>,
    signal?: AbortSignal,
  ) {
    idSchema.parse(owner);
    const emit = async (chunk: string) => {
      signal?.throwIfAborted();
      await write(chunk);
    };
    signal?.throwIfAborted();
    await this.db.transaction(async (tx) => {
      // Keep one snapshot for every page. The HTTP caller writes bounded
      // fragments to a private file, then downloads it after this transaction.
      await tx.query(
        "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY",
      );
      const exists = await tx.query("SELECT id FROM users WHERE id=$1", [
        owner,
      ]);
      if (!exists.rows.length)
        throw new AppError(
          401,
          "UNAUTHENTICATED",
          "Sign in to export your library.",
        );
      // v2 includes a file copy per source, even when several sources reuse the
      // same attachment. Bound that amplification before fetching any bytes.
      // Six bytes per text byte safely covers JSON escaping; the fixed allowance
      // covers keys, IDs, dates, booleans, and tag separators.
      const size = await tx.query<{ bytes: string }>(
        `SELECT
          COALESCE((SELECT sum(2048::bigint + 6 * (
            octet_length(i.title)::bigint + octet_length(i.summary) + octet_length(i.category)
            + octet_length(array_to_string(i.tags,'')) + octet_length(i.notes) + octet_length(s.url) + COALESCE(octet_length(i.reviewed_transcription),0)
          )) FROM items i JOIN sources s ON s.id=i.source_id AND s.owner=i.owner
          WHERE i.owner=$1 AND (i.trashed_at IS NULL OR i.trashed_at > now()-interval '7 days')),0)
          + COALESCE((SELECT sum(2048::bigint + 6 * (
            octet_length(s.original_text)::bigint + octet_length(s.url) + COALESCE(octet_length(s.page_snapshot::text),0)
            + COALESCE(octet_length(a.filename),0) + COALESCE(octet_length(a.mime),0)
          ) + 4 * ((COALESCE(octet_length(a.bytes),0)::bigint + 2) / 3))
          FROM sources s LEFT JOIN attachments a ON a.id=s.attachment_id AND a.owner=s.owner
          WHERE s.owner=$1 AND EXISTS(SELECT 1 FROM items i WHERE i.owner=s.owner AND i.source_id=s.id
            AND (i.trashed_at IS NULL OR i.trashed_at > now()-interval '7 days'))),0)
          + 1024 AS bytes`,
        [owner],
      );
      if (Number(size.rows[0].bytes) > 384 * 1024 * 1024)
        throw new AppError(
          413,
          "EXPORT_SIZE",
          "This library exceeds the size limit for a single JSON export.",
        );
      await emit(
        `{"version":2,"exportedAt":${JSON.stringify(new Date().toISOString())},"items":[`,
      );
      const live =
        "(i.trashed_at IS NULL OR i.trashed_at > now()-interval '7 days')";
      let afterDate: string | null = null;
      let afterId: string | null = null;
      let first = true;
      for (;;) {
        signal?.throwIfAborted();
        const items: { rows: (Item & { cursorDate: string })[] } =
          await tx.query<Item & { cursorDate: string }>(
            `${exportSelection} WHERE i.owner=$1 AND ${live}
          AND ($2::timestamptz IS NULL OR (i.created_at,i.id)>($2::timestamptz,$3::uuid))
          ORDER BY i.created_at,i.id LIMIT 100`,
            [owner, afterDate, afterId],
          );
        if (!items.rows.length) break;
        for (const row of items.rows) {
          const { cursorDate, ...item } = row;
          await emit(`${first ? "" : ","}${JSON.stringify(item)}`);
          first = false;
          // Keep PostgreSQL's sub-millisecond precision out of JS Date cursors.
          afterDate = cursorDate;
          afterId = item.id;
        }
      }
      await emit('],"sources":[');
      afterId = null;
      first = true;
      // v2 stores one base64 string per source. Non-final fragments must be
      // aligned to three input bytes so concatenation introduces no padding.
      const chunkBytes = 65535;
      for (;;) {
        signal?.throwIfAborted();
        const sources: { rows: ExportSourceRow[] } =
          await tx.query<ExportSourceRow>(
            `SELECT s.id,s.original_text AS "originalText",s.page_snapshot AS "pageSnapshot",s.url,s.created_at AS "createdAt",a.filename,a.mime,
          a.id AS "attachmentId",octet_length(a.bytes) AS "fileBytes",a.digest AS sha256
          FROM sources s LEFT JOIN attachments a ON a.id=s.attachment_id AND a.owner=s.owner
          WHERE s.owner=$1 AND ($2::uuid IS NULL OR s.id>$2) AND EXISTS(
            SELECT 1 FROM items i WHERE i.owner=s.owner AND i.source_id=s.id AND ${live})
          ORDER BY s.id LIMIT 100`,
            [owner, afterId],
          );
        if (!sources.rows.length) break;
        for (const row of sources.rows) {
          const { attachmentId, fileBytes, sha256, ...source } = row;
          const image = isImageMime(source.mime ?? "");
          await emit(
            `${first ? "" : ","}${JSON.stringify(source).slice(0, -1)}`,
          );
          first = false;
          if (attachmentId) {
            if (
              !Number.isSafeInteger(fileBytes) ||
              !fileBytes ||
              fileBytes < 0 ||
              fileBytes > 10 * 1024 * 1024
            )
              throw new AppError(
                500,
                "EXPORT_INTEGRITY",
                "An original file could not be exported completely.",
              );
            await emit(
              image ? ',"imageBase64":"' : ',"imageBase64":null,"fileBase64":"',
            );
            const hash = createHash("sha256");
            for (let offset = 0; offset < fileBytes; offset += chunkBytes) {
              signal?.throwIfAborted();
              const result = await tx.query<{ bytes: Uint8Array }>(
                "SELECT substring(bytes from $3 for $4) AS bytes FROM attachments WHERE owner=$1 AND id=$2",
                [owner, attachmentId, offset + 1, chunkBytes],
              );
              const bytes = Buffer.from(result.rows[0]?.bytes ?? []);
              if (bytes.length !== Math.min(chunkBytes, fileBytes - offset))
                throw new AppError(
                  500,
                  "EXPORT_INTEGRITY",
                  "An original file could not be exported completely.",
                );
              hash.update(bytes);
              await emit(bytes.toString("base64"));
            }
            if (hash.digest("hex") !== sha256)
              throw new AppError(
                500,
                "EXPORT_INTEGRITY",
                "An original file failed its integrity check.",
              );
            await emit(image ? '","fileBase64":null}' : '"}');
          } else await emit(',"imageBase64":null,"fileBase64":null}');
          afterId = source.id;
        }
      }
      await emit("]}");
    });
  }
}
