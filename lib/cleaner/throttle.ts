/**
 * Run a refresh at most once per window: the first call runs at once, calls
 * inside the window collapse into one trailing run (2026-12-18).
 *
 * Device evidence fires a change event on every save, about eight per photo.
 * Status panels reread the whole device store on each one, so a 114-photo batch
 * caused some 1,800 full reads while the phone was already short of memory.
 */
export type Throttled = { run: () => void; cancel: () => void };

export function throttleRefresh(refresh: () => void, windowMs: number): Throttled {
  let last = -Infinity;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const fire = () => {
    timer = null;
    last = Date.now();
    refresh();
  };
  return {
    run() {
      if (timer !== null) return;
      const wait = last + windowMs - Date.now();
      if (wait <= 0) fire();
      else timer = setTimeout(fire, wait);
    },
    cancel() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
    },
  };
}
