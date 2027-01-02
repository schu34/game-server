import { usePhaseState } from '@gs/react';
import { cycleOf, ROUNDS_PER_CYCLE, type Decision, type RoundResult, type UndercutGame } from '@gs/game-undercut';
import type { SimultaneousView } from '@gs/sdk';
import { defineGameUi, type BoardProps } from '#src/game-ui.ts';
import '#src/games/undercut.css';

type View = SimultaneousView<Decision, UndercutGame>;
type Props = BoardProps<View, Decision>;

function Board({ view, canMove, move, nameOf }: Props) {
  const { game, yourDecision } = view.state;
  const { round, cycles, step, seats, pairs, history } = game;
  const lastRound = history.at(-1);
  return (
    <>
      {view.status === 'active' && (
        <section className="undercut">
          <h2>
            Round {round} of {cycles * ROUNDS_PER_CYCLE}, cycle {cycleOf(round)} of {cycles}
          </h2>
          <p>
            {step === 'pick'
              ? 'Everyone picks two cards in secret. Then all the pairs are shown.'
              : 'Everyone plays one card of their pair in secret. The lowest card that nobody else plays wins.'}
          </p>
          <ul className="hands" aria-label={step === 'pick' ? 'Hands' : 'Pairs'}>
            {Object.entries(seats)
              .filter(([, seat]) => seat.status === 'playing')
              .map(([player, seat]) => (
                <li key={player}>
                  {nameOf(player)}: <strong>{(pairs[player] ?? seat.hand).join(' ')}</strong>
                </li>
              ))}
          </ul>
          {view.you !== null && canMove && step === 'pick' && (
            <Pick hand={seats[view.you]!.hand} phase={view.phase} move={move} />
          )}
          {view.you !== null && canMove && step === 'play' && <Play pair={pairs[view.you]!} move={move} />}
          {yourDecision && (
            <p>
              {'pick' in yourDecision
                ? `You picked ${yourDecision.pick.join(' and ')}.`
                : `You played ${yourDecision.play}.`}
            </p>
          )}
        </section>
      )}
      {lastRound && <Result result={lastRound} game={game} nameOf={nameOf} />}
    </>
  );
}

type PickProps = { hand: readonly number[]; phase: number; move: Props['move'] };

function Pick({ hand, phase, move }: PickProps) {
  const [picked, setPicked] = usePhaseState<readonly number[]>(phase, []);
  const toggle = (card: number) =>
    // A third card replaces the first.
    setPicked(picked.includes(card) ? picked.filter((other) => other !== card) : [...picked.slice(-1), card]);
  return (
    <>
      <div className="buttons number-cards" role="group" aria-label="Your hand: pick two cards">
        {hand.map((card) => (
          <button key={card} type="button" aria-pressed={picked.includes(card)} onClick={() => toggle(card)}>
            {card}
          </button>
        ))}
      </div>
      <button
        type="button"
        className="primary"
        disabled={picked.length !== 2}
        onClick={() => move({ pick: [...picked] })}
      >
        {picked.length === 2 ? `Pick ${picked.join(' and ')}` : 'Pick two cards'}
      </button>
    </>
  );
}

function Play({ pair, move }: { pair: readonly number[]; move: Props['move'] }) {
  return (
    <div className="buttons number-cards" role="group" aria-label="Your pair: play one card">
      {pair.map((card) => (
        <button key={card} type="button" onClick={() => move({ play: card })}>
          Play {card}
        </button>
      ))}
    </div>
  );
}

function Result({ result, game, nameOf }: { result: RoundResult; game: UndercutGame } & Pick<Props, 'nameOf'>) {
  const endedCycle = result.round % ROUNDS_PER_CYCLE === 0;
  const safe = endedCycle ? game.cycleResults.at(-1)?.safe : null;
  return (
    <section className="undercut result">
      <h2>Round {result.round} result</h2>
      <p>
        <strong>
          {result.winner === null
            ? 'Every card was matched, so nobody won.'
            : `${nameOf(result.winner)} won with a ${result.played[result.winner]}.`}
        </strong>
        {safe && ` ${nameOf(safe)} left the game safely, with the most tokens in cycle ${cycleOf(result.round)}.`}
      </p>
      <ul className="hands">
        {Object.entries(result.played).map(([player, card]) => (
          <li key={player}>
            {nameOf(player)} played <strong>{card}</strong> from {result.pairs[player]!.join(' and ')}
            {result.autoPlayed.includes(player) && ' (out of time)'}
          </li>
        ))}
      </ul>
    </section>
  );
}

export const undercutUi = defineGameUi<View, Decision>({
  title: 'Undercut',
  summary:
    'Everyone picks two cards from 1 to 8, then plays one of them. The lowest card that nobody else played wins the round. After each cycle of six rounds, the leader is safe; at the end, the player with the fewest tokens loses.',
  Board,
  playerNote({ game }, player) {
    const { tokens, status } = game.seats[player]!;
    return `${tokens} ${tokens === 1 ? 'token' : 'tokens'}${status === 'playing' ? '' : `, ${status}`}`;
  },
});
