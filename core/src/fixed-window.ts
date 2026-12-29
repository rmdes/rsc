// A fixed-window counter: at most `max` takes per key per window.
// ponytail: single-process memory, reset on restart; a burst straddling a window
// edge can get 2x max. A shared store only if an instance ever runs replicas.
export function fixedWindow(windowMs: number, max: number, clock: () => number = () => Date.now()) {
  let end = 0
  const counts = new Map<string, number>()
  return {
    take(key = ''): boolean {
      const now = clock()
      if (now >= end) {
        end = now + windowMs
        counts.clear()
      }
      const n = counts.get(key) ?? 0
      if (n >= max) return false
      counts.set(key, n + 1)
      return true
    },
    // When a refused key may try again.
    endsAt: (): number => end,
    // Give a take back (what it guarded did not happen).
    release(key = ''): void {
      const n = counts.get(key) ?? 0
      if (n > 1) counts.set(key, n - 1)
      else counts.delete(key)
    },
  }
}
export type FixedWindow = ReturnType<typeof fixedWindow>
