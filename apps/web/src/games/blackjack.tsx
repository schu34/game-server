import {
  handValue,
  isBlackjack,
  type BlackjackMove,
  type BlackjackView,
  type HandResult,
  type SeatStatus,
  type VisibleCard,
} from '@gs/game-blackjack';
import { defineGameUi, type BoardProps } from '#src/game-ui.ts';
import '#src/games/blackjack.css';

type Props = BoardProps<BlackjackView, BlackjackMove>;

const RANKS: { [rank: string]: string } = { A: 'ace', T: '10', J: 'jack', Q: 'queen', K: 'king' };
const SUITS: { [suit: string]: { name: string; symbol: string } } = {
  S: { name: 'spades', symbol: '♠' },
  H: { name: 'hearts', symbol: '♥' },
  D: { name: 'diamonds', symbol: '♦' },
  C: { name: 'clubs', symbol: '♣' },
};
const STATUSES: { [status in SeatStatus]: string } = { in: '', stood: 'stood', bust: 'bust', blackjack: 'blackjack' };

function Card({ card }: { card: VisibleCard }) {
  if (card === null) return <li className="playing-card back" aria-label="face down" />;
  const [rank, suit] = [card[0]!, SUITS[card[1]!]!];
  const red = suit.name === 'hearts' || suit.name === 'diamonds';
  return (
    <li className={`playing-card ${red ? 'red-suit' : ''}`} aria-label={`${RANKS[rank] ?? rank} of ${suit.name}`}>
      {rank === 'T' ? '10' : rank}
      <span>{suit.symbol}</span>
    </li>
  );
}

function Hand({ name, cards, note }: { name: string; cards: readonly VisibleCard[]; note?: string }) {
  return (
    <div className="hand">
      <p>
        {name}
        {note && <span className="muted"> · {note}</span>}
      </p>
      <ul className="cards" aria-label={`${name}: cards`}>
        {cards.map((card, i) => (
          <Card key={i} card={card} />
        ))}
      </ul>
    </div>
  );
}

function Board({ view, canMove, move, nameOf }: Props) {
  const { hand, hands, dealer, order, seats, history } = view.state;
  const act = (action: BlackjackMove['action']) => (canMove ? () => move({ action }) : undefined);
  return (
    <>
      {view.status === 'active' && (
        <section className="table">
          <h2>
            Hand {hand} of {hands}
          </h2>
          <Hand name="Dealer" cards={dealer} />
          {order.map((player) => {
            const { cards, status } = seats[player]!;
            return <Hand key={player} name={nameOf(player)} cards={cards} note={STATUSES[status]} />;
          })}
          {view.you !== null && (
            <div className="buttons">
              <button type="button" className="primary" aria-disabled={!canMove} onClick={act('hit')}>
                Hit
              </button>
              <button type="button" aria-disabled={!canMove} onClick={act('stand')}>
                Stand
              </button>
            </div>
          )}
        </section>
      )}
      {/* All of them, newest first: one move can end several hands, when the next deal leaves nobody anything to do. */}
      {history.map((result) => <Result key={result.hand} result={result} order={order} nameOf={nameOf} />).reverse()}
    </>
  );
}

const signed = (points: number) => (points > 0 ? `+${points}` : `${points}`);

/** A hand can be over as soon as it's dealt, which is puzzling unless the page says why. */
function whyItEnded({ dealer, players }: HandResult): string {
  if (isBlackjack(dealer)) return 'The dealer had a blackjack, so the hand ended before anyone could act.';
  const hands = Object.values(players).map(({ cards }) => cards);
  if (hands.every(isBlackjack)) return 'Every player had a blackjack, so there was nothing to decide.';
  if (hands.every((cards) => isBlackjack(cards) || handValue(cards) > 21)) {
    return 'Nobody stood, so the dealer didn’t draw.';
  }
  const total = handValue(dealer);
  return total > 21 ? `The dealer went bust with ${total}.` : `The dealer stood on ${total}.`;
}

function Result({ result, order, nameOf }: { result: HandResult; order: readonly string[] } & Pick<Props, 'nameOf'>) {
  return (
    <section className="table result">
      <h2>Hand {result.hand} result</h2>
      <p>{whyItEnded(result)}</p>
      <Hand name="Dealer" cards={result.dealer} />
      {order.map((player) => {
        const { cards, points } = result.players[player]!;
        return <Hand key={player} name={nameOf(player)} cards={cards} note={`${signed(points)} points`} />;
      })}
    </section>
  );
}

export const blackjackUi = defineGameUi<BlackjackView, BlackjackMove>({
  title: 'Blackjack',
  summary:
    'Get closer to 21 than the dealer without going over. Your first two cards are hidden from the other players. A blackjack scores 3, a win 2 and a loss −2, and the highest score after the last hand wins.',
  Board,
  playerNote: (state, player) => `score ${state.seats[player]!.score}`,
});
