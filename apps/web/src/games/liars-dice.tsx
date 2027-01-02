import type { SubmitEvent } from 'react';
import { usePhaseState } from '@gs/react';
import { beats, diceInPlay, type LiarsDiceMove, type LiarsDiceView, type RoundResult } from '@gs/game-liars-dice';
import { defineGameUi, type BoardProps } from '#src/game-ui.ts';
import '#src/games/liars-dice.css';

type Props = BoardProps<LiarsDiceView, LiarsDiceMove>;

const FACES = ['⚀', '⚁', '⚂', '⚃', '⚄', '⚅'];

/** `matching` highlights the dice that count towards a bid. */
function Dice({ dice, matching }: { dice: readonly number[]; matching?: (die: number) => boolean }) {
  return (
    <span className="dice" role="img" aria-label={dice.join(', ')}>
      {dice.map((die, i) => (
        <span key={i} className={matching?.(die) ? 'matching' : ''}>
          {FACES[die - 1]}
        </span>
      ))}
    </span>
  );
}

const bidText = ({ quantity, face }: { quantity: number; face: number }) =>
  `${quantity} × ${FACES[face - 1]} (${face}s)`;

function Board({ view, canMove, move, nameOf }: Props) {
  const { bids, yourDice, onesWild, round, history } = view.state;
  const lastRound = history.at(-1);
  return (
    <>
      {lastRound && <Reveal result={lastRound} onesWild={onesWild} nameOf={nameOf} />}
      {view.status === 'active' && (
        <section className="round">
          <h2>Round {round}</h2>
          {yourDice.length > 0 && (
            <p>
              Your dice: <Dice dice={yourDice} />
            </p>
          )}
          <p className="muted">{onesWild ? 'Ones are wild: they count as every face.' : 'Ones are not wild.'}</p>
          {bids.length === 0 ? (
            <p>No bids yet.</p>
          ) : (
            <ol className="bids" aria-label="Bids">
              {bids.map((bid, i) => (
                <li key={i}>
                  {nameOf(bid.player)} bid {bidText(bid)}
                </li>
              ))}
            </ol>
          )}
          {canMove && <Controls view={view} move={move} />}
        </section>
      )}
    </>
  );
}

function Controls({ view, move }: Pick<Props, 'view' | 'move'>) {
  const last = view.state.bids.at(-1);
  const most = diceInPlay(view.state);
  // Only a starting point, which is higher than the last bid whenever there are enough dice.
  const suggestion = { quantity: Math.min((last?.quantity ?? 0) + 1, most), face: last?.face ?? 2 };
  const [bid, setBid] = usePhaseState(view.phase, suggestion);
  const allowed = bid.quantity >= 1 && bid.quantity <= most && beats(bid, last);

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    move({ action: 'bid', ...bid });
  }

  return (
    <form className="bid" onSubmit={submit}>
      <label>
        How many
        <input
          type="number"
          min={1}
          max={most}
          required
          value={bid.quantity || ''}
          onChange={(event) => setBid({ ...bid, quantity: event.target.valueAsNumber || 0 })}
        />
      </label>
      <fieldset>
        <legend>Of which face</legend>
        {FACES.map((symbol, i) => (
          <label key={symbol} className="face">
            <input
              type="radio"
              name="face"
              aria-label={`${i + 1}s`}
              checked={bid.face === i + 1}
              onChange={() => setBid({ ...bid, face: i + 1 })}
            />
            <span aria-hidden="true">{symbol}</span>
          </label>
        ))}
      </fieldset>
      <button type="submit" className="primary" disabled={!allowed}>
        Bid {bid.quantity} × {bid.face}s
      </button>
      {last && (
        <button type="button" onClick={() => move({ action: 'liar' })}>
          Call liar
        </button>
      )}
      {!allowed && <p className="muted">Bid more dice than the last bid, or as many of a higher face.</p>}
    </form>
  );
}

function Reveal({ result, onesWild, nameOf }: { result: RoundResult; onesWild: boolean } & Pick<Props, 'nameOf'>) {
  const bid = result.bids.at(-1)!;
  return (
    <section className="reveal">
      <h2>Round {result.round} result</h2>
      <p>
        {nameOf(bid.player)} bid {bidText(bid)}. {nameOf(result.caller)} called liar. There were {result.count}.{' '}
        <strong>{nameOf(result.loser)} lost a die.</strong>
      </p>
      <ul>
        {Object.entries(result.dice)
          .filter(([, dice]) => dice.length > 0)
          .map(([player, dice]) => (
            <li key={player}>
              {nameOf(player)}: <Dice dice={dice} matching={(die) => die === bid.face || (onesWild && die === 1)} />
            </li>
          ))}
      </ul>
    </section>
  );
}

export const liarsDiceUi = defineGameUi<LiarsDiceView, LiarsDiceMove>({
  title: 'Liar’s Dice',
  summary:
    'Bid on how many dice of a face there are on the whole table, when you can only see your own. Each bid must beat the last. Or call the last bidder a liar: whoever was wrong loses a die.',
  Board,
  playerNote(state, player) {
    const left = state.diceLeft[player]!;
    return left === 0 ? 'out' : `${left} ${left === 1 ? 'die' : 'dice'}`;
  },
});
