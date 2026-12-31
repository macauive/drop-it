import { useState, useEffect, useLayoutEffect, useRef } from "react";

import { suggestCaptureTitle } from "./capture-title.js";
import { Sparkles, FileText, Plus, X } from "lucide-react";
import {
  urlSchema,
  type Item,
  type SaveInput,
  type LibrarySettings,
  type DraftResult,
} from "../shared/schema.js";
import { api, client, ClientError, embedded } from "./client.js";
import { useUnsavedChanges } from "./unsaved.js";
import { type SharedCapture } from "../shared/capture.js";
import {
  fileAccept,
  fileMime,
  isImageMime,
  maxFileBytes,
} from "../shared/files.js";
import {
  message,
  bytesLabel,
  CategoryField,
  date,
  Busy,
  Alert,
  Panel,
} from "./ui.js";

function Capture({
  onClose,
  onSaved,
  categories,
  aiAvailable,
  pageAvailable,
  initial,
  shared,
  onOpenExisting,
}: {
  onClose: () => void;
  onSaved: (item: Item) => void;
  categories: string[];
  aiAvailable: boolean;
  pageAvailable: boolean;
  initial?: {
    source: NonNullable<SaveInput["source"]>;
    draft: DraftResult;
    notice?: string;
    retrieval?: import("../shared/schema.js").CaptureDraftResult["retrieval"];
  };
  shared?: SharedCapture;
  onOpenExisting: (id: string) => void;
}) {
  const [title, setTitle] = useState(
      initial?.draft.title ?? shared?.title ?? "",
    ),
    [summary, setSummary] = useState(initial?.draft.summary ?? ""),
    [text, setText] = useState(
      initial?.source.originalText ||
        initial?.draft.extractedText ||
        shared?.text ||
        "",
    ),
    [url, setUrl] = useState(
      initial?.source.url || initial?.draft.sourceUrl || shared?.url || "",
    ),
    [tags, setTags] = useState(initial?.draft.tags.join(", ") ?? ""),
    [category, setCategory] = useState(initial?.draft.category ?? ""),
    [notes, setNotes] = useState("");
  const [originalExtraction, setOriginalExtraction] = useState(
    initial?.source.originalText || initial?.draft.extractedText || "",
  );
  const [retrieval, setRetrieval] = useState<
    import("../shared/schema.js").CaptureDraftResult["retrieval"]
  >(initial?.retrieval);
  const [retrieving, setRetrieving] = useState(false);
  const [retrievalNotice, setRetrievalNotice] = useState(initial?.notice ?? "");
  const retrievalGeneration = useRef(0);
  const request = useRef<AbortController | null>(null);
  const editedFields = useRef(new Set<string>());
  const latestCapture = useRef({ title, summary, category, tags, text, url });
  useLayoutEffect(() => {
    latestCapture.current = { title, summary, category, tags, text, url };
  }, [title, summary, category, tags, text, url]);
  useEffect(
    () => () => {
      retrievalGeneration.current++;
      request.current?.abort();
    },
    [],
  );
  const candidateUrl =
    url.trim() || (/^https?:\/\/\S+$/.test(text.trim()) ? text.trim() : "");
  const cancelRetrieval = () => {
    retrievalGeneration.current++;
    request.current?.abort();
    setRetrieving(false);
    setDrafting(false);
  };
  const retrieve = async () => {
    if (
      actionLock.current ||
      retrieving ||
      !candidateUrl ||
      file ||
      retainedAttachmentId
    )
      return;
    setDuplicate(false);
    setDuplicates([]);
    setError("");
    const generation = ++retrievalGeneration.current;
    const controller = new AbortController();
    request.current = controller;
    const before = latestCapture.current;
    setRetrieving(true);
    setRetrievalNotice("");
    try {
      const result = await client.draft(
        { url: candidateUrl, originalText: text },
        true,
        controller.signal,
      );
      if (
        generation !== retrievalGeneration.current ||
        latestCapture.current.url !== before.url ||
        latestCapture.current.text !== before.text
      )
        return;
      setRetrieval(result.retrieval);
      setRetrievalNotice(
        [result.retrievalNotice, result.draftNotice].filter(Boolean).join(" "),
      );
      if (!result.retrieval) return;
      if (!before.url || before.url !== candidateUrl) setUrl(candidateUrl);
      const touched = new Set(editedFields.current);
      setTitle((value) =>
        !touched.has("title") && value === before.title
          ? result.draft.title
          : value,
      );
      setSummary((value) =>
        !touched.has("summary") && value === before.summary
          ? result.draft.summary
          : value,
      );
      setCategory((value) =>
        !touched.has("category") && value === before.category
          ? result.draft.category
          : value,
      );
      setTags((value) =>
        !touched.has("tags") && value === before.tags
          ? result.draft.tags.join(", ")
          : value,
      );
      setDrafted(true);
    } catch (error) {
      if (generation === retrievalGeneration.current)
        setRetrievalNotice(message(error));
    } finally {
      if (generation === retrievalGeneration.current) setRetrieving(false);
    }
  };
  const [transcriptionEdited, setTranscriptionEdited] = useState(false);
  const [retainedAttachmentId, setRetainedAttachmentId] = useState(
    initial?.source.attachmentId,
  );
  const [duplicates, setDuplicates] = useState<{ id: string; title: string }[]>(
    [],
  );
  const actionLock = useRef(false);
  const [file, setFile] = useState<File | null>(null),
    [preview, setPreview] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [duplicate, setDuplicate] = useState(false);
  const [drafted, setDrafted] = useState(Boolean(initial)),
    [drafting, setDrafting] = useState(false);
  const [auto, setAuto] = useState(() => {
    try {
      return (
        !embedded && localStorage.getItem("auto-file-suggestions") === "yes"
      );
    } catch {
      return false;
    }
  });
  const invalidateSource = () => {
    cancelRetrieval();
    setRetrieval(undefined);
    setRetrievalNotice("");
    setDuplicate(false);
    setDuplicates([]);
    setError("");
    setDrafted(false);
  };
  const [titleEdited, setTitleEdited] = useState(false);
  const captureTitle = titleEdited
    ? title
    : title || suggestCaptureTitle(text, url, file?.name);
  const hasSource = Boolean(
    text.trim() || url.trim() || file || retainedAttachmentId,
  );
  const [storageRemaining, setStorageRemaining] = useState<number | null>(null);
  useEffect(() => {
    if (!embedded)
      api<LibrarySettings>("/api/settings")
        .then((value) => {
          if (value.storage)
            setStorageRemaining(
              value.storage.attachmentLimitBytes -
                value.storage.attachmentBytes,
            );
        })
        .catch(() => undefined);
  }, []);
  const upload = useRef<{
    file: File;
    id: string;
    originalText: string;
  } | null>(null);
  const attempt = useRef<{ signature: string; requestId: string } | null>(null);
  const { guard, confirmation } = useUnsavedChanges(
    Boolean(
      title ||
      summary ||
      text ||
      url ||
      tags ||
      category ||
      notes ||
      file ||
      initial,
    ),
  );
  const releaseUpload = async () => {
    pendingUpload.current = null;
    const uploaded = upload.current;
    upload.current = null;
    if (!uploaded || embedded) return;
    try {
      await api(`/api/attachments/${uploaded.id}`, "DELETE");
    } catch {
      /* Abandoned uploads remain bounded and expire automatically. */
    }
  };
  const closeCapture = () => {
    if (actionLock.current) return;
    guard(() => {
      void releaseUpload();
      onClose();
    });
  };
  useEffect(
    () => () => {
      if (preview) URL.revokeObjectURL(preview);
    },
    [preview],
  );
  const pick = (next: File | undefined) => {
    if (actionLock.current) return;
    if (!next) return;
    if (!fileMime(next.name) || !next.size || next.size > maxFileBytes) {
      setError(
        "Choose an image, PDF, TXT, Markdown, CSV, or JSON file under 10 MB.",
      );
      return;
    }
    if (storageRemaining !== null && next.size > storageRemaining) {
      setError(
        "This file exceeds your remaining attachment storage. Review usage and Trash retention in Settings.",
      );
      return;
    }
    const replaceSource = () => {
      invalidateSource();
      void releaseUpload();
      setRetainedAttachmentId(undefined);
      setOriginalExtraction("");
      setTranscriptionEdited(false);
      setText("");
      if (file || retainedAttachmentId) setUrl("");
      setFile(next);
      setPreview(
        isImageMime(fileMime(next.name) ?? "") ? URL.createObjectURL(next) : "",
      );
      setError("");
      setDuplicate(false);
      setDuplicates([]);
      setDrafted(false);
      if (auto && aiAvailable) void draft(next);
    };
    if (text.trim()) guard(replaceSource);
    else replaceSource();
  };
  const pendingUpload = useRef<{
    file: File;
    promise: ReturnType<typeof client.upload>;
  } | null>(null);
  const sourceInput = async (selected = file, fileOnly = false) => {
    if (selected && upload.current?.file !== selected) {
      if (pendingUpload.current?.file !== selected)
        pendingUpload.current = {
          file: selected,
          promise: client.upload(selected),
        };
      const pending = pendingUpload.current;
      try {
        const result = await pending.promise;
        if (
          pendingUpload.current !== pending &&
          upload.current?.file !== selected
        )
          return { originalText: "", url: "", attachmentId: undefined };
        upload.current = {
          file: selected,
          id: result.attachmentId,
          originalText: result.originalText,
        };
      } finally {
        if (pendingUpload.current === pending) pendingUpload.current = null;
      }
    }
    return {
      originalText: selected
        ? upload.current?.originalText ||
          (selected === file ? originalExtraction : "")
        : retainedAttachmentId
          ? originalExtraction
          : fileOnly
            ? ""
            : text,
      url: fileOnly ? "" : url,
      attachmentId: selected ? upload.current?.id : retainedAttachmentId,
      ...(!selected &&
      !retainedAttachmentId &&
      retrieval?.snapshot.requestedUrl === url
        ? { retrievalId: retrieval.id }
        : {}),
    };
  };
  const draft = async (sourceFile?: File) => {
    if (actionLock.current) return;
    cancelRetrieval();
    const generation = ++retrievalGeneration.current;
    const controller = new AbortController();
    request.current = controller;
    setDrafting(true);
    setError("");
    setDuplicate(false);
    setDuplicates([]);
    try {
      const selected = sourceFile ?? file;
      const source = await sourceInput(selected, Boolean(sourceFile));
      if (generation !== retrievalGeneration.current) return;
      const result = await client.draft(source, false, controller.signal);
      if (generation !== retrievalGeneration.current) return;
      const suggestion = result.draft;
      if (!editedFields.current.has("title")) setTitle(suggestion.title);
      if (!editedFields.current.has("summary")) setSummary(suggestion.summary);
      if (!editedFields.current.has("category"))
        setCategory(suggestion.category);
      if (!editedFields.current.has("tags"))
        setTags(suggestion.tags.join(", "));
      if ((sourceFile || !text.trim()) && (selected || retainedAttachmentId)) {
        const extraction =
          upload.current?.originalText || suggestion.extractedText;
        setText(extraction);
        setTranscriptionEdited(false);
        setOriginalExtraction(extraction);
      }
      if (!url.trim() && suggestion.sourceUrl) setUrl(suggestion.sourceUrl);
      setRetrievalNotice(result.draftNotice ?? "");
      setDrafted(true);
    } catch (error) {
      if (generation === retrievalGeneration.current) setError(message(error));
    } finally {
      if (generation === retrievalGeneration.current) setDrafting(false);
    }
  };
  const parsedTags = tags
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
  const tagsInvalid =
    parsedTags.length > 12 ||
    parsedTags.some((t) => t.length > 40 || t.toLowerCase().length > 40);
  const linkOnly = !url.trim() && /^https?:\/\/\S+$/i.test(text.trim());
  const link = url.trim() || (linkOnly ? text.trim() : "");
  const badLink = Boolean(link && !urlSchema.safeParse(link).success);
  const save = async (allowDuplicate = false) => {
    if (actionLock.current) return;
    cancelRetrieval();
    actionLock.current = true;
    setBusy(true);
    setError("");
    try {
      if (badLink || tagsInvalid || !captureTitle.trim() || !hasSource) return;
      const source = await sourceInput();
      if (linkOnly && !source.attachmentId) {
        source.url = link;
        source.originalText = "";
      }
      const fields = {
        title: captureTitle,
        summary,
        category: category.trim() || undefined,
        tags: tags
          .split(",")
          .map((v) => v.trim())
          .filter(Boolean),
        notes,
        source,
        ...(source.attachmentId &&
        transcriptionEdited &&
        text !== source.originalText
          ? { reviewedTranscription: text }
          : {}),
        allowDuplicate,
      };
      const signature = JSON.stringify(fields);
      if (attempt.current?.signature !== signature)
        attempt.current = { signature, requestId: crypto.randomUUID() };
      const result = await client.save({
        ...fields,
        requestId: attempt.current.requestId,
      } satisfies SaveInput);
      upload.current = null;
      onSaved(result.item);
    } catch (e) {
      setError(message(e));
      setDuplicate(e instanceof ClientError && e.code === "DUPLICATE");
      setDuplicates(e instanceof ClientError ? (e.details?.items ?? []) : []);
    } finally {
      setBusy(false);
      actionLock.current = false;
    }
  };
  return (
    <Panel
      title="New drop"
      onClose={closeCapture}
      onPaste={(event) => {
        const pasted = [...event.clipboardData.items]
          .find(
            (item) => item.kind === "file" && item.type.startsWith("image/"),
          )
          ?.getAsFile();
        if (pasted) {
          event.preventDefault();
          pick(pasted);
        }
      }}
    >
      {confirmation}
      <form
        className="panel-body capture"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <fieldset disabled={busy} className="capture-fields">
          {shared && (
            <p className="settings-notice" role="status">
              Review this unsaved draft before creating a drop.
            </p>
          )}
          <label>
            {file || retainedAttachmentId
              ? "Review transcription"
              : "Note or link"}
            <textarea
              value={text}
              autoFocus
              onChange={(e) => {
                invalidateSource();
                setText(e.target.value);
                setTranscriptionEdited(true);
              }}
              placeholder={
                file
                  ? "Optional correction. Text files are extracted when saved."
                  : "Write a note or paste a link…"
              }
              maxLength={50000}
              rows={3}
            />
          </label>
          {badLink && !url && (
            <p role="alert">
              Use a valid HTTP or HTTPS link up to 2,048 encoded characters
              without credentials.
            </p>
          )}
          <label
            className={`upload-area ${file || retainedAttachmentId ? "has-file" : "compact-upload"}`}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              pick(e.dataTransfer.files[0]);
            }}
          >
            {file && preview ? (
              <img src={preview} alt="Selected image" />
            ) : (
              <>
                <FileText size={27} />
                <span>
                  {file
                    ? "Replace file"
                    : retainedAttachmentId
                      ? "Original attached from ChatGPT"
                      : "Attach file"}
                </span>
                <span className="field-note">
                  Images, PDF, TXT, Markdown, CSV, JSON · Up to 10 MB
                </span>
              </>
            )}
            <input
              type="file"
              accept={fileAccept}
              aria-label="Attach file"
              onChange={(e) => {
                pick(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
          </label>
          {(file || retainedAttachmentId) && (
            <div className="file-label">
              <span>
                {file
                  ? `${file.name} · ${bytesLabel(file.size)}`
                  : "Original attached from ChatGPT"}
              </span>
              <button
                type="button"
                className="icon-button"
                aria-label="Remove file"
                onClick={() => {
                  if (actionLock.current) return;
                  const removeSource = () => {
                    setFile(null);
                    setRetainedAttachmentId(undefined);
                    setPreview("");
                    void releaseUpload();
                    setOriginalExtraction("");
                    setText("");
                    setTranscriptionEdited(false);
                    setDuplicate(false);
                    setDuplicates([]);
                    invalidateSource();
                  };
                  if (transcriptionEdited) guard(removeSource);
                  else removeSource();
                }}
              >
                <X size={14} />
              </button>
            </div>
          )}
          <details className="source-link" open={Boolean(url || shared?.url)}>
            <summary>Source link</summary>
            <label>
              Source link
              <input
                type="url"
                value={url}
                onChange={(e) => {
                  invalidateSource();
                  setUrl(e.target.value);
                }}
                placeholder="https://"
              />
            </label>
            {badLink && url && (
              <p role="alert">
                Use an HTTP or HTTPS link up to 2,048 encoded characters without
                credentials.
              </p>
            )}
          </details>
          {(aiAvailable || pageAvailable) && (
            <section className="suggestion-options">
              <div className="draft-actions">
                {retrieving || drafting ? (
                  <button
                    type="button"
                    onClick={() => {
                      cancelRetrieval();
                      setRetrievalNotice(
                        "Stopped waiting. Requests already sent may finish.",
                      );
                    }}
                  >
                    Stop waiting
                  </button>
                ) : (
                  <>
                    {aiAvailable && (
                      <button
                        type="button"
                        onClick={() => void draft()}
                        disabled={!hasSource || badLink}
                      >
                        <Sparkles size={16} />
                        Suggest details
                      </button>
                    )}
                    {pageAvailable &&
                      candidateUrl &&
                      !file &&
                      !retainedAttachmentId && (
                        <button
                          type="button"
                          disabled={badLink}
                          onClick={() => void retrieve()}
                        >
                          {retrieval ? "Retry retrieval" : "Retrieve page"}
                        </button>
                      )}
                  </>
                )}
              </div>
              <p className="field-note">
                {aiAvailable &&
                  "Suggestions send source content, files and up to 100 pool names to OpenAI. "}
                {pageAvailable &&
                  "Retrieve page sends a public link to Firecrawl and may suggest details."}
              </p>
              {aiAvailable && !embedded && (
                <label className="auto-choice">
                  <input
                    type="checkbox"
                    checked={auto}
                    onChange={(e) => {
                      setAuto(e.target.checked);
                      try {
                        localStorage.setItem(
                          "auto-file-suggestions",
                          e.target.checked ? "yes" : "no",
                        );
                      } catch {
                        setError("Could not remember this preference.");
                      }
                    }}
                  />
                  Suggest automatically when I attach a file on this device
                </label>
              )}
            </section>
          )}
          {retrievalNotice && (
            <p role="status" className="settings-notice">
              {retrievalNotice}
            </p>
          )}
          {retrieval && (
            <details>
              <summary>
                Retrieved page snapshot ·{" "}
                {retrieval.snapshot.truncated ? "Excerpt" : "Page text"}
              </summary>
              <p className="field-note">
                Retrieved {date(retrieval.snapshot.capturedAt)} via Firecrawl
                from {retrieval.snapshot.finalUrl}. Saved separately from your
                original text and AI summary.
              </p>
              <pre className="source-text">{retrieval.snapshot.text}</pre>
              <button type="button" onClick={invalidateSource}>
                Save without snapshot
              </button>
            </details>
          )}
          {(file || retainedAttachmentId) && (
            <p className="field-note">
              Review extracted text for search. The original file is preserved
              separately.
            </p>
          )}
          <label>
            Title
            <input
              value={captureTitle}
              onChange={(e) => {
                editedFields.current.add("title");
                setTitle(e.target.value);
                setTitleEdited(true);
              }}
              placeholder="Suggested from your source"
              required
              maxLength={200}
            />
          </label>
          <details
            className="capture-details"
            open={Boolean(initial || drafted || tagsInvalid)}
          >
            <summary>
              {drafted ? "Review suggested details" : "Add details"}
            </summary>
            <label>
              Summary
              <textarea
                value={summary}
                onChange={(e) => {
                  editedFields.current.add("summary");
                  setSummary(e.target.value);
                }}
                maxLength={4000}
                rows={2}
              />
            </label>
            <div className="form-grid">
              <CategoryField
                value={category}
                onChange={(value) => {
                  editedFields.current.add("category");
                  setCategory(value);
                }}
                categories={categories}
              />
              <label>
                Tags
                <input
                  value={tags}
                  onChange={(e) => {
                    editedFields.current.add("tags");
                    setTags(e.target.value);
                  }}
                  placeholder="python, weekend"
                  maxLength={502}
                  aria-invalid={tagsInvalid}
                />
                {tagsInvalid && (
                  <span role="alert">
                    Use up to 12 tags of 40 characters each.
                  </span>
                )}
              </label>
            </div>
            <label>
              My notes
              <textarea
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                maxLength={8000}
                rows={2}
              />
            </label>
          </details>
          <Alert text={error} />
          {duplicate &&
            duplicates.map((item) => (
              <button
                type="button"
                key={item.id}
                onClick={() => onOpenExisting(item.id)}
              >
                Open existing: {item.title}
              </button>
            ))}
          {duplicate && (
            <p className="field-note">
              Your draft remains open. If the existing drop is in Trash, open it
              to restore it.
            </p>
          )}
          {duplicate && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void save(true)}
            >
              Create another copy
            </button>
          )}
          <div className="panel-actions">
            <button type="button" disabled={busy} onClick={closeCapture}>
              Cancel
            </button>
            <button
              className="primary"
              disabled={
                busy ||
                badLink ||
                tagsInvalid ||
                !hasSource ||
                !captureTitle.trim()
              }
            >
              {busy ? <Busy /> : <Plus size={16} />}
              {drafting || retrieving ? "Save now" : "Save drop"}
            </button>
          </div>
        </fieldset>
      </form>
    </Panel>
  );
}

export { Capture };
