/** Gives Node a browser's globals. Import this before React or Testing Library, which look for them when they load. */
import { Window } from 'happy-dom';

const window = new Window({ url: 'http://localhost/' });
const globals = {
  window,
  document: window.document,
  localStorage: window.localStorage,
  sessionStorage: window.sessionStorage,
  IS_REACT_ACT_ENVIRONMENT: true,
};
for (const [name, value] of Object.entries(globals)) {
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

/** What a new tab starts with: the same `localStorage`, but its own `sessionStorage`. */
export function openNewTab(): void {
  sessionStorage.clear();
}
