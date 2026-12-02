/** Refresh on entry and on return to the window. Schedule the next read after this one settles. */
export function pollWhileVisible(read: (current: () => boolean) => Promise<void>, intervalMs: number): () => void {
  let active = true;
  let pending = false;
  let timer: number | undefined;
  const current = () => active;

  async function refresh() {
    window.clearTimeout(timer);
    if (!active || document.hidden || pending) return;
    pending = true;
    try {
      await read(current);
    } finally {
      pending = false;
      if (active && !document.hidden && intervalMs > 0) {
        timer = window.setTimeout(() => void refresh(), intervalMs);
      }
    }
  }

  document.addEventListener("visibilitychange", refresh);
  void refresh();
  return () => {
    active = false;
    window.clearTimeout(timer);
    document.removeEventListener("visibilitychange", refresh);
  };
}
