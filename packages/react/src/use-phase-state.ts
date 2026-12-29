import { useState } from 'react';

/**
 * Like `useState`, for a choice the player is still making, such as the piece they picked up. It goes back to `initial`
 * when `phase` changes: a choice made for an earlier turn or round must not be sent as a move in a later one.
 */
export function usePhaseState<TValue>(phase: number, initial: TValue): [TValue, (value: TValue) => void] {
  const [state, setState] = useState({ phase, value: initial });
  return [state.phase === phase ? state.value : initial, (value) => setState({ phase, value })];
}
