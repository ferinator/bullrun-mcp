/**
 * Sorts text the way a bare `.sort()` does, by UTF-16 code unit, and says so.
 *
 * Use it for tickers, ISO dates, codes and keys. `localeCompare` depends on the reader's
 * language and can order them differently: the same request would get a different
 * cache key, and the same answer a different order.
 */
export function compareText(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}
