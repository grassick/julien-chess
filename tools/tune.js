/*
 * Learns better numbers for the engine's hand-made scoring, from games made by selfplay.js.
 * (The engine now only uses that against a lone king: see train.py for the neural network.)
 *
 *   node tools/tune.js <data file> [--write] [--passes 60] [--pull 0.3]
 *
 * A score of a position can be turned into a chance of winning. We nudge every
 * number, over and over, in the direction that makes those predictions closer
 * to what really happened ("Texel tuning", using gradient descent). Some of the
 * positions are kept aside to check that it learned something general.
 * With --write, the new numbers are saved into engine.js.
 */
'use strict';
const fs = require('fs'), os = require('os'), path = require('path');
const { Worker, isMainThread, workerData, parentPort } = require('worker_threads');
const createEngine = require('../engine.js');
const ENGINE = path.join(__dirname, '../engine.js');

const PIECE_SQUARES = 6 * 64;  // numbers 0-383 are piece * 64 + square, then come the bonuses
const TEMPO = 12;

// ----- Step 1: break positions down into "how many times is each number used" -----

function extract(lines) {
  const engine = createEngine(), { MG, EG, parts, VALUE_MG, VALUE_EG, SQUARES_MG, SQUARES_EG } = engine.tuning;
  const n = lines.length, starts = new Uint32Array(n + 1), index = [], amount = [];
  const base = new Float32Array(n * 2), phase = new Float32Array(n), scale = new Float32Array(n), tempo = new Float32Array(n);
  const result = new Float32Array(n), searched = new Float32Array(n);
  const add = (i, a) => { index.push(i); amount.push(a); };

  lines.forEach((line, k) => {
    const [fen, score, res] = line.split(' | ');
    engine.setFen(fen);
    const p = parts();
    let mg = p.mg, eg = p.eg;
    fen.split(' ')[0].split('/').forEach((row, r) => {
      let f = 0;
      for (const ch of row) {
        if (ch <= '8') { f += +ch; continue; }
        const type = ' PNBRQK'.indexOf(ch.toUpperCase()), white = ch !== ch.toLowerCase(), sign = white ? 1 : -1;
        const sq = (white ? r : 7 - r) * 8 + f++;
        add((type - 1) * 64 + sq, sign);
        mg -= sign * (VALUE_MG[type] + SQUARES_MG[type][sq]); eg -= sign * (VALUE_EG[type] + SQUARES_EG[type][sq]);
      }
    });
    // Raise one bonus at a time and see how much the score moves.
    for (let i = 0; i < MG.length; i++) {
      MG[i] += 1000;
      const a = Math.round((parts().mg - p.mg) / 1000);
      MG[i] -= 1000;
      if (a) { add(PIECE_SQUARES + i, a); mg -= a * MG[i]; eg -= a * EG[i]; }
    }
    base[k * 2] = mg; base[k * 2 + 1] = eg;
    phase[k] = p.phase / 24; scale[k] = p.scale; tempo[k] = fen.split(' ')[1] === 'w' ? TEMPO : -TEMPO;
    result[k] = +res; searched[k] = +score;
    starts[k + 1] = index.length;
  });
  return { n, starts, index: Uint16Array.from(index), amount: Float32Array.from(amount), base, phase, scale, tempo, result, searched };
}

if (!isMainThread) parentPort.postMessage(extract(workerData)); else main();

