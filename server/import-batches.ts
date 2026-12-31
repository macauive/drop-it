import type { Queryable } from "./db.js";
export function* batches<T>(rows: T[], size: number) {
  for (let start = 0; start < rows.length; start += size)
    yield rows.slice(start, start + size);
}
const inserts = {
  sources:
    "INSERT INTO sources(id,owner,original_text,url,normalized_url,attachment_id,fingerprint,created_at,page_snapshot)",
  items:
    "INSERT INTO items(id,owner,source_id,title,summary,category,tags,notes,is_saved,trashed_at,revision,created_at,updated_at,reviewed_transcription,transcription_updated_at)",
};
export async function insertBatch(
  tx: Queryable,
  table: keyof typeof inserts,
  rows: unknown[][],
) {
  const params: unknown[] = [];
  const tuples = rows.map(
    (row) => "(" + row.map((value) => "$" + params.push(value)).join(",") + ")",
  );
  await tx.query(inserts[table] + " VALUES " + tuples.join(","), params);
}
