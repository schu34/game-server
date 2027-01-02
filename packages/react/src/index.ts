/**
 * @gs/react — what every web UI for a game needs, over `@gs/client`. It knows nothing about any game, and renders nothing.
 *
 *   const { session, viewer, saved, join, resume } = useSeat<State, Move>(server, gameId);
 *   const { view, deadline, move, … } = useGame(viewer, session);
 *   const secondsLeft = useSecondsLeft(deadline);
 */
export type { SavedSeat } from './seats.ts';
export { useGame, type Connection, type LiveGame } from './use-game.ts';
export { usePhaseState } from './use-phase-state.ts';
export { createAndJoin, useSeat, type SeatControls } from './use-seat.ts';
export { useSecondsLeft } from './use-seconds-left.ts';
