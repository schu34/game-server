import { useState, type SubmitEvent } from 'react';
import { createAndJoin } from '@gs/react';
import type { Option } from '@gs/sdk';
import { games } from '#src/games.ts';
import { NameInput, rememberName } from '#src/NameInput.tsx';
import { configFrom } from '#src/options.ts';
import { server, useGameTypes } from '#src/server.ts';

export function NewGame({ type }: { type: string }) {
  const [error, setError] = useState<Error | null>(null);
  const [busy, setBusy] = useState(false);
  const { gameTypes, error: serverError } = useGameTypes();
  const ui = games[type];
  if (!ui) return <p className="error">There is no UI for a game called “{type}”.</p>;
  if (serverError) return <p className="error">Can’t reach the game server: {serverError.message}</p>;
  if (!gameTypes) return <p className="muted">Loading…</p>;
  const gameType = gameTypes.find((candidate) => candidate.type === type);
  if (!gameType) return <p className="error">The server doesn’t have a game called “{type}”.</p>;
  const { title, summary } = ui;
  const { options } = gameType;

  async function create(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    try {
      const id = await createAndJoin(server, type, rememberName(form), options && configFrom(options, form));
      location.assign(`/?game=${encodeURIComponent(id)}`);
    } catch (e) {
      setError(e as Error);
      setBusy(false);
    }
  }

  return (
    <>
      <title>{`New game of ${title}`}</title>
      <h1>{title}</h1>
      <form className="card" onSubmit={create}>
        <p>{summary}</p>
        <NameInput />
        {Object.entries(options ?? {}).map(([name, option]) => (
          <OptionInput key={name} name={name} option={option} />
        ))}
        <button type="submit" className="primary" disabled={busy}>
          Create game
        </button>
        {error && (
          <p className="error" role="alert">
            {error.message}
          </p>
        )}
      </form>
    </>
  );
}

function OptionInput({ name, option }: { name: string; option: Option }) {
  const { label, type } = option;
  if (type === 'boolean') {
    return (
      <label className="checkbox">
        <input type="checkbox" name={name} defaultChecked={option.default} /> {label}
      </label>
    );
  }
  if (type === 'timeLimit') {
    return (
      <label>
        {label}, in seconds
        <input type="number" name={name} min={1} placeholder="No limit" />
      </label>
    );
  }
  return (
    <label>
      {label} ({option.min}–{option.max})
      <input type="number" name={name} min={option.min} max={option.max} defaultValue={option.default} required />
    </label>
  );
}
