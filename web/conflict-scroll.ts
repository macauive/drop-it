type Pane = Pick<HTMLElement, "scrollHeight" | "clientHeight" | "scrollTop">;

// The browser clamps scrollTop when a card grows. Keep the reader's position
// across that clamp, including when the whole value temporarily fits.
export function conflictScrollPosition(pane: Pane) {
  const limit = () => Math.max(0, pane.scrollHeight - pane.clientHeight);
  const read = () =>
    pane.scrollTop > 0 && limit() - pane.scrollTop <= 1
      ? Infinity
      : pane.scrollTop;
  let position = read();
  const target = () => Math.min(position, limit());
  return {
    onScroll() {
      // A resize can itself dispatch a scroll event before or after observation.
      if (Math.abs(pane.scrollTop - target()) > 0.5) position = read();
    },
    onResize() {
      const top = target();
      if (pane.scrollTop !== top) pane.scrollTop = top;
    },
  };
}

export function preserveConflictScroll(pane: HTMLPreElement | null) {
  if (!pane || typeof ResizeObserver === "undefined") return;
  const { onScroll, onResize } = conflictScrollPosition(pane);
  const observer = new ResizeObserver(onResize);
  pane.addEventListener("scroll", onScroll);
  observer.observe(pane);
  return () => {
    observer.disconnect();
    pane.removeEventListener("scroll", onScroll);
  };
}
