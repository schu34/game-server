/**
 * @gs/react — what every web UI for a game needs, over `@gs/client`. It knows nothing about any game, and renders nothing.
 *
 *   const { session, viewer, saved, join, resume } = useSeat<State, Move>(server, gameId);
 *   const { view, deadline, move, … } = useGame(viewer, session);
 *   const secondsLeft = useSecondsLeft(deadline);
 */
export type { SavedSeat } from '#src/seats.ts';
export { useGame, type Connection, type LiveGame } from '#src/use-game.ts';
export { usePhaseState } from '#src/use-phase-state.ts';
export { createAndJoin, useSeat, type SeatControls } from '#src/use-seat.ts';
export { useSecondsLeft } from '#src/use-seconds-left.ts';
