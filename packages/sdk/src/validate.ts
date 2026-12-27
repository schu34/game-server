/**
 * Is this an integer from `min` to `max` (inclusive)? For checking untrusted input in `parseConfig` and `parseMove`.
 * Leave out `max` for no limit but the largest integer that a number holds exactly.
 */
export function isIntegerInRange(value: unknown, min: number, max = Number.MAX_SAFE_INTEGER): value is number {
  return Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max;
}
