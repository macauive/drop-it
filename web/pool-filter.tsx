import {
  useLayoutEffect,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Check,
  ChevronDown,
  Hash,
  Layers,
  Plus,
  Search,
  X,
} from "lucide-react";
import type { Item, SearchResult } from "../shared/schema.js";
import { api, client, embedded, ClientError } from "./client.js";
import { Alert, message } from "./ui.js";
import { poolOptions } from "./pool-options.js";

type Props = {
  categories: string[];
  value: string;
  tones?: ReadonlyMap<string, string>;
  onChange: (value: string) => void;
};

export function PoolFilter({
  categories,
  value,
  tones,
  onChange,
  tag = false,
}: Props & { tag?: boolean }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const label = tag ? "Tag" : "Pool";
  const all = tag ? "All tags" : "All pools";
  const close = () => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };
  const choose = (name: string) => {
    onChange(name);
    close();
  };
  const show = () => setOpen(true);
  return (
    <div
      className={tag ? "pool-filter tag-filter" : "pool-filter"}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <label id={id + "-label"} htmlFor={id}>
        {label}
      </label>
      <button
        id={id}
        type="button"
        ref={trigger}
        aria-labelledby={id + "-label " + id}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? id + "-list" : undefined}
        onClick={() => (open ? close() : show())}
        onKeyDown={(event) => {
          if (open && event.key === "Escape") close();
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            show();
          }
        }}
      >
        <span>{value || all}</span>
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      {open && (
        <ChoiceList
          mode={tag ? "tag" : "pool"}
          id={id}
          categories={categories}
          value={value}
          tones={tones}
          onChange={choose}
          close={close}
        />
      )}
    </div>
  );
}

function ChoiceList({
  mode,
  id,
  categories,
  value,
  tones,
  onChange: choose,
  close,
  disabled,
}: Props & {
  mode: "pool" | "move" | "tag";
  id: string;
  close: () => void;
  disabled?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState<number | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const tag = mode === "tag";
  const placeholder = tag
    ? "Find a tag"
    : mode === "move"
      ? "Find or create a pool"
      : "Find a pool";
  const { options, extra } = useMemo(
    () => poolOptions(categories, value, query, mode),
    [categories, value, query, mode],
  );
  const index =
    active === null
      ? Math.max(0, options.indexOf(value))
      : Math.min(active, options.length - 1);
  useEffect(() => {
    list.current?.children[index]?.scrollIntoView({ block: "nearest" });
  }, [index, query]);
  return (
    <div className="pool-menu">
      <div className="pool-query">
        <Search size={16} aria-hidden="true" />
        <input
          autoFocus
          role="combobox"
          aria-label={placeholder}
          readOnly={disabled}
          aria-expanded="true"
          aria-autocomplete="list"
          aria-controls={id + "-list"}
          aria-activedescendant={index >= 0 ? id + "-" + index : undefined}
          placeholder={placeholder}
          autoComplete="off"
          maxLength={tag ? 40 : 60}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || disabled) return;
            if (event.key === "Escape") {
              event.preventDefault();
              close();
            }
            if (event.key === "Enter") {
              event.preventDefault();
              if (index >= 0) choose(options[index]);
            }
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              if (options.length)
                setActive(
                  (index +
                    (event.key === "ArrowDown" ? 1 : -1) +
                    options.length) %
                    options.length,
                );
            }
          }}
        />
      </div>
      <ul
        ref={list}
        id={id + "-list"}
        role="listbox"
        aria-label={tag ? "Tags" : "Pools"}
        onMouseDown={(event) => event.preventDefault()}
      >
        {options.map((name, i) => (
          <li
            id={id + "-" + i}
            key={name}
            role="option"
            aria-selected={value === name}
            data-active={index === i}
            aria-disabled={disabled}
            onClick={() => !disabled && choose(name)}
          >
            {name === extra && mode === "move" ? (
              <Plus size={16} aria-hidden="true" />
            ) : tag && name ? (
              <Hash size={15} aria-hidden="true" />
            ) : name ? (
              <span
                className={`pool-dot category-tag ${tones?.get(name.toLowerCase()) ?? ""}`}
                aria-hidden="true"
              >
                ●
              </span>
            ) : (
              <Layers size={15} aria-hidden="true" />
            )}
            <span>
              {name === extra
                ? mode === "move"
                  ? `Create “${name}”`
                  : `Use exact name “${name}”`
                : name || (tag ? "All tags" : "All pools")}
            </span>
            {value === name && <Check size={16} aria-hidden="true" />}
          </li>
        ))}
      </ul>
      {!options.length && (
        <p role="status">
          {tag
            ? "No matching tags"
            : mode === "move"
              ? "Enter a valid pool name"
              : "No matching pools"}
        </p>
      )}
    </div>
  );
}

// Only ask for tag suggestions while Filters is open. Embedded hosts already
// supply tags in the current page and should not make browser API calls.
export function TagFilter({
  data,
  view,
  value,
  onChange,
}: {
  data: SearchResult;
  view: string;
  value: string;
  onChange: (name: string) => void;
}) {
  const [tags, setTags] = useState<string[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (embedded) return;
    const controller = new AbortController();
    api<string[]>(
      `/api/tags?view=${encodeURIComponent(view)}`,
      "GET",
      undefined,
      controller.signal,
    )
      .then((names) => {
        if (!controller.signal.aborted) setTags(names);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [view]);
  const names = useMemo(
    () =>
      Array.from(
        new Set([
          ...tags,
          ...data.items
            .flatMap((item) => item.tags)
            .filter((tag) => tag.length <= 40),
        ]),
      ),
    [tags, data.items],
  );
  return (
    <div className="tag-field">
      <PoolFilter tag categories={names} value={value} onChange={onChange} />
      {failed && (
        <small role="status">Only tags on this page are available.</small>
      )}
    </div>
  );
}

export function MovePool({
  item,
  categories,
  tones,
  onClose,
  onMoved,
  onConflict,
}: {
  item: Item;
  categories: string[];
  tones: ReadonlyMap<string, string>;
  onClose: () => void;
  onMoved: (category: string) => void;
  onConflict: () => void;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    node.querySelector("input")?.focus();
    return () => node.close();
  }, []);
  const choices = useMemo(() => [...categories, "Uncategorized"], [categories]);
  const move = async (category: string) => {
    if (busy) return;
    if (category === item.category) {
      onClose();
      return;
    }
    setBusy(true);
    try {
      const result = await client.update(item.id, {
        revision: item.revision,
        category,
      });
      onMoved(result.item.category);
    } catch (e) {
      if (e instanceof ClientError && e.code === "CONFLICT") {
        onConflict();
        return;
      }
      setError(message(e));
      setBusy(false);
    }
  };
  return (
    <dialog
      ref={dialog}
      className="move-pool"
      aria-labelledby={id + "-title"}
      aria-busy={busy}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <div>
        <header>
          <h2 id={id + "-title"}>Move to pool</h2>
          <button
            type="button"
            className="icon-button"
            disabled={busy}
            aria-label="Close pool picker"
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </header>
        <p className="move-title">{item.title}</p>
        <ChoiceList
          mode="move"
          id={id}
          categories={choices}
          tones={tones}
          value={item.category}
          onChange={move}
          close={onClose}
          disabled={busy}
        />
        {busy && <p role="status">Moving…</p>}
        <Alert text={error} />
      </div>
    </dialog>
  );
}
