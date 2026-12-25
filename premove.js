/* Pre-moves: choosing your next move while the engine is still thinking. */
'use strict';

/**
 * Where White's piece on `square` could go if everything else stood just right, as
 * moves such as "e2e4". Nobody knows yet what the engine will do, so this ignores the
 * other pieces: a square of your own can be a good choice, to take back there.
 * Whether the move is really possible is checked when it is your turn.
 *   pieceAt   gives the piece on a square, such as 'N' or '.'
 *   castling  how you may still castle, such as "KQkq"
 */
function premovesFrom(pieceAt, square, castling = '') {
  const piece = pieceAt(square), x = square.charCodeAt(0) - 97, y = +square[1], moves = [];
  const add = (dx, dy) => {
    if (x + dx < 0 || x + dx > 7 || y + dy < 1 || y + dy > 8) return;
    const queens = piece === 'P' && y + dy === 8 ? 'q' : '';   // no time to ask which piece you want
    moves.push(square + 'abcdefgh'[x + dx] + (y + dy) + queens);
  };
  if (piece === 'P') {
    for (const dx of [0, -1, 1]) add(dx, 1);
    if (y === 2) add(0, 2);
  } else if ('NBRQK'.includes(piece)) {
    for (let dx = -7; dx <= 7; dx++) for (let dy = -7; dy <= 7; dy++) {
      const a = Math.abs(dx), b = Math.abs(dy);
      if (!a && !b) continue;
      const straight = !a || !b, diagonal = a === b;
      if (piece === 'N' ? a * b === 2 : piece === 'K' ? a < 2 && b < 2 : (straight && piece !== 'B') || (diagonal && piece !== 'R')) add(dx, dy);
    }
    if (piece === 'K' && square === 'e1') {
      if (castling.includes('K')) add(2, 0);
      if (castling.includes('Q')) add(-2, 0);
    }
  }
  return moves;
}

if (typeof module !== 'undefined') module.exports = { premovesFrom };
