import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { notYourTurn } from '@gs/sdk';
import { playMove, startGame, unwrap } from '@gs/sdk/testing';
import {
  checkers,
  legalPaths,
  MAX_QUIET_MOVES,
  movePiece,
  type Board,
  type Cell,
  type CheckersState,
  type Color,
  type Piece,
} from '../src/index.ts';

/** A board from a picture, top row first: `b` and `r` are men, `B` and `R` kings, `.` is empty. Missing rows are empty. */
const board = (...rows: string[]): Board =>
  Array.from({ length: 8 }, (_, row) =>
    [...(rows[row] || '........')].map((cell) => (cell === '.' ? null : (cell as Piece))),
  );
/** Squares written as row then column: `path('21 30')`. */
const path = (text: string): Cell[] =>
  text.split(' ').map((cell) => ({ row: Number(cell[0]), column: Number(cell[1]) }));
/** Legal moves in the same notation, sorted. */
const legal = (position: Board, color: Color) =>
  legalPaths(position, color)
    .map((cells) => cells.map(({ row, column }) => `${row}${column}`).join(' '))
    .sort();

const start = (config?: unknown) => startGame(checkers, ['a', 'b'], config);
/** A game with this position. a is black, b is red. */
const position = (pieces: Board, turn = 'a'): CheckersState => ({ ...start(), board: pieces, turn });
const move = (state: CheckersState, text: string, now = 0) =>
  playMove(checkers, state, state.turn, { path: path(text) }, now);
const errorFor = (state: CheckersState, text: string) => {
  const result = checkers.parseMove({ path: path(text) }, state, state.turn);
  return result.ok ? null : result.error;
};

describe('checkers moves', () => {
  it('finds exactly as many games of each length as are known to exist', () => {
    // Published counts of the move sequences from the starting position, 1 to 6 moves long.
    const count = (position: Board, color: Color, depth: number): number =>
      depth === 0
        ? 1
        : legalPaths(position, color).reduce(
            (sum, cells) => sum + count(movePiece(position, cells), color === 'black' ? 'red' : 'black', depth - 1),
            0,
          );
    const found = [1, 2, 3, 4, 5, 6].map((depth) => count(start().board, 'black', depth));
    assert.deepEqual(found, [7, 49, 302, 1469, 7361, 36768]);
  });

  it('moves men forward only, and kings both ways', () => {
    assert.deepEqual(legal(board('', '', '', '..b.....'), 'black'), ['32 41', '32 43']);
    assert.deepEqual(legal(board('', '', '', '..r.....'), 'red'), ['32 21', '32 23']);
    for (const king of ['B', 'R'] as const) {
      const color = king === 'B' ? 'black' : 'red';
      assert.deepEqual(legal(board('', '', '', `..${king}.....`), color), ['32 21', '32 23', '32 41', '32 43']);
    }
  });

  it('must capture when it can, with any piece that can', () => {
    const pieces = board('.b......', '........', '...b.b..', '....r...');
    assert.deepEqual(legal(pieces, 'black'), ['23 45', '25 43']);
    assert.deepEqual(movePiece(pieces, path('23 45')), board('.b......', '', '.....b..', '', '.....b..'));
  });

  it('cannot jump its own pieces, two in a row, or off the board', () => {
    assert.deepEqual(legal(board('b.......', '.b......', '..r.....', '...r....'), 'black'), ['11 20']);
    assert.deepEqual(legal(board('', '', '', '......b.', '.......r'), 'black'), ['36 45']);
  });

  it('must finish a multiple jump, whichever way it goes', () => {
    const pieces = board('..b.....', '...r....', '........', '...r.r..');
    assert.deepEqual(legal(pieces, 'black'), ['02 24 42', '02 24 46']);
    assert.deepEqual(movePiece(pieces, path('02 24 42')), board('', '', '', '.....r..', '..b.....'));
  });

  it('crowns a man on the far row, which ends its move', () => {
    const pieces = board('', '', '', '', '', '.b......', '..r.r...');
    assert.deepEqual(legal(pieces, 'black'), ['51 73']); // a king could go on to take the other piece
    assert.equal(movePiece(pieces, path('51 73'))[7]![3], 'B');
    assert.equal(movePiece(board('', '..r.....'), path('12 01'))[0]![1], 'R');
  });

  it('lets a king jump in a circle back to where it started', () => {
    const pieces = board('', '..r.r...', '.B......', '..r.r...');
    const circle = '21 03 25 43 21';
    assert.ok(legal(pieces, 'black').includes(circle));
    assert.deepEqual(movePiece(pieces, path(circle)), board('', '', '.B......'));
  });
});

