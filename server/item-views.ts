import type { Item } from "../shared/schema.js";
// Queries choose their projection explicitly. Only detail and export may
// include the reviewed transcription. Full match evidence stays server-side.
type SearchItem = Item & { matchText?: string };
function project(view: "browse" | "search" | "detail" | "export") {
  const full = view === "detail" || view === "export";
  const fields = [
    "i.id",
    'i.source_id AS "sourceId"',
    "i.title",
    view === "browse" ? "left(i.summary,240) AS summary" : "i.summary",
    "i.category",
    'i.is_saved AS "isSaved"',
    'i.trashed_at AS "trashedAt"',
    `i.trashed_at + interval '7 days' AS "deleteAfter"`,
    "i.tags",
    view === "browse" ? "left(i.notes,160) AS notes" : "i.notes",
    "i.revision",
    'i.created_at AS "createdAt"',
    'i.updated_at AS "updatedAt"',
    'i.transcription_updated_at AS "transcriptionUpdatedAt"',
    `CASE WHEN i.reviewed_transcription IS NULL THEN 'original' ELSE 'reviewed' END AS "transcriptionProvenance"`,
    's.url AS "sourceUrl"',
    `EXISTS(SELECT 1 FROM attachments a WHERE a.id=s.attachment_id AND a.owner=s.owner AND a.mime IN ('image/png','image/jpeg','image/webp')) AS "hasImage"`,
  ];
  if (view === "export") fields.unshift('i.created_at::text AS "cursorDate"');
  if (full) fields.push('i.reviewed_transcription AS "reviewedTranscription"');
  else
    fields.push(
      `left(coalesce(i.reviewed_transcription,nullif(s.original_text,''),s.page_snapshot->>'text',''),180) AS excerpt`,
      `coalesce((SELECT upper(split_part(a.mime,'/',2)) FROM attachments a WHERE a.owner=i.owner AND a.id=s.attachment_id),'') AS "fileType"`,
    );
  if (view === "search")
    fields.push(
      `concat_ws(' ',COALESCE(i.reviewed_transcription,s.original_text),s.page_snapshot->>'text') AS "matchText"`,
    );
  return `SELECT ${fields.join(", ")} FROM items i JOIN sources s ON s.id=i.source_id AND s.owner=i.owner`;
}
const selection = project("detail");
export const exportSelection = project("export");
const browseSelection = project("browse");
const searchSelection = project("search");
function withEvidence(item: SearchItem, query: string): Item {
  const { matchText, ...result } = item;
  if (result.sourceUrl.length > 256)
    result.sourceUrl = new URL(result.sourceUrl).origin;
  result.summary = result.summary.slice(0, 240).replace(/[\uD800-\uDBFF]$/, "");
  result.notes = result.notes.slice(0, 160).replace(/[\uD800-\uDBFF]$/, "");
  if (!query || result.matchType === "semantic") return result;
  const terms = query.toLowerCase().split(/\s+/).slice(0, 12);
  for (const value of [
    matchText,
    item.notes,
    item.summary,
    item.title,
    item.sourceUrl,
    item.tags.join(" "),
  ]) {
    if (!value) continue;
    const positions = terms
      .map((term) => value.toLowerCase().indexOf(term))
      .filter((index) => index >= 0);
    if (!positions.length) continue;
    const start = Math.max(0, Math.min(...positions) - 40);
    const end = Math.min(value.length, start + 180);
    result.matchSnippet = `${start ? "…" : ""}${value.slice(start, end)}${end < value.length ? "…" : ""}`;
    break;
  }
  return result;
}

export {
  selection,
  browseSelection,
  searchSelection,
  withEvidence,
  type SearchItem,
};
