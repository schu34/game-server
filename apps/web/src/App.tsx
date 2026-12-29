import { GameScreen } from './GameScreen.tsx';
import { Home } from './Home.tsx';
import { NewGame } from './NewGame.tsx';

/** `/` lists the games, `/?new=<type>` creates one, and `/?game=<id>` is one, to play or watch. */
export function App() {
  const params = new URLSearchParams(location.search);
  const gameId = params.get('game');
  const newType = params.get('new');
  return (
    <main>
      <nav>
        <a href="/">All games</a>
      </nav>
      {gameId ? <GameScreen gameId={gameId} /> : newType ? <NewGame type={newType} /> : <Home />}
    </main>
  );
}
