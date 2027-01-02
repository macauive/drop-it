import React, { useLayoutEffect, useRef, useId } from "react";
import brandIcon from "./favicon.svg";
import {
  ArrowLeft,
  Bookmark,
  Inbox,
  LoaderCircle,
  Trash2,
  X,
} from "lucide-react";
import { sharedCaptureSchema, type SharedCapture } from "../shared/capture.js";

const message = (error: unknown) =>
  error instanceof Error ? error.message : "Something went wrong.";
const bytesLabel = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
function readSharedCapture(): SharedCapture | undefined {
  const element = document.getElementById("shared-drop");
  if (!(element instanceof HTMLTemplateElement)) return;
  try {
    const parsed = sharedCaptureSchema.safeParse(
      JSON.parse(element.content.textContent ?? ""),
    );
    return parsed.success ? parsed.data : undefined;
  } catch {
    return;
  }
}
function CategoryField({
  value,
  onChange,
  categories,
}: {
  value: string;
  onChange: (value: string) => void;
  categories: string[];
}) {
  const id = useId();
  return (
    <label>
      Pool
      <input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        list={id}
        maxLength={60}
        placeholder="Pool name"
      />
      <datalist id={id}>
        {categories.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
    </label>
  );
}
const date = (value: string) =>
  new Date(value).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
const icons = {
  "All drops": Inbox,
  Saved: Bookmark,
  Trash: Trash2,
};
function SaveRibbon({
  name,
  saved,
  disabled,
  onClick,
}: {
  name: string;
  saved: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      className={`icon-button save-ribbon ${saved ? "is-saved" : ""}`}
      aria-label={`${saved ? "Remove bookmark from" : "Bookmark"} ${name}`}
      title={saved ? "Remove bookmark" : "Bookmark"}
      aria-pressed={saved}
      aria-disabled={disabled}
      onClick={disabled ? undefined : onClick}
    >
      <Bookmark size={20} fill={saved ? "currentColor" : "none"} />
    </button>
  );
}
const deletionDate = (value: string) =>
  new Date(value).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
function Brand() {
  return (
    <div className="brand">
      <img
        className="brand-icon"
        src={brandIcon}
        alt=""
        width={32}
        height={32}
      />
      <span className="brand-name">
        drop it<span className="brand-dot">.</span>
      </span>
    </div>
  );
}
function Busy() {
  return <LoaderCircle className="spin" size={18} aria-label="Loading" />;
}
function Alert({ text }: { text: string }) {
  return text ? (
    <div className="error" role="alert">
      {text}
    </div>
  ) : null;
}

function Panel({
  title,
  headerAction,
  onClose,
  children,
  onPaste,
  back,
}: {
  back?: { label: string; disabled: boolean; onClick: () => void };
  title: string;
  headerAction?: React.ReactNode;
  onClose: () => void;
  children: React.ReactNode;
  onPaste?: React.ClipboardEventHandler<HTMLDialogElement>;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    const trigger = document.activeElement;
    dialog?.showModal();
    dialog?.querySelector<HTMLTextAreaElement>(".capture textarea")?.focus();
    return () => {
      dialog?.close();
      if (trigger instanceof HTMLElement && trigger.isConnected)
        trigger.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className="panel"
      onPaste={onPaste}
      onCancel={(e) => {
        // Escape in a nested confirmation belongs to that dialog alone.
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          const r = e.currentTarget.getBoundingClientRect();
          if (
            e.clientX < r.left ||
            e.clientX > r.right ||
            e.clientY < r.top ||
            e.clientY > r.bottom
          )
            onClose();
        }
      }}
      aria-label={title}
    >
      <div className="panel-header">
        {back && (
          <button
            type="button"
            className="icon-button panel-back"
            aria-label={back.label}
            disabled={back.disabled}
            onClick={back.onClick}
          >
            <ArrowLeft size={19} />
          </button>
        )}
        <span>{title}</span>
        {headerAction}
        <button
          className="icon-button"
          aria-label="Close panel"
          onClick={onClose}
        >
          <X size={20} />
        </button>
      </div>
      {children}
    </dialog>
  );
}

export {
  message,
  bytesLabel,
  readSharedCapture,
  CategoryField,
  date,
  icons,
  SaveRibbon,
  deletionDate,
  Brand,
  Busy,
  Alert,
  Panel,
};
