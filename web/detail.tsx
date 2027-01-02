import React, {
  useState,
  useEffect,
  useLayoutEffect,
  useCallback,
  useRef,
  useId,
} from "react";

import { poolTone } from "./pool-colors.js";
import {
  ArrowDownToLine,
  ArrowUpRight,
  RotateCcw,
  FileText,
  Link as LinkIcon,
  Trash2,
  Pencil,
} from "lucide-react";
import { client, embedded, type Detail as DropDetail } from "./client.js";
import { preserveConflictScroll } from "./conflict-scroll.js";
import {
  draftFrom,
  fieldLabels,
  mergeDraft,
  readAfterFailure,
  type Draft,
  type EditField,
} from "./conflicts.js";
import { useUnsavedChanges } from "./unsaved.js";
import {
  message,
  CategoryField,
  date,
  SaveRibbon,
  deletionDate,
  Busy,
  Alert,
  Panel,
} from "./ui.js";

function Detail({
  id,
  onClose,
  onChange,
  onTrashed,
  onRestore,
  dirtyRef,
  categories,
  initialDetail,
}: {
  id: string;
  onClose: () => void;
  dirtyRef: React.MutableRefObject<boolean>;
  onChange: () => void;
  onRestore: (item: { id: string; revision: number }) => Promise<DropDetail>;
  onTrashed: (id: string, revision: number) => void;
  categories: string[];
  initialDetail?: Awaited<ReturnType<typeof client.get>>;
}) {
  const [detail, setDetail] = useState<Awaited<
    ReturnType<typeof client.get>
  > | null>(initialDetail ?? null);
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [editing, setEditing] = useState(false),
    [showTranscription, setShowTranscription] = useState(false),
    [notice, setNotice] = useState(""),
    [confirmDelete, setConfirmDelete] = useState(false),
    [pending, setPending] = useState<EditField[]>([]);
  const [draft, setDraft] = useState<Draft>(() =>
    initialDetail
      ? draftFrom(initialDetail)
      : {
          title: "",
          notes: "",
          summary: "",
          category: "",
          tags: "",
          reviewedText: "",
        },
  );
  const { title, summary, category, tags, notes, reviewedText } = draft;
  const edit = (field: EditField, value: string) => {
    setDraft((current) => ({ ...current, [field]: value }));
    setNotice("");
  };
  const feedback = useRef<HTMLDivElement>(null);
  const reviewing = pending.length > 0;
  useLayoutEffect(() => {
    if (busy || !(error || notice || pending.length)) return;
    feedback.current?.focus({ preventScroll: true });
    feedback.current?.scrollIntoView({ block: "start" });
  }, [busy, error, notice, pending]);
  const parsedTags = tags
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
  const changedTags = tags !== detail?.item.tags.join(", ");
  const tagsInvalid =
    changedTags &&
    (parsedTags.length > 12 ||
      parsedTags.some((t) => t.length > 40 || t.toLowerCase().length > 40));
  const metadataDirty = Boolean(
    detail &&
    (title !== detail.item.title ||
      summary !== detail.item.summary ||
      tags !== detail.item.tags.join(", ") ||
      category !== detail.item.category),
  );
  const dirty = Boolean(
    detail &&
    (metadataDirty ||
      notes !== detail.item.notes ||
      reviewedText !==
        (detail.item.reviewedTranscription ?? detail.source.originalText)),
  );
  useLayoutEffect(() => {
    dirtyRef.current = dirty;
    return () => {
      dirtyRef.current = false;
    };
  }, [dirtyRef, dirty]);
  const { guard, confirmation } = useUnsavedChanges(dirty);
  const actionLock = useRef(false);
  const transcriptionId = useId();
  const wipeConfirmation = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (confirmDelete) {
      wipeConfirmation.current?.scrollIntoView({ block: "nearest" });
      wipeConfirmation.current?.querySelector("button")?.focus();
    }
  }, [confirmDelete]);
  const applyDetail = useCallback(
    (result: Awaited<ReturnType<typeof client.get>>) => {
      setDetail(result);
      setDraft(draftFrom(result));
      setPending([]);
    },
    [],
  );
  const clearFeedback = () => {
    setError("");
    setNotice("");
  };
  const applyReload = (result: DropDetail, preserve: boolean) => {
    if (result.item.id !== id) throw new Error("Could not reload this drop.");
    clearFeedback();
    setConfirmDelete(false);
    if (preserve && dirty && detail) {
      const merged = mergeDraft(draftFrom(detail), draft, draftFrom(result));
      setDetail(result);
      setDraft(merged.draft);
      setPending(merged.conflicts);
      if (!merged.conflicts.length)
        setNotice("Latest version loaded. Review the fields below.");
    } else {
      applyDetail(result);
    }
    if (result.item.trashedAt && dirty && preserve)
      setNotice("This drop is in Trash. Restore it before saving your edits.");
  };
  const load = async (preserve = false) => {
    if (actionLock.current) return;
    actionLock.current = true;
    setBusy(true);
    clearFeedback();
    try {
      applyReload(await client.get(id), preserve);
      onChange();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
      actionLock.current = false;
    }
  };
  const recover = async (failure: unknown) => {
    try {
      if (!detail) throw failure;
      const latest = await readAfterFailure(
        client,
        id,
        detail.item.revision,
        failure,
      );
      applyReload(latest, true);
      if (!dirty) setNotice("Latest version loaded.");
      onChange();
    } catch (e) {
      setError(message(e));
    }
  };
  const resolve = (field: EditField, useSaved: boolean) => {
    if (!detail) return;
    if (useSaved) edit(field, draftFrom(detail)[field]);
    setPending(pending.filter((key) => key !== field));
    if (pending.length === 1)
      setNotice("Comparison complete. Review the fields below.");
  };
  useEffect(() => {
    if (initialDetail) return;
    let active = true;
    client
      .get(id)
      .then((result) => {
        if (active) applyDetail(result);
      })
      .catch((error) => {
        if (active) setError(message(error));
      });
    return () => {
      active = false;
    };
  }, [id, initialDetail, applyDetail]);
  const update = async (
    fields: Record<string, unknown>,
    finishEditing = false,
  ) => {
    if (!detail || reviewing || detail.item.trashedAt || actionLock.current)
      return;
    actionLock.current = true;
    setBusy(true);
    clearFeedback();
    try {
      const result = await client.update(id, {
        revision: detail.item.revision,
        ...fields,
      });
      setDetail({
        ...result,
        imageData: detail.imageData,
        fileData: detail.fileData,
        downloadPageUrl: detail.downloadPageUrl,
      });
      if (finishEditing) {
        setEditing(false);
        setDraft(draftFrom(result));
      }
      onChange();
    } catch (e) {
      await recover(e);
    } finally {
      setBusy(false);
      actionLock.current = false;
    }
  };
  const compareInHeader = embedded && reviewing;
  const reloadButton = (
    <button
      type="button"
      className={compareInHeader ? "compare-reload" : undefined}
      disabled={busy}
      onClick={() => guard(() => void load())}
      title={dirty ? "Reload and discard edits" : undefined}
    >
      {dirty
        ? compareInHeader
          ? "Discard edits"
          : "Reload and discard edits"
        : "Reload drop"}
    </button>
  );
  return (
    <Panel
      title={compareInHeader ? "Compare changes" : "Drop"}
      headerAction={compareInHeader && reloadButton}
      onClose={() => {
        if (!actionLock.current) guard(onClose);
      }}
    >
      {confirmation}
      <div className="panel-body">
        <fieldset disabled={busy} className="capture-fields">
          {(error || notice || reviewing) && (
            <div className="detail-feedback" ref={feedback} tabIndex={-1}>
              <Alert text={error} />
              {notice && <p role="status">{notice}</p>}
              {reviewing && detail && (
                <section
                  className="conflict-review"
                  aria-label="Compare changes"
                >
                  {!embedded && <h3>Compare changes</h3>}
                  <p role="alert">
                    {embedded
                      ? "This drop changed. Choose what to keep."
                      : "This drop changed elsewhere. Choose which version to keep for each field before saving."}
                  </p>
                  {pending.map((field) => (
                    <div
                      className="conflict-field"
                      key={field}
                      role="group"
                      aria-label={fieldLabels[field]}
                    >
                      <h4>{fieldLabels[field]}</h4>
                      <div className="conflict-values">
                        <div>
                          <strong>Latest saved</strong>
                          <pre
                            ref={embedded ? preserveConflictScroll : undefined}
                          >
                            {draftFrom(detail)[field] || <em>Empty</em>}
                          </pre>
                          <button
                            type="button"
                            onClick={() => resolve(field, true)}
                          >
                            Use saved
                          </button>
                        </div>
                        <div>
                          <strong>Your draft</strong>
                          <pre
                            ref={embedded ? preserveConflictScroll : undefined}
                          >
                            {draft[field] || <em>Empty</em>}
                          </pre>
                          <button
                            type="button"
                            onClick={() => resolve(field, false)}
                          >
                            Keep mine
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </section>
              )}
              {!compareInHeader && (error || reviewing) && (
                <div className="actions">
                  {dirty && !reviewing && (
                    <button onClick={() => void load(true)}>
                      Load latest, keep my edits
                    </button>
                  )}
                  {reloadButton}
                </div>
              )}
            </div>
          )}
          {!detail ? (
            !error && <Busy />
          ) : (
            <>
              <div className="detail-meta">
                <span
                  className={`category-tag ${poolTone(detail.item.category, categories)}`}
                >
                  {detail.item.category}
                </span>
                <span>Created {date(detail.item.createdAt)}</span>
                {!detail.item.trashedAt && (
                  <SaveRibbon
                    name={detail.item.title}
                    saved={detail.item.isSaved}
                    disabled={busy || reviewing}
                    onClick={() =>
                      void update({ isSaved: !detail.item.isSaved })
                    }
                  />
                )}
                <button
                  className="icon-button"
                  aria-label="Edit item"
                  title="Edit item"
                  disabled={busy || Boolean(detail.item.trashedAt)}
                  onClick={() => {
                    if (editing && dirty)
                      guard(() => {
                        if (detail) {
                          applyDetail(detail);
                          clearFeedback();
                        }
                        setEditing(false);
                      });
                    else {
                      clearFeedback();
                      setEditing((v) => !v);
                    }
                  }}
                >
                  <Pencil size={16} />
                </button>
              </div>
              {editing ? (
                <form
                  className="edit-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void update(
                      {
                        title,
                        summary,
                        notes,
                        ...(changedTags ? { tags: parsedTags } : {}),
                        ...(reviewedText !==
                        (detail.item.reviewedTranscription ??
                          detail.source.originalText)
                          ? {
                              reviewedTranscription:
                                reviewedText === detail.source.originalText
                                  ? null
                                  : reviewedText,
                            }
                          : {}),
                        category: category.trim() || "Uncategorized",
                      },
                      true,
                    );
                  }}
                >
                  <label>
                    Title
                    <input
                      value={title}
                      onChange={(e) => edit("title", e.target.value)}
                      maxLength={200}
                      required
                    />
                  </label>
                  <label>
                    Summary
                    <textarea
                      value={summary}
                      onChange={(e) => edit("summary", e.target.value)}
                      maxLength={4000}
                    />
                  </label>
                  <CategoryField
                    value={category}
                    onChange={(value) => edit("category", value)}
                    categories={categories}
                  />
                  <label>
                    Tags
                    <input
                      value={tags}
                      onChange={(e) => edit("tags", e.target.value)}
                      maxLength={502}
                      aria-invalid={tagsInvalid}
                    />
                    {tagsInvalid && (
                      <span role="alert">
                        Use up to 12 tags of 40 characters each.
                      </span>
                    )}
                  </label>
                  <label>
                    My notes
                    <textarea
                      value={notes}
                      rows={3}
                      maxLength={8000}
                      onChange={(e) => edit("notes", e.target.value)}
                    />
                  </label>
                  {(detail.source.hasFile || detail.source.originalText) && (
                    <details>
                      <summary>Correct transcription</summary>
                      <p className="field-note">
                        Corrections affect search. The original stays intact.
                      </p>
                      <textarea
                        aria-label="Reviewed transcription"
                        rows={6}
                        value={reviewedText}
                        maxLength={50000}
                        onChange={(e) => edit("reviewedText", e.target.value)}
                      />
                      <button
                        type="button"
                        onClick={() =>
                          edit("reviewedText", detail.source.originalText)
                        }
                      >
                        Use original transcription
                      </button>
                    </details>
                  )}
                  <button
                    className="primary"
                    disabled={
                      busy ||
                      tagsInvalid ||
                      !dirty ||
                      reviewing ||
                      !!detail.item.trashedAt
                    }
                  >
                    Save changes
                  </button>
                </form>
              ) : (
                <>
                  <h2 className="detail-title">{detail.item.title}</h2>
                  {detail.item.summary && (
                    <p className="detail-summary">{detail.item.summary}</p>
                  )}
                  <div className="tags">
                    {detail.item.tags.map((tag) => (
                      <span key={tag}>#{tag}</span>
                    ))}
                  </div>
                </>
              )}
              {detail.item.deleteAfter && (
                <p className="trash-notice">
                  Permanently deletes {deletionDate(detail.item.deleteAfter)}.
                </p>
              )}
              <div className="detail-section">
                <h3>
                  <FileText size={15} />
                  Original source
                </h3>
                {detail.source.url && (
                  <a
                    className="source-link"
                    href={detail.source.url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <LinkIcon size={15} />
                    <span>{detail.source.url}</span>
                    <ArrowUpRight size={15} />
                  </a>
                )}
                {detail.source.hasImage &&
                  (embedded ? detail.imageData : <></>) !== undefined && (
                    <img
                      className="source-image"
                      src={
                        embedded
                          ? detail.imageData
                          : `/api/sources/${detail.source.id}/image`
                      }
                      alt="Original saved screenshot"
                    />
                  )}
                {detail.source.pageSnapshot && (
                  <details className="transcription">
                    <summary>Retrieved page snapshot</summary>
                    <p>
                      Retrieved {date(detail.source.pageSnapshot.capturedAt)}{" "}
                      via Firecrawl
                      {detail.source.pageSnapshot.truncated
                        ? " · Bounded excerpt"
                        : ""}
                      .
                    </p>
                    <p>{detail.source.pageSnapshot.finalUrl}</p>
                    <pre className="source-text">
                      {detail.source.pageSnapshot.text}
                    </pre>
                  </details>
                )}
                {!editing &&
                  (detail.item.reviewedTranscription ??
                    detail.source.originalText) && (
                    <>
                      <h3>
                        {detail.item.reviewedTranscription != null
                          ? "Reviewed transcription"
                          : "Original text"}
                      </h3>
                      <pre className="source-text">
                        {detail.item.reviewedTranscription ??
                          detail.source.originalText}
                      </pre>
                    </>
                  )}
                {detail.source.originalText &&
                  detail.item.reviewedTranscription != null && (
                    <div className="transcription">
                      <button
                        aria-expanded={showTranscription}
                        aria-controls={transcriptionId}
                        onClick={() => setShowTranscription((value) => !value)}
                      >
                        <FileText size={15} />
                        {showTranscription
                          ? "Hide original text"
                          : "View original text"}
                      </button>
                      <pre
                        id={transcriptionId}
                        className="source-text"
                        hidden={!showTranscription}
                      >
                        {detail.source.originalText}
                      </pre>
                    </div>
                  )}
                {detail.source.hasFile &&
                  (embedded ? (
                    <button
                      className="source-link"
                      disabled={busy}
                      onClick={async () => {
                        if (actionLock.current) return;
                        actionLock.current = true;
                        setBusy(true);
                        setError("");
                        setNotice("");
                        try {
                          const result = await client.download(id);
                          if (result === "browser")
                            setNotice(
                              "Download the original from the Drop It page opened in your browser. Sign in there if prompted.",
                            );
                        } catch (error) {
                          setError(message(error));
                        } finally {
                          setBusy(false);
                          actionLock.current = false;
                        }
                      }}
                    >
                      <ArrowDownToLine size={15} />
                      <span>
                        {detail.source.filename ?? "Download original"}
                      </span>
                    </button>
                  ) : (
                    <a
                      className="source-link"
                      href={`/api/sources/${detail.source.id}/file`}
                      download={detail.source.filename ?? "source"}
                    >
                      <ArrowDownToLine size={15} />
                      <span>
                        {detail.source.filename ?? "Download original"}
                      </span>
                    </a>
                  ))}
                {!detail.source.url &&
                  !detail.source.hasFile &&
                  !detail.source.originalText && (
                    <p className="muted">No source attached.</p>
                  )}
              </div>
              {!editing && detail.item.notes && (
                <section className="detail-section">
                  <h3>My notes</h3>
                  <p className="source-text">{detail.item.notes}</p>
                </section>
              )}
              <div className="delete-area" ref={wipeConfirmation}>
                {detail.item.trashedAt ? (
                  <button
                    disabled={busy || reviewing}
                    onClick={async () => {
                      if (actionLock.current) return;
                      actionLock.current = true;
                      setBusy(true);
                      clearFeedback();
                      try {
                        const restored = await onRestore(detail.item);
                        if (dirty) applyReload(restored, true);
                        else onClose();
                      } catch (e) {
                        setError(message(e));
                      } finally {
                        setBusy(false);
                        actionLock.current = false;
                      }
                    }}
                  >
                    <RotateCcw size={16} />
                    Restore drop
                  </button>
                ) : confirmDelete ? (
                  <>
                    <p>
                      Move this drop to Trash? You can restore it for 7 days
                      before it is permanently deleted. Unsaved edits will be
                      discarded.
                    </p>
                    <div className="actions">
                      <button
                        disabled={busy}
                        onClick={() => setConfirmDelete(false)}
                      >
                        Keep it
                      </button>
                      <button
                        className="danger"
                        disabled={busy}
                        onClick={async () => {
                          if (actionLock.current) return;
                          actionLock.current = true;
                          setBusy(true);
                          clearFeedback();
                          try {
                            await client.delete(id, detail.item.revision);
                            onTrashed(id, detail.item.revision + 1);
                            onChange();
                            onClose();
                          } catch (e) {
                            setConfirmDelete(false);
                            await recover(e);
                          } finally {
                            setBusy(false);
                            actionLock.current = false;
                          }
                        }}
                      >
                        {busy ? "Moving…" : "Move to Trash"}
                      </button>
                    </div>
                  </>
                ) : (
                  <button
                    className="text-danger"
                    disabled={busy || reviewing}
                    onClick={() => setConfirmDelete(true)}
                  >
                    <Trash2 size={15} />
                    Move to Trash
                  </button>
                )}
              </div>
            </>
          )}
        </fieldset>
      </div>
    </Panel>
  );
}

export { Detail };
