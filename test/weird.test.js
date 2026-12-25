const test = require('node:test');
const assert = require('node:assert');
const createEngine = require('../engine.js');
const { THEMES, chooseTheme, jokesFor, allowanceFor, star } = require('../weird.js');

const theme = name => THEMES.find(t => t.name.includes(name));
/** The jokes for Black after some moves, as { move: fun }. */
function jokes(name, moves) {
  const game = createEngine(), played = moves.split(' ');
  for (const m of played) assert.ok(game.play(m), m);
  return Object.fromEntries(jokesFor(theme(name), game, played, () => 0).map(j => [j.move, j.fun]));
}

test('finds the moves that fit each theme', () => {
  assert.deepEqual(Object.keys(jokes('Copycat', 'e2e4')), ['e7e5']);
  assert.deepEqual(jokes('Copycat', 'e2e4 e7e5 g1f3'), { g8f6: 1 });
  assert.deepEqual(jokes('Wandering', 'e2e4 e7e5 g1f3'), { e8e7: 3 });
  assert.equal(jokes('Homesick', 'e2e4 g8f6 e4e5').f6g8, 3);
  assert.equal(jokes('Parade', 'e2e4').h7h5, 3); assert.equal(jokes('Parade', 'e2e4').a7a6, 1);
  const edge = jokes('Edge', 'e2e4 e7e5 g1f3 d7d5 e4d5');
  assert.equal(edge.g8h6, 2); assert.equal(edge.a7a5, 1); assert.equal(edge.b8c6, undefined);
  assert.ok(Object.keys(jokes('Lava', 'e2e4 e7e5 g1f3')).every(m => 'aceg'.includes(m[2]) === (m[3] % 2 === 1)));
  assert.ok(Object.keys(jokes('Parade', 'e2e4 e7e5 g1f3 d7d5 e4d5')).every(m => m[1] === '7' || m === 'e5e4'));
  assert.ok(!Object.keys(jokes('Baby', 'e2e4 f7f6 d2d4 a7a6 g1f3')).includes('b7b5'));
});

test('plays the theme you choose, or a surprise', () => {
  assert.equal(chooseTheme('The Wandering King', '').name, 'The Wandering King');
  assert.equal(chooseTheme('The Wandering King', 'The Wandering King').name, 'The Wandering King');  // twice in a row is fine
  const surprises = THEMES.map((_, i) => chooseTheme('', 'Copycat', () => i / THEMES.length).name);
  assert.ok(!surprises.includes('Copycat'));                                                         // but not as a surprise
  assert.equal(new Set(surprises).size, THEMES.length - 1);
});

test('follows the busiest piece, until it is captured', () => {
  assert.equal(star('e2e4 b8c6 d2d4 e7e5 d4e5 c6e5'.split(' ')), 'e5');
  assert.equal(star('e2e4 b8c6 d2d4 c6e5 d4e5'.split(' ')), undefined);
  assert.ok(Object.keys(jokes('Show', 'e2e4 b8c6 d2d4')).every(m => m.startsWith('c6')));
});

test('knows when not to joke', () => {
  assert.deepEqual(jokes('Edge', 'e2e4 f7f5 d1h5'), {});                                   // in check
  assert.deepEqual(jokes('Baby', 'e2e4 f7f5 d1h5'), { g7g6: 3 });                          // but this one is stubborn
  assert.equal(jokes('Edge', 'e2e4 e7e5 g1f3 b8a6 d2d4 a6b4 c2c3').b4a6, undefined);       // straight back
  assert.equal(jokes('Homesick', 'e2e4 g8f6 e4e5 f6g8 d2d4 g8f6 b1c3').f6g8, undefined);   // the same thing again
});

test('spends more at the start, but never more than is left', () => {
  const at = (name, fun, moves, spent) => allowanceFor(theme(name), [{ move: '', fun }], Array(moves).fill(''), 3, spent);
  assert.deepEqual([at('Edge', 3, 1, 0), at('Edge', 1, 5, 0), at('Lava', 1, 5, 0), at('Lava', 1, 21, 0)], [100, 40, 100, 40]);
  assert.equal(at('Edge', 1, 21, 440), 10);
  assert.equal(allowanceFor(theme('Edge'), [{ move: '', fun: 1 }], Array(21).fill(''), 3, 440, true), 80);  // bolder if you chose it
});

test('the engine plays a joke only if it is cheap enough', () => {
  const engine = createEngine();
  const after = (moves, move, allowance) => {
    engine.setFen(engine.START); engine.resetMemory();
    for (const m of moves.split(' ')) engine.play(m);
    return engine.thinkTricky({ timeMs: 800, allowance: 0, floor: -300, jokes: { moves: [{ move, fun: 1 }], allowance } });
  };
  const knight = after('e2e4', 'b8a6', 150);
  assert.equal(knight.move, 'b8a6');
  assert.ok(knight.joke.cost <= 150);
  // Giving the queen away is not funny enough.
  const queen = after('e2e4 e7e5 g1f3', 'd8g5', 150);
  assert.notEqual(queen.move, 'd8g5'); assert.equal(queen.joke, undefined);
});
