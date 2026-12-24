/*
 * Is a new version of the engine better? Play it against the old one.
 *
 *   node tools/match.js <old engine.js> [new engine.js] [--ms 50] [--seconds 60] [--processes 10] [--seed 1]
 *
 * Every random opening is played twice, once with each color, so neither side
 * gets an unfair start.
 */
'use strict';
const path = require('path');
const { fork } = require('child_process');

const args = process.argv.slice(2), files = [];
const options = { ms: 50, seconds: 60, processes: 10, seed: 1 };
for (let i = 0; i < args.length; i++) args[i].startsWith('--') ? options[args[i].slice(2)] = +args[++i] : files.push(args[i]);

if (process.send) player(); else referee();

function referee() {
  if (!files[0]) { console.error('usage: node tools/match.js <old engine.js> [new engine.js] [--ms 50] [--seconds 60]'); process.exit(1); }
  const both = [path.resolve(files[0]), path.resolve(files[1] || path.join(__dirname, '../engine.js'))];
  const pairs = [0, 0, 0, 0, 0];  // how many pairs of games gave the new engine 0, 0.5, 1, 1.5 or 2 points
  let won = 0, drawn = 0, lost = 0, running = options.processes;
  for (let i = 0; i < options.processes; i++) {
    const child = fork(__filename, [...both, '--ms', options.ms, '--seconds', options.seconds, '--seed', options.seed * 1000 + i]);
    child.on('message', results => {
      pairs[(results[0] + results[1]) * 2]++;
      for (const r of results) r === 1 ? won++ : r === 0 ? lost++ : drawn++;
    });
    child.on('exit', code => {
      if (code) process.exitCode = 1;
      if (--running) return;
      const n = pairs.reduce((a, b) => a + b, 0), points = pairs.map((_, k) => k / 4);
      const mean = pairs.reduce((s, c, k) => s + c * points[k], 0) / n;
      const error = 1.96 * Math.sqrt(pairs.reduce((s, c, k) => s + c * (points[k] - mean) ** 2, 0) / n / n);
      const elo = p => Math.round(-400 * Math.log10(1 / Math.min(0.999, Math.max(0.001, p)) - 1));
      console.log(`new engine: ${won} won, ${drawn} drawn, ${lost} lost = ${(100 * mean).toFixed(1)}%, rating ${elo(mean)} points (95% sure: ${elo(mean - error)} to ${elo(mean + error)})`);
    });
  }
}

function player() {
  const [old, fresh] = files.map(f => require(f)());
  // The old engine also picks the openings. (A third engine made from the same file
  // would slow the old one down by a quarter: JavaScript runs code used once faster.)
  const judge = old;
  const end = Date.now() + options.seconds * 1000;
  let s = options.seed * 7919;
  const random = () => { s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 2 ** 32; };

  while (Date.now() < end) {
    judge.setFen(judge.START);
    const opening = [];
    for (let i = 0; i < 8 && judge.status() === 'playing'; i++) {
      const all = judge.legalMoves(), m = judge.uci(all[random() * all.length | 0]);
      opening.push(m); judge.play(m);
    }
    if (judge.status() !== 'playing' || Math.abs(judge.think({ timeMs: 100 }).score) > 80) continue;
    const results = ['w', 'b'].map(freshColor => {
      for (const e of [old, fresh]) { e.resetMemory(); e.setFen(e.START); opening.forEach(e.play); }
      for (let n = 0; old.status() === 'playing' && n < 300; n++) {
        const { move } = (old.turn() === freshColor ? fresh : old).think({ timeMs: options.ms });
        old.play(move); fresh.play(move);
      }
      return old.status() !== 'checkmate' ? 0.5 : old.turn() === freshColor ? 0 : 1;
    });
    process.send(results);
  }
}
