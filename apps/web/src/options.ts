/** Forms and text for a game's options, from the description that the server sends. */
import type { JsonObject, Options } from '@gs/sdk';

/** The config to create a game with, from its submitted form. Time limits are typed in seconds, and blank for none. */
export function configFrom(options: Options, form: FormData): JsonObject {
  return Object.fromEntries(
    Object.entries(options).map(([name, { type }]) => {
      const value = form.get(name);
      switch (type) {
        case 'boolean':
          return [name, value !== null];
        case 'timeLimit':
          return [name, value ? Math.round(Number(value) * 1000) : null];
        case 'integer':
          return [name, Number(value)];
      }
    }),
  );
}
