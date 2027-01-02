/** A game's settings, described once: for the server to check, and for clients to make a form from. */
import { err, ok, type Result } from '#src/index.ts';
import { fieldsOf, isIntegerInRange } from '#src/validate.ts';

/** `label` is for people, such as "Dice each". */
export type Option =
  | {
      readonly type: 'integer';
      readonly label: string;
      readonly min: number;
      readonly max: number;
      readonly default: number;
    }
  | { readonly type: 'boolean'; readonly label: string; readonly default: boolean }
  /** A positive number of ms, or null for no limit, which is the default. */
  | { readonly type: 'timeLimit'; readonly label: string };

/** By their names in the config. */
export type Options = { readonly [name: string]: Option };

/** The config that a game with these options gets. */
export type ConfigOf<TOptions extends Options> = {
  -readonly [name in keyof TOptions]: {
    integer: number;
    boolean: boolean;
    timeLimit: number | null;
  }[TOptions[name]['type']];
};

/** What's wrong with this value, or null if nothing is. */
function problemWith(value: unknown, option: Option): string | null {
  switch (option.type) {
    case 'integer':
      return isIntegerInRange(value, option.min, option.max)
        ? null
        : `must be an integer from ${option.min} to ${option.max}`;
    case 'boolean':
      return typeof value === 'boolean' ? null : 'must be true or false';
    case 'timeLimit':
      return value === null || isIntegerInRange(value, 1) ? null : 'must be a positive integer or null';
  }
}

/**
 * The `options` and `parseConfig` of a game, from a description of its options:
 *
 *   const { options, parseConfig } = defineOptions({
 *     rounds: { type: 'integer', label: 'Rounds', min: 1, max: 20, default: 3 },
 *     turnTimeMs: { type: 'timeLimit', label: 'Time per turn' },
 *   });
 *   type Config = ConfigOf<typeof options>;
 *
 * `parseConfig` fills in the options that were left out, and rejects any it doesn't know, so that a misspelled one isn't
 * quietly ignored.
 */
export function defineOptions<const TOptions extends Options>(
  options: TOptions,
): { options: TOptions; parseConfig(input: unknown): Result<ConfigOf<TOptions>> } {
  function parseConfig(input: unknown): Result<ConfigOf<TOptions>> {
    if (Array.isArray(input) || !['object', 'undefined'].includes(typeof input)) {
      return err('The config must be an object');
    }
    const given = fieldsOf(input);
    const unknown = Object.keys(given).find((name) => !Object.hasOwn(options, name));
    if (unknown !== undefined) {
      return err(`Unknown option ${JSON.stringify(unknown)}. The options are: ${Object.keys(options).join(', ')}`);
    }
    const config: { [name: string]: unknown } = {};
    for (const [name, option] of Object.entries(options)) {
      const value = given[name] === undefined ? defaultOf(option) : given[name];
      const problem = problemWith(value, option);
      if (problem) return err(`${name} ${problem}`);
      config[name] = value;
    }
    return ok(config as ConfigOf<TOptions>);
  }

  const defaults = parseConfig(undefined);
  if (!defaults.ok) throw new Error(`Bad default: ${defaults.error}`);
  return { options, parseConfig };
}

const defaultOf = (option: Option) => (option.type === 'timeLimit' ? null : option.default);
