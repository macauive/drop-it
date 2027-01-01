import { ClientError, type Detail } from "./embedded.js";

export const fieldLabels = {
  title: "Title",
  summary: "Summary",
  category: "Pool",
  tags: "Tags",
  notes: "My notes",
  reviewedText: "Reviewed transcription",
};
export type EditField = keyof typeof fieldLabels;
export type Draft = Record<EditField, string>;

export function draftFrom({ item, source }: Detail): Draft {
  return {
    title: item.title,
    summary: item.summary,
    category: item.category,
    tags: item.tags.join(", "),
    notes: item.notes,
    reviewedText: item.reviewedTranscription ?? source.originalText,
  };
}

// Only overlapping, divergent edits require a decision. Always rebase on the
// newest revision, including when the only remote change was a bookmark.
export function mergeDraft(base: Draft, mine: Draft, saved: Draft) {
  const draft = { ...saved };
  const conflicts: EditField[] = [];
  for (const field of Object.keys(fieldLabels) as EditField[]) {
    if (mine[field] === base[field]) continue;
    draft[field] = mine[field];
    if (saved[field] !== base[field] && saved[field] !== mine[field])
      conflicts.push(field);
  }
  return { draft, conflicts };
}

// Text-only errors and missing write replies are inconclusive. Read once,
// never replay the write, and require a newer version of the same drop.
export async function readAfterFailure(
  api: { get: (id: string) => Promise<Detail> },
  id: string,
  revision: number,
  error: unknown,
) {
  if (
    !(error instanceof ClientError) ||
    (error.code &&
      error.code !== "CONFLICT" &&
      error.code !== "IN_TRASH" &&
      error.code !== "WRITE_RESULT_UNKNOWN")
  )
    throw error;
  const result = await api.get(id);
  const { item, source } = result;
  if (
    item.id !== id ||
    item.sourceId !== source.id ||
    !Number.isSafeInteger(item.revision) ||
    item.revision <= revision
  )
    throw error;
  return result;
}

export async function restoreWithCheck(
  api: {
    restore: (id: string, revision: number) => Promise<Detail>;
    get: (id: string) => Promise<Detail>;
  },
  id: string,
  revision: number,
) {
  try {
    const detail = await api.restore(id, revision);
    return { detail, notice: "Drop restored." };
  } catch (error) {
    const detail = await readAfterFailure(api, id, revision, error);
    if (detail.item.trashedAt)
      throw new ClientError(
        "This drop changed and is still in Trash. Review it before restoring.",
        "CONFLICT",
      );
    const notice =
      error instanceof ClientError && error.code === "WRITE_RESULT_UNKNOWN"
        ? "This drop is back in your library."
        : "This drop was already restored.";
    return { detail, notice };
  }
}
