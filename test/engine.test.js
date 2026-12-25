// Run with: node --test
const test = require('node:test');
const assert = require('node:assert');
const engine = require('../engine.js')();

// Known-correct counts of every possible move sequence, from standard test positions.
const PERFT = [
  [engine.START, [20, 400, 8902, 197281, 4865609]],
  ['r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1', [48, 2039, 97862, 4085603]],
  ['8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1', [14, 191, 2812, 43238, 674624]],
  ['r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1', [6, 264, 9467, 422333]],
  ['rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8', [44, 1486, 62379, 2103487]],
  ['r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10', [46, 2079, 89890, 3894594]],
];
for (const [fen, counts] of PERFT)
  test(`legal moves: ${fen}`, () => {
    engine.setFen(fen);
    counts.forEach((n, i) => assert.equal(engine.perft(i + 1), n));
    assert.equal(engine.getFen().split(' ').slice(0, 3).join(' '), fen.split(' ').slice(0, 3).join(' '));
  });

test('the score is the same with the colors swapped', () => {
  const flip = fen => {
    const [b, s, c, , h, f] = fen.split(' ');
    const swap = t => [...t].map(x => x === x.toUpperCase() ? x.toLowerCase() : x.toUpperCase()).join('');
    return `${b.split('/').reverse().map(swap).join('/')} ${s === 'w' ? 'b' : 'w'} ${swap(c)} - ${h} ${f}`;
  };
  for (const [fen] of PERFT) {
    engine.setFen(fen); const a = engine.evaluate();
    engine.setFen(flip(fen)); assert.equal(engine.evaluate(), a, fen);
  }
});

test('trades are counted correctly', () => {
  const trade = (fen, move) => { engine.setFen(fen); return engine.tradeScore(engine.fromUci(move)); };
  assert.equal(trade('1k1r4/1pp4p/p7/4p3/8/P5P1/1PP4P/2K1R3 w - - 0 1', 'e1e5'), 100);
  assert.equal(trade('1k1r3q/1ppn3p/p4b2/4p3/8/P2N2P1/1PP1R1BP/2K1Q3 w - - 0 1', 'd3e5'), -220);
});

const MATES = [
  ['6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1', 1],
  ['r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4', 1],
  ['r2qkb1r/pp2nppp/3p4/2pNN1B1/2BnP3/3P4/PPP2PPP/R2bK2R w KQkq - 1 1', 2],
  ['3r2k1/5ppp/8/8/8/8/5PPP/6K1 b - - 0 1', -1],
];
for (const [fen, mate] of MATES)
  test(`finds checkmate in ${Math.abs(mate)}: ${fen}`, () => {
    engine.setFen(fen); engine.resetMemory();
    assert.equal(engine.think({ timeMs: 5000 }).mate, mate);
    assert.equal(engine.getFen(), fen);  // thinking must not disturb the board
  });

test('never grabs a protected pawn with the queen, even at depth 1', () => {
  engine.setFen('4k3/2p5/3p4/8/8/8/3Q4/4K3 w - - 0 1');
  assert.notEqual(engine.think({ maxDepth: 1 }).move, 'd2d6');
});

test('the network keeps up with the moves', () => {
  // Updating it move by move must give the same score as starting from the final position.
  let seed = 7;
  const random = n => (seed = seed * 48271 % 2147483647) % n;
  for (let game = 0; game < 40; game++) {
    engine.setFen(game % 2 ? engine.START : 'r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1');
    const moves = [], start = engine.getFen();
    for (let i = 0; i < 100 && engine.status() === 'playing'; i++) {
      const all = engine.legalMoves().map(engine.uci), m = all[random(all.length)];
      engine.play(m); moves.push(m);
      const score = engine.evaluate(), fen = engine.getFen();
      if (i % 10) continue;
      engine.setFen(fen);
      assert.equal(engine.evaluate(), score, fen);
      engine.setFen(start); moves.forEach(engine.play);
    }
  }
});

test('stops at the chosen depth', () => {
  engine.setFen(engine.START); engine.resetMemory();
  for (const d of [1, 2, 6]) assert.equal(engine.think({ timeMs: 60000, maxDepth: d }).depth, d);
});

