import type { SubmitEvent } from 'react';
import { usePhaseState } from '@gs/react';
import type { RoundResult, TwoThirdsGame } from '@gs/game-two-thirds';
import type { SimultaneousView } from '@gs/sdk';
import { defineGameUi, type BoardProps } from '#src/game-ui.ts';
import '#src/games/two-thirds.css';

type View = SimultaneousView<number, TwoThirdsGame>;
/** What the game's `parseDecision` takes. Its own decision type is the number inside. */
type Move = { guess: number };
type Props = BoardProps<View, Move>;

function Board({ view, move, nameOf }: Props) {
  const { round, deciders, decided, game } = view.state;
  // `canMove` is false once you have guessed, but you may change your guess until the round ends.
  const guessing = view.you !== null && deciders.includes(view.you);
  return (
    <>
      {view.status === 'active' && (
        <section className="two-thirds">
          <h2>
            Round {round} of {game.rounds}
          </h2>
          <p className="muted">
            {decided.length} of {deciders.length} have guessed.
          </p>
          {guessing && <Guess view={view} move={move} />}
        </section>
      )}
      {game.history.map((result, i) => <Result key={i} round={i + 1} result={result} nameOf={nameOf} />).reverse()}
    </>
  );
}

function Guess({ view, move }: Pick<Props, 'view' | 'move'>) {
  const { yourDecision } = view.state;
  const [guess, setGuess] = usePhaseState(view.phase, yourDecision === null ? '' : String(yourDecision));

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    move({ guess: Number(guess) });
  }

  return (
    <form onSubmit={submit}>
      <label>
        Your guess (0–100)
        <input
          type="number"
          min={0}
          max={100}
          required
          value={guess}
          onChange={(event) => setGuess(event.target.value)}
        />
      </label>
      <button type="submit" className="primary">
        {yourDecision === null ? 'Guess' : 'Change guess'}
      </button>
      {yourDecision !== null && <p>You guessed {yourDecision}. You can change it until everyone has guessed.</p>}
    </form>
  );
}

const rounded = (value: number) => value.toFixed(1);

function Result({ round, result, nameOf }: { round: number; result: RoundResult } & Pick<Props, 'nameOf'>) {
  const { guesses, missing, average, target, winners } = result;
  return (
    <section className="two-thirds result">
      <h2>Round {round} result</h2>
      {average !== null && target !== null ? (
        <p>
          The average was {rounded(average)}, and two-thirds of it is <strong>{rounded(target)}</strong>.
        </p>
      ) : (
        <p>Nobody guessed in time.</p>
      )}
      <ul>
        {Object.entries(guesses).map(([player, guess]) => (
          <li key={player}>
            {nameOf(player)} guessed <strong>{guess}</strong>
            {winners.includes(player) && ' and scored a point'}
          </li>
        ))}
        {missing.map((player) => (
          <li key={player}>{nameOf(player)} ran out of time</li>
        ))}
      </ul>
    </section>
  );
}

export const twoThirdsUi = defineGameUi<View, Move>({
  title: 'Two-thirds of the average',
  summary:
    'Everyone secretly guesses a number from 0 to 100. Whoever is closest to two-thirds of the average scores a point, and the most points after the last round wins.',
  Board,
  playerNote: ({ game }, player) => `score ${game.scores[player]}`,
});
