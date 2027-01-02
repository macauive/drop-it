type Pane = Pick<HTMLElement, "scrollHeight" | "clientHeight" | "scrollTop">;

// The browser clamps scrollTop when a card grows. Keep the reader's position
// across that clamp, including when the whole value temporarily fits.
export function conflictScrollPosition(pane: Pane) {
  const limit = () => Math.max(0, pane.scrollHeight - pane.clientHeight);
  let range = limit();
  const read = () =>
    pane.scrollTop > 0 && range - pane.scrollTop <= 1
      ? Infinity
      : pane.scrollTop;
  let position = read();
  const target = () => Math.min(position, range);
  function onResize() {
    range = limit();
    const top = target();
    if (pane.scrollTop !== top) pane.scrollTop = top;
  }
  return {
    onScroll() {
      // A clamp from an intermediate layout can arrive after the text has
      // wrapped again, before ResizeObserver sees the final box.
      if (limit() !== range) return onResize();
      if (Math.abs(pane.scrollTop - target()) > 0.5) position = read();
    },
    onResize,
  };
}

export function preserveConflictScroll(pane: HTMLPreElement | null) {
  if (!pane || typeof ResizeObserver === "undefined") return;
  const { onScroll, onResize } = conflictScrollPosition(pane);
  const observer = new ResizeObserver(onResize);
  pane.addEventListener("scroll", onScroll);
  // A burst can return to the original box without notifying the observer.
  window.addEventListener("resize", onResize);
  observer.observe(pane);
  return () => {
    observer.disconnect();
    window.removeEventListener("resize", onResize);
    pane.removeEventListener("scroll", onScroll);
  };
}
