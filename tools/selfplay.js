/*
 * Makes training data for label.js and tune.js: the engine plays itself, and we save quiet
 * positions along with the engine's score and who went on to win.
 *
 *   node tools/selfplay.js <output file> <minutes> [processes] [nodes per move]
 *
 * Each line is:  position (FEN) | score in centipawns for White | result for White (1, 0.5 or 0)
 */
'use strict';
const fs = require('fs');
const { fork } = require('child_process');
const createEngine = require('../engine.js');

const [out, minutes, processes = 8, nodes = 4000, seed] = process.argv.slice(2);
if (!out || !minutes) { console.error('usage: node tools/selfplay.js <output file> <minutes> [processes] [nodes per move]'); process.exit(1); }

if (seed === undefined) {
  const base = Date.now() % 1e6;
  for (let i = 0; i < +processes; i++) fork(__filename, [out, minutes, processes, nodes, base + i * 7919]);
} else run();

function run() {
  const engine = createEngine(), end = Date.now() + minutes * 60000;
  let s = +seed;
  const random = () => { s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 2 ** 32; };
  const think = maxNodes => engine.think({ timeMs: 1e9, maxNodes: +maxNodes });

  while (Date.now() < end) {
    // Start from a few random moves, so that every game is different.
    engine.setFen(engine.START);
    engine.resetMemory();
    const plies = 6 + (random() * 5 | 0);
    for (let i = 0; i < plies && engine.status() === 'playing'; i++) {
      const moves = engine.legalMoves();
      engine.play(engine.uci(moves[random() * moves.length | 0]));
    }
    if (engine.status() !== 'playing' || Math.abs(think(nodes).score) > 250) continue;

    const lines = [];
    let result = null, won = 0, drawn = 0;
    for (let ply = 0; result === null; ply++) {
      const status = engine.status();
      if (status === 'checkmate') { result = engine.turn() === 'w' ? 0 : 1; break; }
      if (status !== 'playing' || ply > 300) { result = 0.5; break; }
      const best = think(nodes);
      // Stop early once the outcome is clear.
      won = Math.abs(best.score) > 900 ? won + 1 : 0;
      drawn = ply > 80 && Math.abs(best.score) < 8 ? drawn + 1 : 0;
      if (won >= 6) { result = best.score > 0 ? 1 : 0; break; }
      if (drawn >= 12) { result = 0.5; break; }
      // Only positions with nothing to capture: the plain score should be right there.
      const move = engine.fromUci(best.move), info = engine.describe(move);
      if (!engine.inCheck() && !info.captured && !info.promotion && Math.abs(best.score) < 1500 && random() < 0.6)
        lines.push(`${engine.getFen()} | ${best.score}`);
      engine.play(best.move);
    }
    if (lines.length) fs.appendFileSync(out, lines.map(l => `${l} | ${result}\n`).join(''));
  }
}
