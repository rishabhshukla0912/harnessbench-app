/**
 * Largest and smallest of a list, by loop. `Math.max(...values)` passes every value as an
 * argument, which overflows the call stack somewhere past 100,000 values, well under the
 * 200,000 runs a runs file may hold.
 */
export function maxOf(values: Iterable<number>, empty = 0): number {
  let best = -Infinity;
  for (const value of values) if (value > best) best = value;
  return best === -Infinity ? empty : best;
}

export function minOf(values: Iterable<number>, empty = 0): number {
  let best = Infinity;
  for (const value of values) if (value < best) best = value;
  return best === Infinity ? empty : best;
}
