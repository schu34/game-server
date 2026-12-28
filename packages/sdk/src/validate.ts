/** Helpers for checking untrusted input in `parseConfig` and `parseMove`. */
import { err, ok, type Result } from './index.ts';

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

/** Is this a time limit from a config: a positive integer (in ms), or null for no limit? */
export function isValidTimeLimit(value: unknown): value is number | null {
  return value === null || isIntegerInRange(value, 1);
}

/**
 * The fields of an untrusted move, each still to be checked: `const { cell } = fieldsOf(input)`. Input that isn't an
 * object has no fields, so they are all undefined.
 */
export function fieldsOf(input: unknown): Fields {
  return isObject(input) ? input : {};
}

/**
 * The options in an untrusted config, each still to be checked. `defaults` names every option, with the value it has
 * when it's left out. Anything else in the config is an error, so that a misspelled option isn't quietly ignored.
 */
export function parseOptions<TName extends string>(
  input: unknown,
  defaults: { readonly [name in TName]: unknown },
): Result<{ [name in TName]: unknown }> {
  if (input === undefined || input === null) return ok({ ...defaults });
  if (!isObject(input)) return err('The config must be an object');
  const unknown = Object.keys(input).find((name) => !Object.hasOwn(defaults, name));
  if (unknown !== undefined) {
    return err(`Unknown option ${JSON.stringify(unknown)}. The options are: ${Object.keys(defaults).join(', ')}`);
  }
  const given = Object.entries(input).filter(([, value]) => value !== undefined);
  return ok({ ...defaults, ...Object.fromEntries(given) });
}
