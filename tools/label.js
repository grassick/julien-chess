/*
 * Makes training data for train.py: Stockfish scores the positions from selfplay.js.
 *
 *   node tools/label.js <data file> <output file> <stockfish.js> [processes]
 *
 * <stockfish.js> comes from the "stockfish" package on npm, for example
 * node_modules/stockfish/bin/stockfish-19-lite-single.js. Every position is also
 * scored after one or two random moves, so that the network sees lopsided ones too.
 *
 * The output is 35 whole numbers (16 bits each) per position:
 *   32 pieces     color * 384 + type * 64 + square (or 768 if there are fewer pieces)
 *   whose turn    0 for White, 1 for Black
 *   score         in hundredths of a pawn, for White
 *   result        2 if White won, 1 for a draw, 0 if Black won, -1 if unknown
 */
'use strict';
const fs = require('fs');
const { spawn, fork } = require('child_process');
const NODES = 1000, NUMBERS = 35, CHUNK = 2000;  // neighboring positions come from the same game: keep them together

const [input, output, stockfish, processes = 8, part] = process.argv.slice(2);
if (!stockfish) { console.error('usage: node tools/label.js <data file> <output file> <stockfish.js> [processes]'); process.exit(1); }
if (part === undefined) start(); else label();

function start() {
  let running = +processes;
  for (let i = 0; i < +processes; i++)
    fork(__filename, [input, output, stockfish, processes, i]).on('exit', code => {
      if (code) process.exitCode = 1;
      if (--running || process.exitCode) return;
      const file = fs.openSync(output, 'w');
      let n = 0;
      for (let k = 0; k < +processes; k++) {
        const piece = fs.readFileSync(`${output}.${k}`);
        n += piece.length / 2 / NUMBERS;
        fs.writeSync(file, piece);
        fs.unlinkSync(`${output}.${k}`);
      }
      console.log(`${n} positions scored`);
    });
}

function label() {
  const engine = require('../engine.js')(), jobs = [], records = [];
  let s = part * 7919 + 1;
  const random = () => { s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 2 ** 32; };
  fs.readFileSync(input, 'utf8').trim().split('\n').forEach((line, i) => {
    if ((i / CHUNK | 0) % processes !== +part) return;
    const [fen, , result] = line.split(' | ');
    jobs.push([fen, result * 2]);
    engine.setFen(fen);
    for (let k = random() < 0.5 ? 1 : 2; k--;) {
      const all = engine.legalMoves();
      if (all.length) engine.play(engine.uci(all[random() * all.length | 0]));
    }
    if (engine.status() === 'playing' && !engine.inCheck()) jobs.push([engine.getFen(), -1]);
  });

  const child = spawn('node', [stockfish]);
  let done = 0, sent = 0, score = null, buffer = '';
  const send = () => { while (sent < jobs.length && sent < done + 20) child.stdin.write(`position fen ${jobs[sent++][0]}\ngo nodes ${NODES}\n`); };
  const finish = () => { fs.writeFileSync(`${output}.${part}`, Buffer.concat(records)); child.kill(); process.exit(); };
  child.stdout.on('data', data => {
    buffer += data;
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      if (line.startsWith('uciok')) { if (jobs.length) send(); else finish(); }
      const found = / score (cp|mate) (-?\d+)(?! \w*bound)/.exec(line);
      if (found) score = found[1] === 'mate' ? (+found[2] > 0 ? 3000 : -3000) : Math.max(-3000, Math.min(3000, +found[2]));
      if (!line.startsWith('bestmove')) continue;
      const [fen, result] = jobs[done++], move = line.split(' ')[1];
      engine.setFen(fen);
      // Only quiet positions: the network does not have to see captures coming, the search does that.
      if (score !== null && move.length === 4 && engine.pieceAt(move.slice(2, 4)) === '.') records.push(record(fen, score, result));
      score = null;
      if (done === jobs.length) finish();
      send();
    }
  });
  child.stdin.write('uci\n');
}

function record(fen, score, result) {
  const numbers = new Int16Array(NUMBERS).fill(768), [pieces, turn] = fen.split(' ');
  let n = 0, square = 56;
  for (const ch of pieces) {
    if (ch === '/') square -= 16;
    else if (ch <= '8') square += +ch;
    else numbers[n++] = (ch >= 'a' ? 384 : 0) + 'pnbrqk'.indexOf(ch.toLowerCase()) * 64 + square++;
  }
  numbers[32] = turn === 'w' ? 0 : 1;
  numbers[33] = turn === 'w' ? score : -score;
  numbers[34] = result;
  return Buffer.from(numbers.buffer);
}