test('game endings', () => {
  const end = (fen, moves = []) => { engine.setFen(fen); for (const m of moves) assert.ok(engine.play(m), m); return engine.status(); };
  assert.equal(end(engine.START, ['f2f3', 'e7e5', 'g2g4', 'd8h4']), 'checkmate');
  assert.equal(end('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1'), 'stalemate');
  assert.equal(end('7k/8/6K1/8/8/8/8/6N1 b - - 0 1'), 'insufficient');
  const dance = ['g1f3', 'g8f6', 'f3g1', 'f6g8'];
  assert.equal(end(engine.START, dance), 'playing');
  assert.equal(end(engine.START, [...dance, ...dance]), 'repetition');
  assert.equal(end('7k/8/6K1/8/8/8/8/R7 w - - 99 80', ['a1a2']), 'fifty');
});

test('going back to an earlier position is only a draw the third time', () => {
  // White is a rook down, and can go back to where the game started.
  const dance = ['g8f8', 'f1g1', 'f8g8', 'g1f1'];
  const score = moves => {
    engine.setFen('6k1/5ppp/8/8/8/8/r7/5K2 b - - 0 1'); engine.resetMemory();
    for (const m of moves) assert.ok(engine.play(m), m);
    return engine.think({ timeMs: 1e9, maxNodes: 20000 }).score;
  };
  assert.ok(score(dance.slice(0, 3)) < -500);
  assert.equal(Math.abs(score([...dance, ...dance.slice(0, 3)])), 0);
});

test('a winning move is not a blunder because the opponent can go back once', () => {
  // From a real game: the review used to call the last move, 50. Nb1, a blunder.
  const moves = `d2d4 g8f6 c2c4 e7e6 g1f3 d7d5 g2g3 f8e7 f1g2 e8g8 e1g1 c7c5 c4d5 e6d5 b1c3 b8c6 d4c5 e7c5 c3a4 c5d6 c1e3 f8e8 a4c3 d6c7 e3g5
    c7b6 g5f6 d8f6 d1d5 c8g4 a1d1 a8d8 d5c4 g4e6 c4a4 h7h6 e2e3 d8d1 f1d1 e8d8 a2a3 g7g6 a4c2 d8c8 f3d2 c6a5 h2h4 f6e5 d2f3 e5f5
    c2f5 e6f5 f3d4 b6d4 d1d4 f5e6 g2f3 g8g7 g1f1 b7b6 f3e2 a5c6 d4d2 c6e5 f2f4 e5c4 e2c4 c8c4 e3e4 h6h5 f1f2 c4c8 f2e3 e6h3 d2d5
    g7f8 d5d3 h3e6 c3b5 a7a5 d3c3 c8c3 b5c3 f8e7 c3a4 e7d6 a4b6 d6c5 b6d5 a5a4 e3d3 e6g4 d5c3 g4d7 c3b1 d7g4 b1d2 g4d1 d2b1`;
  engine.setFen(engine.START); engine.resetMemory();
  for (const m of moves.split(/\s+/)) assert.ok(engine.play(m), m);
  assert.ok(engine.think({ timeMs: 1e9, maxNodes: 200000 }).score > 100);
});

test('move names', () => {
  const name = (fen, move) => { engine.setFen(fen); return engine.san(engine.fromUci(move)); };
  assert.equal(name('4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1', 'e1c1'), 'O-O-O');
  assert.equal(name('4k3/8/8/8/8/4K3/8/R6R w - - 0 1', 'a1d1'), 'Rad1');
  assert.equal(name('8/P6k/8/8/8/8/8/K7 w - - 0 1', 'a7a8q'), 'a8=Q');
  assert.equal(name('k7/8/8/3pP3/8/8/8/K7 w - d6 0 1', 'e5d6'), 'exd6');
});

