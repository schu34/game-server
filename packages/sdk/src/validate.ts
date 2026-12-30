/** Helpers for checking untrusted input, such as in `parseMove`. */

type Fields = { readonly [name: string]: unknown };

const isObject = (input: unknown): input is Fields =>
  typeof input === 'object' && input !== null && !Array.isArray(input);

/**
 * Is this an integer from `min` to `max` (inclusive)? Leave out `max` for no limit but the largest integer that a
 * number holds exactly.
 */
export function isIntegerInRange(value: unknown, min: number, max = Number.MAX_SAFE_INTEGER): value is number {
  return Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max;
}

/**
 * The fields of an untrusted move, each still to be checked: `const { cell } = fieldsOf(input)`. Input that isn't an
 * object has no fields, so they are all undefined.
 */
export function fieldsOf(input: unknown): Fields {
  return isObject(input) ? input : {};
}
