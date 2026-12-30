/** Forms and text for a game's options, from the description that the server sends. */
import { fieldsOf, type Json, type JsonObject, type Options } from '@gs/sdk';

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

/** A game's settings for people to read, such as "Dice each: 5" and "Time per turn: no limit". */
export function settingsOf(options: Options, config: Json): string[] {
  const values = fieldsOf(config);
  return Object.entries(options).map(([name, { type, label }]) => {
    const value = values[name];
    if (type === 'boolean') return `${label}: ${value ? 'yes' : 'no'}`;
    if (type === 'timeLimit') return `${label}: ${value === null ? 'no limit' : `${Number(value) / 1000} s`}`;
    return `${label}: ${value}`;
  });
}
