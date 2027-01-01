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

// Some hosts deliver just the display text. Verify state with a read instead
// of inferring a conflict from its wording or retrying a write.
export function shouldRecheck(error: unknown) {
  return (
    error instanceof ClientError &&
    (!error.code || error.code === "CONFLICT" || error.code === "IN_TRASH")
  );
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
    await api.restore(id, revision);
    return "Drop restored.";
  } catch (error) {
    if (!shouldRecheck(error)) throw error;
    const { item } = await api.get(id);
    if (item.id !== id || item.revision <= revision) throw error;
    if (item.trashedAt)
      throw new ClientError(
        "This drop changed and is still in Trash. Review it before restoring.",
        "CONFLICT",
      );
    return "This drop was already restored.";
  }
}
