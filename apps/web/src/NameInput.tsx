const NAME_KEY = 'gs:name';

function rememberedName(): string {
  try {
    return localStorage.getItem(NAME_KEY) ?? '';
  } catch {
    return '';
  }
}

/** The field for a player's name, filled in with the last one used. */
export function NameInput() {
  return (
    <label>
      Your name
      <input name="name" defaultValue={rememberedName()} maxLength={40} required pattern=".*\S.*" autoComplete="off" />
    </label>
  );
}

/** The name from a submitted form with a `NameInput`, which will be filled in next time. */
export function rememberName(form: FormData): string {
  const name = String(form.get('name')).trim();
  try {
    localStorage.setItem(NAME_KEY, name);
  } catch {
    // Not remembered; that's fine.
  }
  return name;
}
