const test = require('node:test');
const assert = require('node:assert');
const engine = require('../engine.js')();
const { readGame, writeGame, resultOf } = require('../notation.js');

const read = text => readGame(text, engine);

test('reads a full PGN with headers, comments, side lines and marks', () => {
  const g = read(`[Event "Friendly"]
[White "Julien"]
[Black "?"]

1. e4 {[%clk 0:09:58] a (good) start} e5 2. Nf3! $1 (2. f4 exf4 (2... d5) 3. Nf3) 2... Nc6 ; the usual
3. Bb5 a6 4. O-O?? Nf6 1-0  1. d4 d5`);
  assert.equal(g.problem, '');
  assert.equal(g.white, 'Julien'); assert.equal(g.black, '');
  assert.deepEqual(g.moves, ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5', 'a7a6', 'e1g1', 'g8f6']);
});

test('reads moves one per line, with other words around them', () => {
  assert.deepEqual(read('Moves\n1.\nd4\nd5\n2.\nc4\nc6').moves, ['d2d4', 'd7d5', 'c2c4', 'c7c6']);
});

test('reads other ways to write moves', () => {
  assert.deepEqual(read('e2e4 e7-e5 ♘f3 Nb8c6 Bc4 Bc5 0-0').moves, ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'f8c5', 'e1g1']);
  assert.deepEqual(read('[FEN "8/P6k/8/8/8/8/8/K7 w - - 0 1"]\n1. a8=N Kg7').moves, ['a7a8n', 'h7g7']);
  assert.deepEqual(read('[FEN "8/P6k/8/8/8/8/8/K7 w - - 0 1"]\n1. a8Q').moves, ['a7a8q']);
});

test('reads a position', () => {
  const g = read('4k3/8/8/8/8/8/4P3/4K3 b - - 0 1');
  assert.equal(g.problem, ''); assert.equal(g.moves.length, 0);
  assert.equal(g.start, '4k3/8/8/8/8/8/4P3/4K3 b - - 0 1');
});

test('says what is wrong', () => {
  const g = read('1. e4 e5 2. Ke3 Nc6');
  assert.deepEqual(g.moves, ['e2e4', 'e7e5']);
  assert.match(g.problem, /Move 2 for White, “Ke3”/);
  assert.match(read('hello there').problem, /could not find/);
  assert.match(read('8/8/8/8/8/8/8/K7 w - - 0 1').problem, /Black needs exactly one king/);
  assert.match(read('').problem, /could not find/);
});

test('refuses positions that cannot be played', () => {
  const p = fen => engine.problemWith(fen);
  assert.equal(p(engine.START), '');
  assert.match(p('4k3/8/8/8/8/8/8/4R1K1 w - - 0 1'), /Black is in check/);
  assert.match(p('P3k3/8/8/8/8/8/8/4K3 w - - 0 1'), /Pawns/);
  assert.match(p('4k3/8/8/8/8/8/8/4K2 w - - 0 1'), /not a valid/);
  assert.match(p('4k3/8/8/8/8/pppppppp/pppppppp/4K3 w - - 0 1'), /more than 16/);
  // Castling rights without a rook are ignored, and so is an impossible en passant square.
  engine.setFen('4k3/8/8/8/8/8/8/4K3 w KQkq e6 0 1');
  assert.match(engine.getFen(), / w - - /);
});

test('replays a real game to checkmate', () => {
  const g = read(`1. d4 d5 2. c4 c6 3. Nf3 Nf6 4. e3 Bf5 5. Nc3 e6 6. Nh4 Be4 7. f3 Bg6 8. Qb3 Qb6 9. Nxg6 hxg6 10. Bd2 Nbd7
    11. Be2 dxc4 12. Qxc4 Rd8 13. O-O-O Qc7 14. f4 a6 15. Bf3 Nb6 16. Qe2 c5 17. dxc5 Bxc5 18. Kb1 O-O 19. g4 Nbd5 20. g5 Nxc3+
    21. Bxc3 Nd5 22. Rd3 Qb6 23. Be5 a5 24. h4 Nb4 25. Rc3 Nd5 26. Rb3 Qa6 27. Rb5 Bxe3 28. a4 Qa7 29. h5 Nxf4 30. Qh2 Rd2
    31. Qh4 gxh5 32. Bxh5 Ng2 33. Bxf7+ Kxf7 34. Qh7 Rd7 35. Bxg7 Ke8 36. Qg6+ Kd8 37. Bxf8 Qd4 38. Bc5 Qd3+ 39. Qxd3 Rxd3
    40. Rxb7 Kc8 41. g6 Bxc5 42. g7 Rg3 43. Rf7 Bb6 44. Rh8+ Bd8 45. g8=R Rxg8 46. Rxg8 Ne3 47. Rff8 Kd7 48. Rxd8+ Ke7
    49. Rde8+ Kd7 50. Ra8 Nc4 51. Ra6 Ke7 52. Rg6 Nd6 53. Ra7+ Nb7 54. Rxb7+ Kd6 55. Rb5 Kc6 56. Rxe6+ Kd7 57. Rg6 Kc7
    58. Rh5 Kb7 59. Rh7+ Kc8 60. Rg8#`);
  assert.equal(g.problem, ''); assert.equal(g.moves.length, 119);
  assert.equal(engine.status(), 'checkmate');
});

test('writes a game that it can read back', () => {
  const text = moves => {
    engine.setFen(engine.START);
    const names = moves.map(m => { const name = engine.san(engine.fromUci(m)); engine.play(m); return name; });
    return writeGame({ start: engine.START, names, white: 'Julien "J"', black: '', result: resultOf(engine), date: '2026.12.25' }, engine.START);
  };
  const mate = text(['f2f3', 'e7e5', 'g2g4', 'd8h4']);
  assert.match(mate, /\[Date "2026\.12\.25"\]\n/); assert.match(mate, /\[White "Julien 'J'"\]/); assert.match(mate, /\[Result "0-1"\]\n\n1\. f3 e5 2\. g4 Qh4# 0-1\n$/);
  assert.match(text(['e2e4']), /\n1\. e4 \*\n$/);
  const dance = ['g1f3', 'g8f6', 'f3g1', 'f6g8'], long = Array(10).fill(dance).flat();
  assert.match(text([...dance, ...dance]), /1\/2-1\/2\n$/);
  assert.ok(text(long).split('\n').every(line => line.length < 80));
  assert.deepEqual(read(text(long)).moves, long);
});

test('writes a game that starts from another position', () => {
  const start = '4k3/8/8/8/8/8/4P3/4K3 b - - 0 7', text = writeGame({ start, names: ['Kd7', 'e4', 'Kd6'], white: '', black: '', result: '*' }, engine.START);
  assert.match(text, /\n7\.\.\. Kd7 8\. e4 Kd6 \*\n$/);
  const g = read(text);
  assert.equal(g.start, start); assert.deepEqual(g.moves, ['e8d7', 'e2e4', 'd7d6']);
});
