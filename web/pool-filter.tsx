import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Layers, Search } from "lucide-react";
import { poolOptions } from "./pool-options.js";

type Props = {
  categories: string[];
  value: string;
  tones: ReadonlyMap<string, string>;
  onChange: (value: string) => void;
};

export function PoolFilter({ categories, value, tones, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState<number | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const id = useId();
  const { options, extra } = useMemo(
    () => poolOptions(categories, value, query),
    [categories, value, query],
  );
  const index =
    active === null
      ? options.indexOf(value)
      : Math.min(active, options.length - 1);
  const close = () => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };
  const choose = (name: string) => {
    onChange(name);
    close();
  };
  const show = () => {
    setQuery("");
    setActive(null);
    setOpen(true);
  };
  useEffect(() => {
    if (open)
      list.current?.children[index]?.scrollIntoView({ block: "nearest" });
  }, [open, index, query]);

  return (
    <div
      className="pool-filter"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <label id={id + "-label"} htmlFor={id}>
        Pool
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
        <span>{value || "All pools"}</span>
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      {open && (
        <div className="pool-menu">
          <div className="pool-query">
            <Search size={16} aria-hidden="true" />
            <input
              autoFocus
              role="combobox"
              aria-label="Find a pool"
              aria-expanded="true"
              aria-autocomplete="list"
              aria-controls={id + "-list"}
              aria-activedescendant={index >= 0 ? id + "-" + index : undefined}
              placeholder="Find a pool"
              autoComplete="off"
              maxLength={60}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setActive(0);
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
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
            aria-label="Pools"
            onMouseDown={(event) => event.preventDefault()}
          >
            {options.map((name, i) => (
              <li
                id={id + "-" + i}
                key={name}
                role="option"
                aria-selected={value === name}
                data-active={index === i}
                onClick={() => choose(name)}
              >
                {name ? (
                  <span
                    className={`pool-dot category-tag ${tones.get(name.toLowerCase()) ?? ""}`}
                    aria-hidden="true"
                  >
                    ●
                  </span>
                ) : (
                  <Layers size={15} aria-hidden="true" />
                )}
                <span>
                  {name === extra
                    ? `Use exact name “${name}”`
                    : name || "All pools"}
                </span>
                {value === name && <Check size={16} aria-hidden="true" />}
              </li>
            ))}
          </ul>
          {!options.length && <p role="status">No matching pools</p>}
        </div>
      )}
    </div>
  );
}