async function main() {
  const [file, ...flags] = process.argv.slice(2);
  const option = (name, fallback) => flags.includes(name) ? +flags[flags.indexOf(name) + 1] : fallback;
  if (!file) { console.error('usage: node tools/tune.js <data file> [--write] [--passes 60] [--pull 0.3]'); process.exit(1); }
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
  const threads = Math.max(1, Math.min(12, os.cpus().length - 4)), chunks = [];
  // Many small pieces of the file: every 15th is kept aside for checking.
  const size = Math.ceil(lines.length / (threads * Math.max(1, Math.round(60 / threads))));
  for (let i = 0; i < lines.length; i += size) chunks.push(lines.slice(i, i + size));
  const parts = new Array(chunks.length);
  let next = 0;
  await Promise.all(Array.from({ length: threads }, async () => {
    while (next < chunks.length) {
      const i = next++;
      parts[i] = await new Promise((ok, fail) => new Worker(__filename, { workerData: chunks[i] }).once('message', ok).once('error', fail));
    }
  }));
  const train = parts.filter((_, i) => i % 15 !== 7), check = parts.filter((_, i) => i % 15 === 7);
  const total = list => list.reduce((s, d) => s + d.n, 0);
  console.log(`${total(train)} positions to learn from, ${total(check)} kept aside`);

  // ----- Step 2: gradient descent -----
  const t = createEngine().tuning, count = PIECE_SQUARES + t.MG.length;
  const start = [new Float64Array(count), new Float64Array(count)];
  for (let type = 1; type <= 6; type++)
    for (let sq = 0; sq < 64; sq++) {
      start[0][(type - 1) * 64 + sq] = t.VALUE_MG[type] + t.SQUARES_MG[type][sq];
      start[1][(type - 1) * 64 + sq] = t.VALUE_EG[type] + t.SQUARES_EG[type][sq];
    }
  start[0].set(t.MG, PIECE_SQUARES); start[1].set(t.EG, PIECE_SQUARES);
  const w = start.map(a => a.slice());

  const chance = (score, k) => 1 / (1 + Math.exp(-score / k));
  const scoreOf = (d, i, mg, eg) => {
    let m = d.base[i * 2], e = d.base[i * 2 + 1];
    for (let j = d.starts[i]; j < d.starts[i + 1]; j++) { m += d.amount[j] * mg[d.index[j]]; e += d.amount[j] * eg[d.index[j]]; }
    return m * d.phase[i] + e * d.scale[i] * (1 - d.phase[i]) + d.tempo[i];
  };
  // First find how a score translates to winning chances, with the search scores.
  let K = 200, best = Infinity;
  for (let k = 80; k <= 500; k += 5) {
    let sum = 0;
    for (const d of train) for (let i = 0; i < d.n; i += 7) sum += (chance(d.searched[i], k) - d.result[i]) ** 2;
    if (sum < best) { best = sum; K = k; }
  }
  const target = (d, i) => 0.5 * d.result[i] + 0.5 * chance(d.searched[i], K);
  const error = (list, mg, eg) => {
    let sum = 0;
    for (const d of list) for (let i = 0; i < d.n; i++) sum += (chance(scoreOf(d, i, mg, eg), K) - target(d, i)) ** 2;
    return sum / total(list);
  };
  const before = error(check, ...start);
  console.log(`score scale ${K}; error at the start: ${before.toFixed(6)}`);

  const passes = option('--passes', 60), pull = option('--pull', 0.3);
  const m1 = w.map(() => new Float64Array(count)), m2 = w.map(() => new Float64Array(count));
  let step = 0, champion = { error: before, w: start };
  for (let pass = 1; pass <= passes; pass++) {
    const rate = option('--rate', 0.6) * (1 - (pass - 1) / passes) + 0.02;
    for (const d of train) {
      const g = [new Float64Array(count), new Float64Array(count)];
      for (let i = 0; i < d.n; i++) {
        const p = chance(scoreOf(d, i, w[0], w[1]), K), slope = (p - target(d, i)) * p * (1 - p);
        const gm = slope * d.phase[i], ge = slope * d.scale[i] * (1 - d.phase[i]);
        for (let j = d.starts[i]; j < d.starts[i + 1]; j++) { g[0][d.index[j]] += gm * d.amount[j]; g[1][d.index[j]] += ge * d.amount[j]; }
      }
      step++;
      for (let s = 0; s < 2; s++)
        for (let i = 0; i < count; i++) {
          // Rarely used numbers are pulled back to where they started, so they don't chase noise.
          const grad = g[s][i] / d.n + pull * 1e-6 * (w[s][i] - start[s][i]);
          m1[s][i] = 0.9 * m1[s][i] + 0.1 * grad; m2[s][i] = 0.999 * m2[s][i] + 0.001 * grad * grad;
          w[s][i] -= rate * (m1[s][i] / (1 - 0.9 ** step)) / (Math.sqrt(m2[s][i] / (1 - 0.999 ** step)) + 1e-7);
        }
    }
    if (pass % 5 === 0 || pass === passes) {
      const e = error(check, w[0], w[1]);
      if (e < champion.error) champion = { error: e, w: w.map(a => a.slice()) };
      console.log(`pass ${pass}: learned ${error(train, w[0], w[1]).toFixed(6)}, kept aside ${e.toFixed(6)}`);
    }
  }
  console.log(`error on positions it never saw: ${before.toFixed(6)} -> ${champion.error.toFixed(6)}`);
  const text = format(champion.w, t);
  if (flags.includes('--write')) {
    const source = fs.readFileSync(ENGINE, 'utf8');
    fs.writeFileSync(ENGINE, source.replace(/  \/\/ <weights>\n[\s\S]*?  \/\/ <\/weights>\n/, () => text));
    console.log('engine.js updated');
  } else console.log(text);
}

// ----- Step 3: write the numbers out as JavaScript -----

function format(w, t) {
  const old = fs.readFileSync(ENGINE, 'utf8').match(/  \/\/ <weights>\n[\s\S]*?  \/\/ <\/weights>\n/)[0];
  const values = [[0], [0]], tables = [[], []], pad = (x, n) => String(x).padStart(n);
  for (let s = 0; s < 2; s++)
    for (let type = 0; type < 6; type++) {
      const all = Array.from(w[s].subarray(type * 64, type * 64 + 64));
      // A piece's value is its average over the squares it can stand on.
      const used = type === 0 ? all.slice(8, 56) : all;
      const value = type === 5 ? 0 : Math.round(used.reduce((a, b) => a + b) / used.length);
      values[s].push(value);
      const rows = [];
      for (let r = 0; r < 8; r++)
        rows.push('    ' + all.slice(r * 8, r * 8 + 8).map(x => pad(type === 0 && (r === 0 || r === 7) ? 0 : Math.round(x - value), 4)).join(','));
      tables[s].push(rows.join(',\n'));
    }
  let out = old;
  ['MG', 'EG'].forEach((name, s) => {
    out = out.replace(new RegExp(`const VALUE_${name} = \\[.*\\];`), () => `const VALUE_${name} = [0, ${values[s].slice(1).map(v => pad(v, 4)).join(', ')}];`);
    out = out.replace(new RegExp(`const SQUARES_${name} = \\[null, \\[[\\s\\S]*?\\]\\];`), () => `const SQUARES_${name} = [null, [\n${tables[s].join('], [\n')}]];`);
  });
  let at = PIECE_SQUARES;
  for (const [name, [first]] of Object.entries(t.BONUSES)) {
    const n = [first].flat().length;
    const text = [0, 1].map(s => {
      const list = Array.from(w[s].subarray(at, at + n), x => Math.round(x) || 0);
      return Array.isArray(first) ? `[${list.join(', ')}]` : list[0];
    });
    out = out.replace(new RegExp(`( {4}${name}: )\\[.*\\], *//`), (_, a) => `${`${a}[${text.join(', ')}],`.padEnd(34)} //`);
    at += n;
  }
  return out;
}