describe('checkers rules', () => {
  it('has no time limit unless configured', () => {
    assert.equal(checkers.deadline!(start()), null);
  });

  it('tells apart two routes between the same squares', () => {
    const state = position(board('...b....', '..r.r...', '', '..r.r...'));
    assert.deepEqual(move(state, '03 21 43').board, board('', '....r...', '', '....r...', '...b....'));
    assert.deepEqual(move(state, '03 25 43').board, board('', '..r.....', '', '..r.....', '...b....'));
  });

  it('accepts the longest possible move, of nine jumps', () => {
    const reds = '..r.r.r.';
    const state = position(board('.B......', reds, '', reds, '', reds));
    const after = move(state, '01 23 05 27 45 23 41 63 45 67');
    assert.deepEqual(after.board, board('', '', '', '', '', '', '.......B'));
  });

  it('starts with twelve men each, and black to move', () => {
    const state = start();
    assert.deepEqual(
      state.board,
      board('.b.b.b.b', 'b.b.b.b.', '.b.b.b.b', '', '', 'r.r.r.r.', '.r.r.r.r', 'r.r.r.r.'),
    );
    assert.deepEqual(state.colors, { a: 'black', b: 'red' });
    assert.deepEqual(checkers.activePlayers(state), ['a']);
    assert.equal(checkers.outcome(state), null);
  });

  it('validates config', () => {
    assert.deepEqual(unwrap(checkers.parseConfig(undefined)), { turnTimeMs: null });
    for (const bad of [{ size: 10 }, { turnTimeMs: 0 }]) assert.equal(checkers.parseConfig(bad).ok, false);
  });

  it('rejects malformed moves, and keeps only the squares', () => {
    const state = start();
    const [from, to] = path('21 30') as [Cell, Cell];
    for (const bad of [
      null,
      {},
      { path: '21 30' },
      { path: [] },
      { path: [from] },
      { path: [from, null] },
      { path: [from, { row: 3 }] },
      { path: [from, { row: 3, column: 8 }] },
      { path: new Array(2) },
      { path: Array(11).fill(from) },
    ]) {
      assert.equal(checkers.parseMove(bad, state, 'a').ok, false, JSON.stringify(bad));
    }
    const input = { path: [{ ...from, extra: 1 }, to], extra: 1 };
    assert.deepEqual(unwrap(checkers.parseMove(input, state, 'a')), { path: [from, to] });
  });

  it('lists the legal moves for the player whose turn it is', () => {
    const state = position(board('..b.....', '...r....', '........', '...r....'));
    assert.deepEqual(checkers.legalMoves!(state, 'a'), [{ path: path('02 24 42') }]);
    assert.deepEqual(checkers.legalMoves!(state, 'b'), []);
    assert.equal(checkers.legalMoves!(start(), 'a').length, 7);
  });

  it('says why a move is illegal', () => {
    for (const text of ['21 31', '21 12', '50 41', '33 44']) {
      assert.equal(errorFor(start(), text), 'That piece cannot move there', text);
    }
    const jumpable = position(board('..b.....', '...r....', '........', '...r....'));
    assert.equal(errorFor(jumpable, '02 11'), 'You must make one of the available captures');
    assert.match(errorFor(jumpable, '02 24')!, /keep jumping/);
    assert.equal(errorFor(jumpable, '02 24 42 60'), 'You must make one of the available captures');
    assert.equal(errorFor(jumpable, '02 24 42'), null);
  });

  it('alternates turns, whole multiple jumps included, and leaves the previous state alone', () => {
    const before = position(board('..b.....', '...r....', '........', '...r....', '', '', '', 'r.......'));
    const copy = structuredClone(before);
    const after = move(before, '02 24 42');
    assert.deepEqual(before, copy);
    assert.deepEqual(checkers.activePlayers(after), ['b']);
    assert.equal(before.lastMove, null);
    assert.deepEqual(after.lastMove, { path: path('02 24 42') });
    assert.deepEqual(checkers.parseMove({ path: path('42 51') }, after, 'a'), notYourTurn());
  });

  it('is won by taking the last piece', () => {
    const state = move(position(board('..b.....', '...r....')), '02 24');
    assert.deepEqual(checkers.outcome(state), { winners: ['a'] });
    assert.deepEqual(checkers.activePlayers(state), []);
  });

  it('is lost by a player who has pieces but no move', () => {
    // Red's only man is behind a black one that has another behind it, so it can neither move nor jump.
    const state = move(
      position(board('........', '..b.....', '.b......', 'r.......', '', '', '', '......B.')),
      '76 65',
    );
    assert.deepEqual(legal(state.board, 'red'), []);
    assert.deepEqual(checkers.outcome(state), { winners: ['a'] });
  });

  it('is won, not drawn, by blocking the other player with the 80th quiet move', () => {
    const blocked = position(board('........', '..b.....', '.b......', 'r.......', '', '', '', '......B.'));
    const state = move({ ...blocked, quietMoves: MAX_QUIET_MOVES - 1 }, '76 65');
    assert.equal(state.quietMoves, MAX_QUIET_MOVES);
    assert.deepEqual(checkers.outcome(state), { winners: ['a'] });
  });

  it('is a draw after 80 moves without a capture or a man moving', () => {
    const kings = board('.B......', '', '..b.....', '', '', '', '', 'R.......');
    let state: CheckersState = { ...position(kings), quietMoves: MAX_QUIET_MOVES - 1 };
    assert.equal(checkers.outcome(state), null);
    assert.equal(move(state, '22 31').quietMoves, 0); // a man moved
    state = move(state, '01 10');
    assert.deepEqual(checkers.outcome(state), { draw: true });
    const capture = { ...position(board('.B......', '..r.....', '', '', '', '', '', 'R.......')), quietMoves: 79 };
    assert.equal(move(capture, '01 23').quietMoves, 0);
  });

  it('a player who runs out of time loses', () => {
    const state = move(start({ turnTimeMs: 1000 }), '21 30', 400);
    assert.equal(checkers.deadline!(state), 1400);
    const expired = checkers.onDeadline!(state, { now: 1400 });
    assert.deepEqual(checkers.outcome(expired), { winners: ['a'] });
    assert.deepEqual(expired.lastMove, { path: path('21 30') }); // running out of time isn't a move
    assert.equal(checkers.deadline!(expired), null);
  });
});
