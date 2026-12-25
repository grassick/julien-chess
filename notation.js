/* Reading a pasted game: PGN files, plain move lists, or a position (FEN). And writing PGN. */
'use strict';

const FIGURINES = { '♔': 'K', '♕': 'Q', '♖': 'R', '♗': 'B', '♘': 'N', '♚': 'K', '♛': 'Q', '♜': 'R', '♝': 'B', '♞': 'N', '♙': '', '♟': '' };

/** Find the legal move that a piece of text such as "Nbd7", "exd5", "g8=R" or "e2e4" stands for. */
function findMove(engine, text) {
  const t = text.replace(/[+#!?]/g, '').replace(/0/g, 'O');
  const all = engine.legalMoves().map(m => ({ ...engine.describe(m), text: engine.uci(m), san: engine.san(m).replace(/[+#]/g, '') }));
  const exact = all.find(m => m.san === t || m.text === t.toLowerCase().replace(/[-x=]/g, ''));
  if (exact) return exact.text;
  const parts = /^([KQRBN]?)([a-h]?)([1-8]?)[x:-]?([a-h][1-8])=?([QRBN]?)$/i.exec(t);
  if (!parts) return '';
  const [, piece, file, rank, to, promotion] = parts;
  const fits = all.filter(m => m.to === to && engine.pieceAt(m.from).toUpperCase() === (piece || 'P') &&
    (!file || m.from[0] === file) && (!rank || m.from[1] === rank) && m.promotion === (promotion || (m.promotion && 'q')).toLowerCase());
  return fits.length === 1 ? fits[0].text : '';
}

const LOOKS_LIKE_A_MOVE = /^([KQRBN]?[a-h]?[1-8]?[x:-]?[a-h][1-8](=?[QRBN])?|[O0]-[O0](-[O0])?|[a-h][1-8][a-h][1-8][qrbn])[+#]*$/;

/**
 * Read pasted text. Returns { start, moves, white, black, problem }: `start` is
 * the first position and `problem` explains where reading had to stop, if it did.
 */
function readGame(text, engine) {
  const game = { start: engine.START, moves: [], white: '', black: '', problem: '' };
  text = text.replace(/[\u2654-\u265F]\uFE0E?/g, ch => FIGURINES[ch[0]]).trim();

  // Just a position?
  const fen = /^\s*((?:[1-8pnbrqk]+\/){7}[1-8pnbrqk]+)(?:\s+([wb])(?:\s+(-|[KQkq]+))?(?:\s+(-|[a-h][36]))?(?:\s+(\d+))?(?:\s+(\d+))?)?\s*$/i.exec(text);
  if (fen) {
    game.start = [fen[1], (fen[2] || 'w').toLowerCase(), fen[3] || '-', fen[4] || '-', fen[5] || 0, fen[6] || 1].join(' ');
    game.problem = engine.problemWith(game.start);
    return game;
  }

  // Header lines such as [White "Julien"].
  text = text.replace(/^\s*\[(\w+)\s+"(.*)"\]\s*$/gm, (_, name, value) => {
    if (name === 'White' && !/^\?*$/.test(value)) game.white = value;
    if (name === 'Black' && !/^\?*$/.test(value)) game.black = value;
    if (name === 'FEN') game.start = value;
    return '';
  });
  game.problem = engine.problemWith(game.start);
  if (game.problem) return game;

  // Leave out comments, then side lines in (brackets), which can contain more brackets.
  text = text.replace(/\{[^}]*\}/g, ' ').replace(/;.*$/gm, ' ');
  for (let before; before !== text;) { before = text; text = text.replace(/\([^()]*\)/g, ' '); }

  engine.setFen(game.start);
  for (let word of text.split(/\s+/)) {
    if (/^(1-0|0-1|1\/2-1\/2|½-½|\*)$/.test(word)) { if (game.moves.length) break; continue; }
    word = word.replace(/^\d+\.+/, '').replace(/[!?]+$/, '');
    if (!LOOKS_LIKE_A_MOVE.test(word)) continue;  // move numbers, clock times, other words
    const move = findMove(engine, word);
    if (!move) {
      const [, turn, , , , number] = engine.getFen().split(' ');
      game.problem = `Move ${number} for ${turn === 'w' ? 'White' : 'Black'}, “${word}”, is not possible in this position` + (game.moves.length ? ', so I stopped before it.' : '.');
      break;
    }
    engine.play(move);
    game.moves.push(move);
  }
  if (!game.moves.length && !game.problem) game.problem = 'I could not find any chess moves in that text.';
  return game;
}

/** How a game stands in PGN, with the engine at its last position: '1-0', '0-1', '1/2-1/2', or '*' if it is not over. */
function resultOf(engine) {
  const status = engine.status();
  return status === 'playing' ? '*' : status !== 'checkmate' ? '1/2-1/2' : engine.turn() === 'w' ? '0-1' : '1-0';
}

/** Write a game as PGN, which other chess programs and websites can read. `names` are its moves, such as "Nf3". */
function writeGame({ start, names, white, black, result, date = '????.??.??' }, standardStart) {
  const headers = { Event: 'Julien Chess', Site: '?', Date: date, Round: '-', White: white || '?', Black: black || '?', Result: result };
  if (start !== standardStart) Object.assign(headers, { SetUp: '1', FEN: start });
  const [, turn, , , , number] = start.split(' '), offset = turn === 'b' ? 1 : 0, lines = [''];
  const words = names.flatMap((name, i) => {
    const n = (+number || 1) + ((i + offset) >> 1);
    return (i + offset) % 2 === 0 ? [`${n}.`, name] : i === 0 ? [`${n}...`, name] : [name];
  });
  for (const word of [...words, result]) {
    const line = lines.at(-1);
    if (line.length + word.length >= 80) lines.push(word); else lines[lines.length - 1] = line ? `${line} ${word}` : word;
  }
  return Object.entries(headers).map(([k, v]) => `[${k} "${v.replace(/["\\]/g, "'")}"]\n`).join('') + `\n${lines.join('\n')}\n`;
}

if (typeof module !== 'undefined') module.exports = { readGame, findMove, writeGame, resultOf };
