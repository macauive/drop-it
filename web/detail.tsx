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
import { client, ClientError, embedded } from "./client.js";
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
  dirtyRef,
  categories,
  initialDetail,
}: {
  id: string;
  onClose: () => void;
  dirtyRef: React.MutableRefObject<boolean>;
  onChange: () => void;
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
    [downloadNotice, setDownloadNotice] = useState(""),
    [confirmDelete, setConfirmDelete] = useState(false),
    [conflict, setConflict] = useState(false),
    [conflictReloaded, setConflictReloaded] = useState(false);
  const [notes, setNotes] = useState(initialDetail?.item.notes ?? ""),
    [title, setTitle] = useState(initialDetail?.item.title ?? ""),
    [summary, setSummary] = useState(initialDetail?.item.summary ?? ""),
    [tags, setTags] = useState(initialDetail?.item.tags.join(", ") ?? ""),
    [category, setCategory] = useState(initialDetail?.item.category ?? ""),
    [reviewedText, setReviewedText] = useState(
      initialDetail?.item.reviewedTranscription ??
        initialDetail?.source.originalText ??
        "",
    );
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
      setNotes(result.item.notes);
      setTitle(result.item.title);
      setSummary(result.item.summary);
      setTags(result.item.tags.join(", "));
      setCategory(result.item.category);
      setReviewedText(
        result.item.reviewedTranscription ?? result.source.originalText,
      );
    },
    [],
  );
  const load = async (preserve = false) => {
    if (actionLock.current) return;
    actionLock.current = true;
    setBusy(true);
    setError("");
    setDownloadNotice("");
    try {
      const result = await client.get(id);
      applyDetail(result);
      // Preserve only fields edited against the previous revision. Keeping every
      // stale field would turn someone else's changes into apparent local edits.
      if (preserve && detail) {
        if (notes !== detail.item.notes) setNotes(notes);
        if (title !== detail.item.title) setTitle(title);
        if (summary !== detail.item.summary) setSummary(summary);
        if (tags !== detail.item.tags.join(", ")) setTags(tags);
        if (category !== detail.item.category) setCategory(category);
        if (
          reviewedText !==
          (detail.item.reviewedTranscription ?? detail.source.originalText)
        )
          setReviewedText(reviewedText);
        setConflictReloaded(conflict);
        setDownloadNotice(
          "Latest saved version loaded. Your edited fields are retained; compare them before saving again.",
        );
      } else {
        setConflict(false);
        setConflictReloaded(false);
      }
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
      actionLock.current = false;
    }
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
    if (!detail || actionLock.current) return;
    actionLock.current = true;
    setBusy(true);
    setError("");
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
        setTitle(result.item.title);
        setSummary(result.item.summary);
        setCategory(result.item.category);
        setTags(result.item.tags.join(", "));
      }
      if ("notes" in fields) setNotes(result.item.notes);
      if ("reviewedTranscription" in fields)
        setReviewedText(
          result.item.reviewedTranscription ?? result.source.originalText,
        );
      setConflict(false);
      setConflictReloaded(false);
      onChange();
    } catch (e) {
      setError(message(e));
      setConflict(e instanceof ClientError && e.code === "CONFLICT");
      setConflictReloaded(false);
    } finally {
      setBusy(false);
      actionLock.current = false;
    }
  };
  return (
    <Panel
      title="Drop"
      onClose={() => {
        if (!actionLock.current) guard(onClose);
      }}
    >
      {confirmation}
      <div className="panel-body">
        <fieldset disabled={busy} className="capture-fields">
          <Alert text={error} />
          {downloadNotice && <p role="status">{downloadNotice}</p>}
          {(error || conflict) && (
            <div className="actions">
              <button disabled={busy} onClick={() => void load(true)}>
                Load latest, keep my edits
              </button>
              <button disabled={busy} onClick={() => guard(() => void load())}>
                Reload and discard edits
              </button>
            </div>
          )}
          {conflict && detail && (
            <details className="conflict-review" open>
              <summary>
                {conflictReloaded
                  ? "Compare with the latest saved version"
                  : "Last loaded version — load latest to compare"}
              </summary>
              <p>Title: {detail.item.title}</p>
              <p>Summary: {detail.item.summary || "None"}</p>
              <p>Pool: {detail.item.category}</p>
              <p>Tags: {detail.item.tags.join(", ") || "None"}</p>
              <p>Notes:</p>
              <pre>{detail.item.notes || "None"}</pre>
              <p>Reviewed transcription:</p>
              <pre>
                {detail.item.reviewedTranscription ??
                  detail.source.originalText}
              </pre>
              <p>
                Your edited fields stay below.{" "}
                {conflictReloaded
                  ? "Review the differences before reapplying them."
                  : "This version may be out of date."}
              </p>
            </details>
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
                    disabled={busy}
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
                          setSummary(detail.item.summary);
                          setTags(detail.item.tags.join(", "));
                          setCategory(detail.item.category);
                        }
                        setEditing(false);
                      });
                    else setEditing((v) => !v);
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
                      onChange={(e) => setTitle(e.target.value)}
                      maxLength={200}
                      required
                    />
                  </label>
                  <label>
                    Summary
                    <textarea
                      value={summary}
                      onChange={(e) => setSummary(e.target.value)}
                      maxLength={4000}
                    />
                  </label>
                  <CategoryField
                    value={category}
                    onChange={setCategory}
                    categories={categories}
                  />
                  <label>
                    Tags
                    <input
                      value={tags}
                      onChange={(e) => setTags(e.target.value)}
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
                      onChange={(e) => setNotes(e.target.value)}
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
                        onChange={(e) => setReviewedText(e.target.value)}
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setReviewedText(detail.source.originalText)
                        }
                      >
                        Use original transcription
                      </button>
                    </details>
                  )}
                  <button
                    className="primary"
                    disabled={busy || tagsInvalid || !dirty}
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
                        setDownloadNotice("");
                        try {
                          const result = await client.download(id);
                          if (result === "browser")
                            setDownloadNotice(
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
                    disabled={busy}
                    onClick={async () => {
                      if (actionLock.current) return;
                      actionLock.current = true;
                      setBusy(true);
                      setError("");
                      try {
                        await client.restore(id, detail.item.revision);
                        onChange();
                        onClose();
                      } catch (e) {
                        setError(message(e));
                        setConflict(
                          e instanceof ClientError && e.code === "CONFLICT",
                        );
                        setConflictReloaded(false);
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
                          setError("");
                          try {
                            await client.delete(id, detail.item.revision);
                            onTrashed(id, detail.item.revision + 1);
                            onChange();
                            onClose();
                          } catch (e) {
                            setError(message(e));
                            setConflict(
                              e instanceof ClientError && e.code === "CONFLICT",
                            );
                            setConflictReloaded(false);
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
                    disabled={busy}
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
