const test = require('node:test');
const assert = require('node:assert');
const engine = require('../engine.js')();
const { premovesFrom } = require('../premove.js');

const from = (fen, square) => { engine.setFen(fen); return premovesFrom(engine.pieceAt, square, engine.getFen().split(' ')[2]).map(m => m.slice(2)).sort(); };

test('pre-moves go wherever the piece could ever go', () => {
  assert.deepEqual(from(engine.START, 'g1'), ['e2', 'f3', 'h3']);      // e2 is taken by your own pawn, but you might take back there
  assert.deepEqual(from(engine.START, 'e2'), ['d3', 'e3', 'e4', 'f3']);
  assert.deepEqual(from(engine.START, 'e1'), ['c1', 'd1', 'd2', 'e2', 'f1', 'f2', 'g1']);
  assert.equal(from(engine.START, 'a1').length, 14);
  assert.equal(from(engine.START, 'c1').length, 7);
  assert.equal(from(engine.START, 'd1').length, 21);
  assert.deepEqual(from('4k3/7P/8/8/8/8/8/4K3 b - - 0 1', 'h7'), ['g8q', 'h8q']);
  assert.ok(!from('4k3/8/8/8/8/8/8/4K2R b - - 0 1', 'e1').includes('g1'));  // may no longer castle
});

test('only for your own pieces', () => {
  assert.deepEqual(from(engine.START, 'e7'), []);
  assert.deepEqual(from(engine.START, 'e4'), []);
});

test('every move that turns out to be legal could be chosen before', () => {
  let seed = 11;
  const random = n => (seed = seed * 48271 % 2147483647) % n;
  for (let game = 0; game < 30; game++) {
    engine.setFen(engine.START);
    for (let i = 0; i < 120 && engine.status() === 'playing'; i++) {
      const before = engine.turn() === 'b' ? 'abcdefgh'.split('').flatMap(f => [1, 2, 3, 4, 5, 6, 7, 8].flatMap(r => premovesFrom(engine.pieceAt, f + r, engine.getFen().split(' ')[2]))) : null;
      const all = engine.legalMoves().map(engine.uci);
      engine.play(all[random(all.length)]);
      if (before) for (const m of engine.legalMoves().map(engine.uci)) assert.ok(/[rbn]$/.test(m) || before.includes(m), `${m} in ${engine.getFen()}`);
    }
  }
});