test('looking further ahead is stronger, even at low depths', () => {
  const engines = [engine, require('../engine.js')()];
  const openings = ['e2e4 e7e5', 'd2d4 d7d5', 'e2e4 c7c5', 'd2d4 g8f6', 'c2c4 e7e5', 'g1f3 d7d5', 'e2e4 e7e6', 'e2e4 c7c6', 'b1c3 d7d5', 'f2f4 d7d5'];
  let points = 0;
  for (const opening of openings)
    for (const deepSide of ['w', 'b']) {
      for (const e of engines) { e.resetMemory(); e.setFen(e.START); opening.split(' ').forEach(e.play); }
      for (let n = 0; engine.status() === 'playing' && n < 300; n++) {
        const deep = engine.turn() === deepSide;
        const { move } = engines[deep ? 0 : 1].think({ timeMs: 60000, maxDepth: deep ? 3 : 1 });
        engines.forEach(e => e.play(move));
      }
      points += engine.status() !== 'checkmate' ? 0.5 : engine.turn() === deepSide ? 0 : 1;
    }
  assert.ok(points >= 14, `depth 3 scored only ${points} out of 20 against depth 1`);
});

test('thinking in short slices gets just as good an answer', () => {
  engine.setFen('r2qkb1r/pp2nppp/3p4/2pNN1B1/2BnP3/3P4/PPP2PPP/R2bK2R w KQkq - 1 1');
  engine.resetMemory();
  let info = engine.think({ timeMs: 5 }), depth = info.depth;
  for (let i = 0; i < 200 && !info.mate; i++) {
    info = engine.think({ timeMs: 5, resume: true });
    assert.ok(info.depth >= depth); depth = info.depth;
  }
  assert.equal(info.mate, 2);
});

test('the trickster', () => {
  const tricky = (fen, options) => {
    engine.setFen(fen); engine.resetMemory();
    const r = engine.thinkTricky({ timeMs: 800, allowance: 250, floor: -300, ...options });
    assert.equal(engine.getFen(), fen);  // thinking must not disturb the board
    assert.ok(engine.fromUci(r.move));
    return r;
  };
  // Plays checkmate instead of playing games.
  assert.equal(tricky('6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1').mate, 1);
  // Nothing to offer: a normal move.
  assert.equal(tricky('4k3/4p3/8/8/8/8/4P3/4K3 w - - 0 1').trick, undefined);
  // Legal's mate: leaves the queen to be taken, because then it is checkmate in two.
  const legal = tricky('rn1qkbnr/ppp2p1p/3p2p1/4p3/2B1P1b1/2N2N2/PPPP1PPP/R1BQK2R w KQkq - 0 5', { timeMs: 3000 });
  assert.equal(legal.move, 'f3e5');
  assert.equal(legal.trick.offers, 'Q');
  assert.ok(legal.trick.cost <= 250 && legal.trick.looks >= 80);
  // With no sacrifice to be had, a move that only looks bad will do...
  const quiet = tricky('8/8/8/p2r2k1/P7/8/KP2Q3/3r4 w - - 27 88', { allowance: 100 });
  assert.equal(quiet.move, 'a2a3');
  assert.equal(quiet.trick.offers, '');
  assert.ok(quiet.trick.cost <= 34 && quiet.trick.looks >= 80);
  // ...but not when almost any move works, or when it is an ordinary capture.
  assert.equal(tricky('8/8/8/RKP5/4kb2/6p1/8/8 w - - 0 61').trick, undefined);
  const takes = tricky('r4rk1/1q1n1pp1/3b1n1p/1Np1p3/p1Pp3P/1N2B1P1/PP2PP2/R2Q1RK1 b - - 1 19');
  assert.ok(!takes.trick || takes.move !== 'a4b3');
  // Never spends more than it is allowed to.
  for (const fen of ['r1bqk2r/1ppn1ppp/4pn2/p7/1bQ4P/2NP2P1/PP2PPB1/R1B1K1NR b KQkq - 6 10', '3q1rk1/3p2p1/1p6/5n2/3P2R1/3Q1P2/2r3PP/5KNR b - - 1 20'])
    for (const allowance of [0, 60]) {
      const r = tricky(fen, { allowance });
      if (r.trick) assert.ok(r.trick.cost <= allowance, `${r.trick.cost} is more than ${allowance}`);
    }
});
