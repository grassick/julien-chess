/*
 * The chess engine: the rules of chess, plus the "brain" that picks a move.
 *
 *   1. RULES       the board, making moves and taking them back, legal moves
 *   2. EVALUATION  gives a position a score, using points for the pieces
 *   3. SEARCH      explores the tree of possible moves to find the best one
 *
 * Everything sits inside one function so the web page can run a copy of it in
 * a background worker, which keeps the board responsive while it thinks.
 */
function createEngine() {
  'use strict';

  // ======================================================================
  // 1. RULES
  // ======================================================================

  // A piece is a type (1-6) plus a color bit: white is 0, black is 8.
  const PAWN = 1, KNIGHT = 2, BISHOP = 3, ROOK = 4, QUEEN = 5, KING = 6;
  const WHITE = 0, BLACK = 1;
  const LETTERS = '.PNBRQK..pnbrqk';

  // "0x88" board: 16 columns by 8 rows, where only the left 8 columns are real.
  // A square is rank * 16 + file, and (square & 0x88) != 0 means "off the board".
  const board = new Uint8Array(128);
  const N = 16, S = -16, E = 1, W = -1;
  const KNIGHT_STEPS = [33, 31, 18, 14, -33, -31, -18, -14];
  const KING_STEPS = [N, S, E, W, N + E, N + W, S + E, S + W];
  const STRAIGHT = [N, S, E, W], DIAGONAL = [N + E, N + W, S + E, S + W];
  const STEPS = [null, null, KNIGHT_STEPS, DIAGONAL, STRAIGHT, KING_STEPS, KING_STEPS];

  // Lists of where each side's pieces are, so we never scan the empty squares.
  const list = new Uint8Array(32);       // list[color * 16 + i] = square
  const count = new Int32Array(2);
  const slot = new Uint8Array(128);      // where a square's piece is in `list`
  const kingSq = new Int32Array(2);
  const nonPawns = new Int32Array(2);    // pieces other than pawns and the king

  let side = WHITE;                      // whose turn it is
  let castling = 0;                      // bits: 1 = K, 2 = Q, 4 = k, 8 = q
  let epSq = -1;                         // en passant target square
  let halfmoves = 0, fullmoves = 1;      // halfmoves is for the 50-move rule
  let mg = 0, eg = 0, phase = 0;         // running piece scores (see EVALUATION)
  let keyLo = 0, keyHi = 0;              // 64-bit fingerprint of the position

  // A move packed in one number:
  //   from (7 bits) | to (7) | captured piece (4) | promotion type (3) | flag (3)
  const EP = 1, CASTLE = 2, DOUBLE = 4;
  const moveOf = (from, to, cap, promo, flag) => from | to << 7 | cap << 14 | promo << 18 | flag << 21;
  const fromOf = m => m & 127, toOf = m => m >> 7 & 127;
  const capOf = m => m >> 14 & 15, promoOf = m => m >> 18 & 7, flagOf = m => m >> 21;

  // Random numbers that are mixed together to fingerprint a position.
  let seed = 20240607;
  const rand32 = () => {
    seed = seed + 0x6D2B79F5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return (t ^ t >>> 14) | 0;
  };
  const randoms = n => Int32Array.from({ length: n }, rand32);
  const zPieceLo = randoms(16 * 128), zPieceHi = randoms(16 * 128);
  const zCastleLo = randoms(16), zCastleHi = randoms(16);
  const zEpLo = randoms(128), zEpHi = randoms(128);
  const zSideLo = rand32(), zSideHi = rand32();

  // History, for taking moves back and for spotting repeated positions.
  const MAX_HISTORY = 4096;
  let histLen = 0;
  const hMove = new Int32Array(MAX_HISTORY), hCastling = new Uint8Array(MAX_HISTORY);
  const hEp = new Int16Array(MAX_HISTORY), hHalf = new Int32Array(MAX_HISTORY);
  const hKeyLo = new Int32Array(MAX_HISTORY), hKeyHi = new Int32Array(MAX_HISTORY);

  // Which castling rights survive when a piece moves from or to a square.
  const castleMask = new Uint8Array(128).fill(15);
  castleMask[0x04] = 12; castleMask[0x07] = 14; castleMask[0x00] = 13;
  castleMask[0x74] = 3; castleMask[0x77] = 11; castleMask[0x70] = 7;

  function put(piece, sq) {
    const c = piece >> 3, t = piece & 7, i = piece << 7 | sq;
    board[sq] = piece;
    slot[sq] = count[c];
    list[c * 16 + count[c]++] = sq;
    if (t === KING) kingSq[c] = sq; else if (t !== PAWN) nonPawns[c]++;
    keyLo ^= zPieceLo[i]; keyHi ^= zPieceHi[i];
    mg += PST_MG[i]; eg += PST_EG[i]; phase += PHASE[t];
  }

  function remove(sq) {
    const piece = board[sq], c = piece >> 3, t = piece & 7, i = piece << 7 | sq;
    board[sq] = 0;
    const last = list[c * 16 + --count[c]];
    list[c * 16 + slot[sq]] = last;
    slot[last] = slot[sq];
    if (t !== KING && t !== PAWN) nonPawns[c]--;
    keyLo ^= zPieceLo[i]; keyHi ^= zPieceHi[i];
    mg -= PST_MG[i]; eg -= PST_EG[i]; phase -= PHASE[t];
  }

  function slide(from, to) {
    const piece = board[from], a = piece << 7 | from, b = piece << 7 | to;
    board[from] = 0;
    board[to] = piece;
    slot[to] = slot[from];
    list[(piece >> 3) * 16 + slot[to]] = to;
    if ((piece & 7) === KING) kingSq[piece >> 3] = to;
    keyLo ^= zPieceLo[a] ^ zPieceLo[b]; keyHi ^= zPieceHi[a] ^ zPieceHi[b];
    mg += PST_MG[b] - PST_MG[a]; eg += PST_EG[b] - PST_EG[a];
  }

  /** Is `sq` attacked by any piece of color `by`? */
  function attacked(sq, by) {
    const c = by << 3, back = by === WHITE ? S : N;
    let s = sq + back + E;
    if (!(s & 0x88) && board[s] === (c | PAWN)) return true;
    s = sq + back + W;
    if (!(s & 0x88) && board[s] === (c | PAWN)) return true;
    for (let i = 0; i < 8; i++) {
      s = sq + KNIGHT_STEPS[i];
      if (!(s & 0x88) && board[s] === (c | KNIGHT)) return true;
    }
    for (let i = 0; i < 8; i++) {
      const step = KING_STEPS[i], slider = c | (i < 4 ? ROOK : BISHOP);
      s = sq + step;
      if (s & 0x88) continue;
      if (board[s] === (c | KING)) return true;
      while (!(s & 0x88)) {
        const p = board[s];
        if (p) {
          if (p === slider || p === (c | QUEEN)) return true;
          break;
        }
        s += step;
      }
    }
    return false;
  }

  const inCheck = () => attacked(kingSq[side], side ^ 1);

  function saveHistory(m) {
    hMove[histLen] = m; hCastling[histLen] = castling; hEp[histLen] = epSq;
    hHalf[histLen] = halfmoves; hKeyLo[histLen] = keyLo; hKeyHi[histLen] = keyHi;
    histLen++;
  }

  /** Play a move. Returns false (and undoes it) if it leaves the king in check. */
  function make(m) {
    const from = fromOf(m), to = toOf(m), cap = capOf(m), promo = promoOf(m), flag = flagOf(m);
    const us = side, up = us === WHITE ? N : S, isPawn = (board[from] & 7) === PAWN;
    saveHistory(m);
    if (epSq >= 0) { keyLo ^= zEpLo[epSq]; keyHi ^= zEpHi[epSq]; epSq = -1; }
    if (cap) remove(flag === EP ? to - up : to);
    slide(from, to);
    if (promo) { remove(to); put(us << 3 | promo, to); }
    else if (flag === CASTLE) { if (to > from) slide(from + 3, from + 1); else slide(from - 4, from - 1); }
    else if (flag === DOUBLE) {
      // Only remember en passant if an enemy pawn is actually there to use it.
      const enemyPawn = (us ^ 1) << 3 | PAWN;
      if ((!(to + E & 0x88) && board[to + E] === enemyPawn) || (!(to + W & 0x88) && board[to + W] === enemyPawn)) {
        epSq = from + up;
        keyLo ^= zEpLo[epSq]; keyHi ^= zEpHi[epSq];
      }
    }
    const rights = castling & castleMask[from] & castleMask[to];
    if (rights !== castling) {
      keyLo ^= zCastleLo[castling] ^ zCastleLo[rights]; keyHi ^= zCastleHi[castling] ^ zCastleHi[rights];
      castling = rights;
    }
    halfmoves = isPawn || cap ? 0 : halfmoves + 1;
    fullmoves += us;
    side ^= 1;
    keyLo ^= zSideLo; keyHi ^= zSideHi;
    if (attacked(kingSq[us], side)) { unmake(); return false; }
    return true;
  }

  function unmake() {
    histLen--;
    const m = hMove[histLen], from = fromOf(m), to = toOf(m), cap = capOf(m), flag = flagOf(m);
    side ^= 1;
    fullmoves -= side;
    if (promoOf(m)) { remove(to); put(side << 3 | PAWN, to); }
    else if (flag === CASTLE) { if (to > from) slide(from + 1, from + 3); else slide(from - 1, from - 4); }
    slide(to, from);
    if (cap) put(cap, flag === EP ? to - (side === WHITE ? N : S) : to);
    castling = hCastling[histLen]; epSq = hEp[histLen]; halfmoves = hHalf[histLen];
    keyLo = hKeyLo[histLen]; keyHi = hKeyHi[histLen];
  }

  /** Pass the turn (only used as a trick inside the search). */
  function makeNull() {
    saveHistory(0);
    if (epSq >= 0) { keyLo ^= zEpLo[epSq]; keyHi ^= zEpHi[epSq]; epSq = -1; }
    halfmoves = 0;
    side ^= 1;
    keyLo ^= zSideLo; keyHi ^= zSideHi;
  }
  function unmakeNull() {
    histLen--;
    side ^= 1;
    epSq = hEp[histLen]; halfmoves = hHalf[histLen]; keyLo = hKeyLo[histLen]; keyHi = hKeyHi[histLen];
  }

  // Generated moves live in one big array; each search level uses its own part.
  const MAX_PLY = 100, PER_PLY = 256;
  const moves = new Int32Array((MAX_PLY + 4) * PER_PLY);
  const scores = new Int32Array((MAX_PLY + 4) * PER_PLY);

  /**
   * Write every move into `moves` starting at `n`; returns the end index.
   * Some may leave the king in check: `make` rejects those.
   */
  function generate(n, capturesOnly) {
    const us = side, them = us ^ 1, up = us === WHITE ? N : S;
    const startRank = us === WHITE ? 1 : 6, lastRank = us === WHITE ? 7 : 0;
    for (let i = us * 16, end = i + count[us]; i < end; i++) {
      const from = list[i], type = board[from] & 7;
      if (type === PAWN) {
        let to = from + up;
        const promotes = to >> 4 === lastRank;
        if (!board[to]) {
          if (promotes) for (let p = QUEEN; p >= KNIGHT; p--) moves[n++] = moveOf(from, to, 0, p, 0);
          else if (!capturesOnly) {
            moves[n++] = moveOf(from, to, 0, 0, 0);
            if (from >> 4 === startRank && !board[to + up]) moves[n++] = moveOf(from, to + up, 0, 0, DOUBLE);
          }
        }
        for (let d = W; d <= E; d += 2) {
          to = from + up + d;
          if (to & 0x88) continue;
          const cap = board[to];
          if (cap && cap >> 3 === them) {
            if (promotes) for (let p = QUEEN; p >= KNIGHT; p--) moves[n++] = moveOf(from, to, cap, p, 0);
            else moves[n++] = moveOf(from, to, cap, 0, 0);
          } else if (to === epSq) moves[n++] = moveOf(from, to, them << 3 | PAWN, 0, EP);
        }
        continue;
      }
      const steps = STEPS[type], slides = type >= BISHOP && type <= QUEEN;
      for (let j = 0; j < steps.length; j++) {
        const step = steps[j];
        let to = from + step;
        while (!(to & 0x88)) {
          const cap = board[to];
          if (cap) {
            if (cap >> 3 === them) moves[n++] = moveOf(from, to, cap, 0, 0);
            break;
          }
          if (!capturesOnly) moves[n++] = moveOf(from, to, 0, 0, 0);
          if (!slides) break;
          to += step;
        }
      }
    }
    const rights = castling >> us * 2 & 3;
    if (!capturesOnly && rights) {
      const k = kingSq[us];
      if (!attacked(k, them)) {
        if (rights & 1 && !board[k + 1] && !board[k + 2] && !attacked(k + 1, them) && !attacked(k + 2, them))
          moves[n++] = moveOf(k, k + 2, 0, 0, CASTLE);
        if (rights & 2 && !board[k - 1] && !board[k - 2] && !board[k - 3] && !attacked(k - 1, them) && !attacked(k - 2, them))
          moves[n++] = moveOf(k, k - 2, 0, 0, CASTLE);
      }
    }
    return n;
  }

  function legalMoves() {
    const base = (MAX_PLY + 2) * PER_PLY, end = generate(base, false), result = [];
    for (let i = base; i < end; i++) {
      const m = moves[i];
      if (make(m)) { unmake(); result.push(m); }
    }
    return result;
  }

  /** Count all move sequences of a given length: compared with known totals in the tests. */
  function perft(depth, ply = 0) {
    const base = ply * PER_PLY, end = generate(base, false);
    let n = 0;
    for (let i = base; i < end; i++) {
      if (!make(moves[i])) continue;
      n += depth > 1 ? perft(depth - 1, ply + 1) : 1;
      unmake();
    }
    return n;
  }

  /** How many times has this position already happened? */
  function repetitions() {
    let n = 0;
    for (let i = histLen - 4, stop = Math.max(0, histLen - halfmoves); i >= stop; i -= 2)
      if (hKeyLo[i] === keyLo && hKeyHi[i] === keyHi) n++;
    return n;
  }

  /** Neither side can ever give checkmate (king against king and at most one minor piece). */
  function insufficientMaterial() {
    if (count[0] + count[1] > 3) return false;
    for (let c = 0; c < 2; c++)
      for (let i = 0; i < count[c]; i++) {
        const t = board[list[c * 16 + i]] & 7;
        if (t === PAWN || t === ROOK || t === QUEEN) return false;
      }
    return true;
  }

  const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

  function setFen(fen) {
    board.fill(0); count.fill(0); nonPawns.fill(0);
    mg = eg = phase = keyLo = keyHi = histLen = 0;
    const [placement, turn, rights = '-', ep = '-', half = '0', full = '1'] = fen.trim().split(/\s+/);
    placement.split('/').forEach((row, r) => {
      let file = 0;
      for (const ch of row) {
        if (ch >= '1' && ch <= '8') file += +ch;
        else put(LETTERS.indexOf(ch), (7 - r) * 16 + file++);
      }
    });
    side = turn === 'b' ? BLACK : WHITE;
    castling = 0;
    for (const ch of rights) castling |= { K: 1, Q: 2, k: 4, q: 8 }[ch] || 0;
    epSq = -1;
    if (ep !== '-') {
      const sq = squareFrom(ep), back = side === WHITE ? S : N;
      for (const d of [E, W]) if (!(sq + back + d & 0x88) && board[sq + back + d] === (side << 3 | PAWN)) epSq = sq;
    }
    halfmoves = +half; fullmoves = +full;
    keyLo ^= zCastleLo[castling]; keyHi ^= zCastleHi[castling];
    if (epSq >= 0) { keyLo ^= zEpLo[epSq]; keyHi ^= zEpHi[epSq]; }
    if (side) { keyLo ^= zSideLo; keyHi ^= zSideHi; }
  }

  function getFen() {
    const rows = [];
    for (let r = 7; r >= 0; r--) {
      let row = '', gap = 0;
      for (let f = 0; f < 8; f++) {
        const p = board[r * 16 + f];
        if (!p) { gap++; continue; }
        if (gap) row += gap;
        gap = 0;
        row += LETTERS[p];
      }
      rows.push(row + (gap || ''));
    }
    const rights = [...'KQkq'].filter((_, i) => castling >> i & 1).join('') || '-';
    return `${rows.join('/')} ${side ? 'b' : 'w'} ${rights} ${epSq < 0 ? '-' : squareName(epSq)} ${halfmoves} ${fullmoves}`;
  }

  // ----- Names for squares and moves -----
  const squareName = sq => 'abcdefgh'[sq & 7] + ((sq >> 4) + 1);
  const squareFrom = s => (s.charCodeAt(1) - 49) * 16 + s.charCodeAt(0) - 97;
  const uci = m => squareName(fromOf(m)) + squareName(toOf(m)) + (promoOf(m) ? '..nbrq'[promoOf(m)] : '');
  const fromUci = s => legalMoves().find(m => uci(m) === s) || 0;

  /** Normal chess notation, such as Nf3, exd5, O-O or Qxf7#. */
  function san(m) {
    const from = fromOf(m), to = toOf(m), type = board[from] & 7, all = legalMoves();
    let s;
    if (flagOf(m) === CASTLE) s = to > from ? 'O-O' : 'O-O-O';
    else if (type === PAWN) {
      s = (capOf(m) ? 'abcdefgh'[from & 7] + 'x' : '') + squareName(to);
      if (promoOf(m)) s += '=' + LETTERS[promoOf(m)];
    } else {
      s = LETTERS[type];
      const twins = all.filter(o => toOf(o) === to && fromOf(o) !== from && (board[fromOf(o)] & 7) === type);
      if (twins.length) {
        if (!twins.some(o => (fromOf(o) & 7) === (from & 7))) s += 'abcdefgh'[from & 7];
        else if (!twins.some(o => fromOf(o) >> 4 === from >> 4)) s += (from >> 4) + 1;
        else s += squareName(from);
      }
      s += (capOf(m) ? 'x' : '') + squareName(to);
    }
    make(m);
    if (inCheck()) s += legalMoves().length ? '+' : '#';
    unmake();
    return s;
  }

  /** 'playing', or how the game ended. */
  function status() {
    if (!legalMoves().length) return inCheck() ? 'checkmate' : 'stalemate';
    if (insufficientMaterial()) return 'insufficient';
    if (repetitions() >= 2) return 'repetition';
    if (halfmoves >= 100) return 'fifty';
    return 'playing';
  }

  // ======================================================================
  // 2. EVALUATION
  //
  // Scores are in hundredths of a pawn. Pieces are worth different amounts in
  // the opening/middlegame (MG) and in the endgame (EG): we compute both and
  // blend them by how many pieces are left.
  // ======================================================================

  //                  -   pawn knight bishop rook queen king
  const VALUE_MG = [0,   82,  337,  365,  477, 1025,   0];
  const VALUE_EG = [0,   94,  281,  297,  512,  936,   0];
  const PHASE    = [0,    0,    1,    1,    2,    4,   0];
  // Rounder values, for judging trades.
  const TRADE    = [0,  100,  320,  330,  500,  950, 20000];

  // Bonus for each piece on each square, seen from White's side of the board
  // (first row = 8th rank). These are the well-known public "PeSTO" tables.
  const SQUARES_MG = [null, [
      0,   0,   0,   0,   0,   0,   0,   0,
     98, 134,  61,  95,  68, 126,  34, -11,
     -6,   7,  26,  31,  65,  56,  25, -20,
    -14,  13,   6,  21,  23,  12,  17, -23,
    -27,  -2,  -5,  12,  17,   6,  10, -25,
    -26,  -4,  -4, -10,   3,   3,  33, -12,
    -35,  -1, -20, -23, -15,  24,  38, -22,
      0,   0,   0,   0,   0,   0,   0,   0], [
   -167, -89, -34, -49,  61, -97, -15,-107,
    -73, -41,  72,  36,  23,  62,   7, -17,
    -47,  60,  37,  65,  84, 129,  73,  44,
     -9,  17,  19,  53,  37,  69,  18,  22,
    -13,   4,  16,  13,  28,  19,  21,  -8,
    -23,  -9,  12,  10,  19,  17,  25, -16,
    -29, -53, -12,  -3,  -1,  18, -14, -19,
   -105, -21, -58, -33, -17, -28, -19, -23], [
    -29,   4, -82, -37, -25, -42,   7,  -8,
    -26,  16, -18, -13,  30,  59,  18, -47,
    -16,  37,  43,  40,  35,  50,  37,  -2,
     -4,   5,  19,  50,  37,  37,   7,  -2,
     -6,  13,  13,  26,  34,  12,  10,   4,
      0,  15,  15,  15,  14,  27,  18,  10,
      4,  15,  16,   0,   7,  21,  33,   1,
    -33,  -3, -14, -21, -13, -12, -39, -21], [
     32,  42,  32,  51,  63,   9,  31,  43,
     27,  32,  58,  62,  80,  67,  26,  44,
     -5,  19,  26,  36,  17,  45,  61,  16,
    -24, -11,   7,  26,  24,  35,  -8, -20,
    -36, -26, -12,  -1,   9,  -7,   6, -23,
    -45, -25, -16, -17,   3,   0,  -5, -33,
    -44, -16, -20,  -9,  -1,  11,  -6, -71,
    -19, -13,   1,  17,  16,   7, -37, -26], [
    -28,   0,  29,  12,  59,  44,  43,  45,
    -24, -39,  -5,   1, -16,  57,  28,  54,
    -13, -17,   7,   8,  29,  56,  47,  57,
    -27, -27, -16, -16,  -1,  17,  -2,   1,
     -9, -26,  -9, -10,  -2,  -4,   3,  -3,
    -14,   2, -11,  -2,  -5,   2,  14,   5,
    -35,  -8,  11,   2,   8,  15,  -3,   1,
     -1, -18,  -9,  10, -15, -25, -31, -50], [
    -65,  23,  16, -15, -56, -34,   2,  13,
     29,  -1, -20,  -7,  -8,  -4, -38, -29,
     -9,  24,   2, -16, -20,   6,  22, -22,
    -17, -20, -12, -27, -30, -25, -14, -36,
    -49,  -1, -27, -39, -46, -44, -33, -51,
    -14, -14, -22, -46, -44, -30, -15, -27,
      1,   7,  -8, -64, -43, -16,   9,   8,
    -15,  36,  12, -54,   8, -28,  24,  14]];
  const SQUARES_EG = [null, [
      0,   0,   0,   0,   0,   0,   0,   0,
    178, 173, 158, 134, 147, 132, 165, 187,
     94, 100,  85,  67,  56,  53,  82,  84,
     32,  24,  13,   5,  -2,   4,  17,  17,
     13,   9,  -3,  -7,  -7,  -8,   3,  -1,
      4,   7,  -6,   1,   0,  -5,  -1,  -8,
     13,   8,   8,  10,  13,   0,   2,  -7,
      0,   0,   0,   0,   0,   0,   0,   0], [
    -58, -38, -13, -28, -31, -27, -63, -99,
    -25,  -8, -25,  -2,  -9, -25, -24, -52,
    -24, -20,  10,   9,  -1,  -9, -19, -41,
    -17,   3,  22,  22,  22,  11,   8, -18,
    -18,  -6,  16,  25,  16,  17,   4, -18,
    -23,  -3,  -1,  15,  10,  -3, -20, -22,
    -42, -20, -10,  -5,  -2, -20, -23, -44,
    -29, -51, -23, -15, -22, -18, -50, -64], [
    -14, -21, -11,  -8,  -7,  -9, -17, -24,
     -8,  -4,   7, -12,  -3, -13,  -4, -14,
      2,  -8,   0,  -1,  -2,   6,   0,   4,
     -3,   9,  12,   9,  14,  10,   3,   2,
     -6,   3,  13,  19,   7,  10,  -3,  -9,
    -12,  -3,   8,  10,  13,   3,  -7, -15,
    -14, -18,  -7,  -1,   4,  -9, -15, -27,
    -23,  -9, -23,  -5,  -9, -16,  -5, -17], [
     13,  10,  18,  15,  12,  12,   8,   5,
     11,  13,  13,  11,  -3,   3,   8,   3,
      7,   7,   7,   5,   4,  -3,  -5,  -3,
      4,   3,  13,   1,   2,   1,  -1,   2,
      3,   5,   8,   4,  -5,  -6,  -8, -11,
     -4,   0,  -5,  -1,  -7, -12,  -8, -16,
     -6,  -6,   0,   2,  -9,  -9, -11,  -3,
     -9,   2,   3,  -1,  -5, -13,   4, -20], [
     -9,  22,  22,  27,  27,  19,  10,  20,
    -17,  20,  32,  41,  58,  25,  30,   0,
    -20,   6,   9,  49,  47,  35,  19,   9,
      3,  22,  24,  45,  57,  40,  57,  36,
    -18,  28,  19,  47,  31,  34,  39,  23,
    -16, -27,  15,   6,   9,  17,  10,   5,
    -22, -23, -30, -16, -16, -23, -36, -32,
    -33, -28, -22, -43,  -5, -32, -20, -41], [
    -74, -35, -18, -18, -11,  15,   4, -17,
    -12,  17,  14,  17,  17,  38,  23,  11,
     10,  17,  23,  15,  20,  45,  44,  13,
     -8,  22,  24,  27,  26,  33,  26,   3,
    -18,  -4,  21,  24,  27,  23,   9, -11,
    -19,  -3,  11,  21,  23,  16,   7,  -9,
    -27, -11,   4,  13,  14,   4,  -5, -17,
    -53, -34, -21, -11, -28, -14, -24, -43]];

  // Piece value + square bonus in one lookup. Black's numbers are negative.
  const PST_MG = new Int32Array(16 * 128), PST_EG = new Int32Array(16 * 128);
  for (let t = PAWN; t <= KING; t++)
    for (let sq = 0; sq < 128; sq++) {
      if (sq & 0x88) continue;
      const file = sq & 7, rank = sq >> 4;
      const w = (7 - rank) * 8 + file, b = rank * 8 + file;
      PST_MG[t << 7 | sq] = VALUE_MG[t] + SQUARES_MG[t][w];
      PST_EG[t << 7 | sq] = VALUE_EG[t] + SQUARES_EG[t][w];
      PST_MG[(t | 8) << 7 | sq] = -VALUE_MG[t] - SQUARES_MG[t][b];
      PST_EG[(t | 8) << 7 | sq] = -VALUE_EG[t] - SQUARES_EG[t][b];
    }

  // Pawns that no enemy pawn can stop, by how far they have advanced.
  const PASSED_MG = [0, 0, 5, 10, 30, 55, 90, 0];
  const PASSED_EG = [0, 10, 15, 30, 60, 105, 170, 0];
  // Freedom to move: a normal number of squares, and points per extra square.
  const MOBILITY_BASE = [0, 0, 4, 6, 7, 13];
  const MOBILITY_MG = [0, 0, 4, 5, 2, 1], MOBILITY_EG = [0, 0, 4, 5, 4, 3];
  const KING_ATTACK = [0, 0, 2, 2, 3, 5];

  const distance = (a, b) => Math.max(Math.abs((a & 7) - (b & 7)), Math.abs((a >> 4) - (b >> 4)));

  // Scratch data. Files are numbered 1-8 so that files 0 and 9 exist as blanks.
  const pawnsOnFile = [new Int32Array(10), new Int32Array(10)];
  const rearPawn = [new Int32Array(10), new Int32Array(10)];  // rank of the least advanced pawn
  const pawnGuard = new Int32Array(256);                      // squares attacked by pawns
  let guardStamp = 0;

  /** Score for the side to move: positive means that side is better. */
  function evaluate() {
    guardStamp++;
    const wFiles = pawnsOnFile[0], bFiles = pawnsOnFile[1], wRear = rearPawn[0], bRear = rearPawn[1];
    wFiles.fill(0); bFiles.fill(0); wRear.fill(7); bRear.fill(0);
    for (let c = 0; c < 2; c++) {
      const up = c === WHITE ? N : S;
      for (let i = c * 16, end = i + count[c]; i < end; i++) {
        const sq = list[i];
        if ((board[sq] & 7) !== PAWN) continue;
        const f = (sq & 7) + 1, r = sq >> 4;
        pawnsOnFile[c][f]++;
        if (c === WHITE) { if (r < wRear[f]) wRear[f] = r; } else if (r > bRear[f]) bRear[f] = r;
        if (!(sq + up + E & 0x88)) pawnGuard[c << 7 | sq + up + E] = guardStamp;
        if (!(sq + up + W & 0x88)) pawnGuard[c << 7 | sq + up + W] = guardStamp;
      }
    }

    let m = mg, e = eg;
    for (let c = 0; c < 2; c++) {
      const sign = c === WHITE ? 1 : -1, them = c ^ 1, up = c === WHITE ? N : S;
      const own = pawnsOnFile[c], enemy = pawnsOnFile[them], enemyKing = kingSq[them], ourKing = kingSq[c];
      const ekFile = enemyKing & 7, ekRank = enemyKing >> 4;
      let a = 0, b = 0, bishops = 0, attackers = 0, attack = 0;  // a = middlegame, b = endgame

      for (let i = c * 16, end = i + count[c]; i < end; i++) {
        const sq = list[i], type = board[sq] & 7, f = (sq & 7) + 1;
        if (type === KING) continue;
        if (type === PAWN) {
          const r = sq >> 4, rel = c === WHITE ? r : 7 - r;
          if (!own[f - 1] && !own[f + 1]) { a -= 10; b -= 12; }                              // no friends beside it
          if (own[f] > 1 && rearPawn[c][f] !== r) { a -= 8; b -= 18; }                       // doubled up
          if (pawnGuard[c << 7 | sq] === guardStamp) { a += 8 + rel; b += 5 + rel; }         // protected by a pawn
          const passed = c === WHITE
            ? bRear[f - 1] <= r && bRear[f] <= r && bRear[f + 1] <= r
            : wRear[f - 1] >= r && wRear[f] >= r && wRear[f + 1] >= r;
          if (passed) {
            const stop = sq + up;
            let bonus = PASSED_EG[rel];
            if (rel >= 3) bonus += (distance(enemyKing, stop) * 5 - distance(ourKing, stop) * 2) * (rel - 2);
            if (board[stop]) bonus = bonus * 0.6 | 0;                                        // blocked
            a += PASSED_MG[rel]; b += bonus;
          }
          continue;
        }

        // Count the useful squares this piece reaches, and any next to the enemy king.
        const steps = STEPS[type];
        let free = 0, hits = 0;
        for (let j = 0; j < steps.length; j++) {
          const step = steps[j];
          let to = sq + step;
          while (!(to & 0x88)) {
            const p = board[to];
            const df = (to & 7) - ekFile, dr = (to >> 4) - ekRank;
            if (df <= 1 && df >= -1 && dr <= 1 && dr >= -1) hits++;
            if (p) {
              if (p >> 3 === them) {
                if (pawnGuard[them << 7 | to] !== guardStamp) free++;
                if ((p & 7) > type && (p & 7) !== KING) { a += 18; b += 18; }                // threatens a bigger piece
              }
              break;
            }
            if (pawnGuard[them << 7 | to] !== guardStamp) free++;
            if (type === KNIGHT) break;
            to += step;
          }
        }
        a += (free - MOBILITY_BASE[type]) * MOBILITY_MG[type];
        b += (free - MOBILITY_BASE[type]) * MOBILITY_EG[type];
        if (hits) { attackers++; attack += KING_ATTACK[type] * hits; }
        if (type !== QUEEN && pawnGuard[them << 7 | sq] === guardStamp) { a -= 30; b -= 25; } // attacked by a pawn
        if (type === BISHOP) bishops++;
        else if (type === ROOK && !own[f]) { a += enemy[f] ? 12 : 28; b += 8; }              // open file
        else if (type === KNIGHT && pawnGuard[c << 7 | sq] === guardStamp
                 && (c === WHITE ? sq >> 4 >= 3 : sq >> 4 <= 4)) { a += 14; b += 8; }        // strong knight
      }
      if (bishops >= 2) { a += 25; b += 45; }                                                // bishop pair
      if (attackers >= 2) { const d = Math.min(attack * attack / 4 | 0, 450); a += d; b += d >> 3; }

      // King shelter: missing pawns in front of the king are a danger.
      const kf = (ourKing & 7) + 1, home = c === WHITE ? ourKing >> 4 : 7 - (ourKing >> 4);
      for (let f = Math.max(1, kf - 1); f <= Math.min(8, kf + 1); f++) {
        if (!own[f]) a -= enemy[f] ? 18 : 30;
        else {
          const r = c === WHITE ? wRear[f] : 7 - bRear[f];
          if (r <= home) a -= 15; else if (r - home <= 1) a += 10; else if (r - home === 2) a += 4;
        }
      }
      m += sign * a; e += sign * b;
    }

    // A lone king gets chased to the edge, where it can be checkmated.
    const strong = count[1] === 1 ? WHITE : count[0] === 1 ? BLACK : -1;
    if (strong >= 0 && count[strong] > 1) {
      const k = kingSq[strong ^ 1], cf = Math.abs((k & 7) * 2 - 7), cr = Math.abs((k >> 4) * 2 - 7);
      e += (strong === WHITE ? 1 : -1) * ((cf + cr) * 10 + (7 - distance(kingSq[0], kingSq[1])) * 12);
    }
    // Without pawns, being up by just a knight or bishop is not enough to win.
    const winner = e > 0 ? WHITE : BLACK;
    if (!pawnsOnFile[winner].some(Boolean) && nonPawns[winner] <= nonPawns[winner ^ 1] + 1 && Math.abs(eg) < 400) e = e / 4 | 0;

    const p = Math.min(phase, 24);
    let score = (m * p + e * (24 - p)) / 24 | 0;
    if (side === BLACK) score = -score;
    score += 12;  // it is good to have the move
    return score * (200 - halfmoves) / 200 | 0;  // drift towards a draw if nothing happens
  }

  // ======================================================================
  // 3. SEARCH
  //
  // We walk the tree of moves: my moves, your replies, my replies to those...
  // Each position's score is the best its player can get, and the opponent's
  // score is always the opposite of ours ("negamax").
  //
  // "alpha" is the score we can already force elsewhere; "beta" is the score
  // the opponent can already hold us to. Once a move scores beta or more the
  // opponent would never allow this position, so we stop looking at it. That
  // is alpha-beta pruning, and it cuts away most of the tree.
  // ======================================================================

  const INF = 32000, MATE = 31000, MATE_BOUND = MATE - 500;

  // Memory of positions already searched (the same position is often reached
  // by different move orders). Created on first use: it takes about 30 MB.
  const TT_SIZE = 1 << 21, TT_MASK = TT_SIZE - 1;
  const EXACT = 1, LOWER = 2, UPPER = 3;
  let ttKey, ttMove, ttScore, ttDepth, ttFlag, ttAge, age = 0;

  // What worked before, so that good moves get tried first.
  const killers = new Int32Array((MAX_PLY + 4) * 2);   // quiet moves that refuted a line at this level
  const history = new Int32Array(16 * 128);            // success of [piece][to]
  let followUp;                                        // success of a move after a given previous move
  const played = new Int32Array(MAX_PLY + 4);          // piece * 64 + square of the move at each level
  const evals = new Int32Array(MAX_PLY + 4);
  const NONE = 0;
  const sq64 = sq => (sq >> 4) * 8 + (sq & 7);

  // Later moves in the list are searched less deeply: this table says by how much.
  const reductions = new Uint8Array(64 * 64);
  for (let d = 1; d < 64; d++)
    for (let n = 1; n < 64; n++) reductions[d << 6 | n] = Math.max(0, 0.7 + Math.log(d) * Math.log(n) / 2.2);

  const pv = new Int32Array((MAX_PLY + 2) * (MAX_PLY + 2)), pvLen = new Int32Array(MAX_PLY + 4);
  let nodes = 0, deadline = 0, nodeLimit = Infinity, stopped = false, deepest = 0;
  // When a depth limit is chosen, look at every move properly to that depth.
  // Without a limit, take shortcuts on unpromising moves to get much deeper.
  let thorough = false;
  const now = () => performance.now();

  function checkTime() { if (now() >= deadline || nodes >= nodeLimit) stopped = true; }

  function resetMemory() {
    if (!ttKey) {
      ttKey = new Int32Array(TT_SIZE); ttMove = new Int32Array(TT_SIZE); ttScore = new Int16Array(TT_SIZE);
      ttDepth = new Int8Array(TT_SIZE); ttFlag = new Uint8Array(TT_SIZE); ttAge = new Uint8Array(TT_SIZE);
      followUp = new Int16Array(1024 * 1024);
    } else { ttFlag.fill(0); followUp.fill(0); }
    history.fill(0); killers.fill(0);
  }

  function store(depth, flag, score, move, ply) {
    const i = keyLo & TT_MASK;
    const same = ttFlag[i] && ttKey[i] === keyHi;
    if (ttFlag[i] && ttAge[i] === age && ttDepth[i] > depth + (same ? 3 : 2) && flag !== EXACT) return;
    if (move || !same) ttMove[i] = move;
    ttKey[i] = keyHi; ttDepth[i] = depth; ttFlag[i] = flag; ttAge[i] = age;
    ttScore[i] = score > MATE_BOUND ? score + ply : score < -MATE_BOUND ? score - ply : score;
  }

  /** The cheapest piece of color `c` attacking `sq`, or -1. */
  function cheapestAttacker(sq, c) {
    const color = c << 3, back = c === WHITE ? S : N;
    let s = sq + back + E;
    if (!(s & 0x88) && board[s] === (color | PAWN)) return s;
    s = sq + back + W;
    if (!(s & 0x88) && board[s] === (color | PAWN)) return s;
    for (let i = 0; i < 8; i++) {
      s = sq + KNIGHT_STEPS[i];
      if (!(s & 0x88) && board[s] === (color | KNIGHT)) return s;
    }
    let best = -1, bestType = 7;
    for (let i = 0; i < 8; i++) {
      const step = KING_STEPS[i], slider = i < 4 ? ROOK : BISHOP;
      s = sq + step;
      if (!(s & 0x88) && board[s] === (color | KING) && bestType > KING) { best = s; bestType = KING; }
      while (!(s & 0x88)) {
        const p = board[s];
        if (p) {
          const t = p & 7;
          if (p >> 3 === c && (t === slider || t === QUEEN) && t < bestType) { best = s; bestType = t; }
          break;
        }
        s += step;
      }
    }
    return best;
  }

  /** What side `c` gains by capturing the piece (worth `value`) on `sq`, if both sides trade sensibly. */
  function tradeGain(sq, c, value) {
    const s = cheapestAttacker(sq, c);
    if (s < 0) return 0;
    const piece = board[s];
    board[s] = 0;
    const gain = value - (value >= 20000 ? 0 : tradeGain(sq, c ^ 1, TRADE[piece & 7]));
    board[s] = piece;
    return gain > 0 ? gain : 0;
  }

  /** Points won (or lost) by playing `m` and then trading everything on that square. */
  function tradeScore(m) {
    const from = fromOf(m), to = toOf(m), piece = board[from], epPawn = flagOf(m) === EP ? to + (side === WHITE ? S : N) : -1;
    const type = promoOf(m) || piece & 7;
    board[from] = 0;
    if (epPawn >= 0) board[epPawn] = 0;
    const gain = TRADE[capOf(m) & 7] + (promoOf(m) ? TRADE[type] - 100 : 0) - tradeGain(to, side ^ 1, TRADE[type]);
    board[from] = piece;
    if (epPawn >= 0) board[epPawn] = (side ^ 1) << 3 | PAWN;
    return gain;
  }

  // Move-ordering bands: hash move, good captures, killers, quiet moves, bad captures.
  const HASH_MOVE = 1 << 30, GOOD_CAPTURE = 1 << 28, KILLER = 1 << 27, BAD_CAPTURE = -(1 << 28);

  function scoreMoves(base, end, hashMove, ply) {
    const prev1 = ply > 0 ? played[ply - 1] : NONE, prev2 = ply > 1 ? played[ply - 2] : NONE;
    const k1 = killers[ply * 2], k2 = killers[ply * 2 + 1];
    for (let i = base; i < end; i++) {
      const m = moves[i], piece = board[fromOf(m)];
      if (m === hashMove) scores[i] = HASH_MOVE;
      else if (capOf(m) || promoOf(m)) {
        if (promoOf(m) && promoOf(m) !== QUEEN) scores[i] = BAD_CAPTURE;
        else {
          const value = TRADE[capOf(m) & 7] * 16 - (piece & 7) * 16 + (promoOf(m) ? 8000 : 0);
          const good = TRADE[capOf(m) & 7] >= TRADE[piece & 7] || tradeScore(m) >= 0;
          scores[i] = (good ? GOOD_CAPTURE : BAD_CAPTURE) + value;
        }
      } else if (m === k1) scores[i] = KILLER + 1;
      else if (m === k2) scores[i] = KILLER;
      else {
        const id = piece << 6 | sq64(toOf(m));
        scores[i] = history[piece << 7 | toOf(m)] + followUp[prev1 << 10 | id] + followUp[prev2 << 10 | id];
      }
    }
  }

  /** Swap the best remaining move into position `i`. */
  function pick(i, end) {
    let best = i;
    for (let j = i + 1; j < end; j++) if (scores[j] > scores[best]) best = j;
    const m = moves[best], s = scores[best];
    moves[best] = moves[i]; scores[best] = scores[i];
    moves[i] = m; scores[i] = s;
    return m;
  }

  // Raise or lower a success counter while keeping it inside +-16384.
  const adjust = (table, i, bonus) => { table[i] += bonus - (table[i] * Math.abs(bonus) / 16384 | 0); };

  function rewardQuiet(m, bonus, ply) {
    const piece = board[fromOf(m)], id = piece << 6 | sq64(toOf(m));
    adjust(history, piece << 7 | toOf(m), bonus);
    if (ply > 0) adjust(followUp, played[ply - 1] << 10 | id, bonus);
    if (ply > 1) adjust(followUp, played[ply - 2] << 10 | id, bonus);
  }

  /**
   * At the end of a branch, keep going through captures only. Otherwise the
   * engine might stop right after QxP and miss that the queen gets taken.
   */
  function quiesce(alpha, beta, ply) {
    if ((++nodes & 1023) === 0) checkTime();
    if (stopped) return 0;
    if (ply > deepest) deepest = ply;
    if (ply >= MAX_PLY) return evaluate();

    const t = keyLo & TT_MASK;
    let hashMove = 0;
    if (ttFlag[t] && ttKey[t] === keyHi) {
      let s = ttScore[t];
      s = s > MATE_BOUND ? s - ply : s < -MATE_BOUND ? s + ply : s;
      if (ttFlag[t] === EXACT || (ttFlag[t] === LOWER && s >= beta) || (ttFlag[t] === UPPER && s <= alpha)) return s;
      hashMove = ttMove[t];
    }

    const check = inCheck();
    let best = -INF, stand = 0;
    if (!check) {
      best = stand = evaluate();  // we may also choose not to capture at all
      if (best >= beta) return best;
      if (best > alpha) alpha = best;
    }
    const base = ply * PER_PLY, end = generate(base, !check), alpha0 = alpha;
    scoreMoves(base, end, hashMove, ply);
    let bestMove = 0, legal = 0;
    for (let i = base; i < end; i++) {
      const m = pick(i, end);
      if (!check) {
        if (scores[i] < 0) break;  // only losing captures are left
        if (!promoOf(m) && stand + TRADE[capOf(m) & 7] + 200 <= alpha) continue;  // too small to matter
      }
      const id = board[fromOf(m)] << 6 | sq64(toOf(m));
      if (!make(m)) continue;
      legal++;
      played[ply] = id;
      const score = -quiesce(-beta, -alpha, ply + 1);
      unmake();
      if (stopped) return 0;
      if (score > best) {
        best = score;
        if (score > alpha) {
          alpha = score; bestMove = m;
          if (score >= beta) break;
        }
      }
    }
    if (check && !legal) return -MATE + ply;
    store(0, best >= beta ? LOWER : best > alpha0 ? EXACT : UPPER, best, bestMove, ply);
    return best;
  }

  /** Search the tree `depth` levels down. Returns the score for the side to move. */
  function search(depth, alpha, beta, ply, canPass) {
    pvLen[ply] = 0;
    if (ply > 0) {
      if (insufficientMaterial() || repetitions() > 0) return 0;
      if (halfmoves >= 100) return inCheck() && !legalMoves().length ? -MATE + ply : 0;
      // A quicker checkmate has already been found elsewhere.
      alpha = Math.max(alpha, -MATE + ply); beta = Math.min(beta, MATE - ply - 1);
      if (alpha >= beta) return alpha;
    }
    const check = inCheck();
    if (check) depth++;  // never stop thinking while in check
    if (depth <= 0) return quiesce(alpha, beta, ply);
    if ((++nodes & 1023) === 0) checkTime();
    if (stopped) return 0;
    if (ply > deepest) deepest = ply;
    if (ply >= MAX_PLY) return evaluate();
    const wide = beta - alpha > 1;  // a main line, rather than a quick yes/no test

    // Have we been here before?
    const t = keyLo & TT_MASK;
    let hashMove = 0;
    if (ttFlag[t] && ttKey[t] === keyHi) {
      hashMove = ttMove[t];
      if (!wide && ttDepth[t] >= depth) {
        let s = ttScore[t];
        s = s > MATE_BOUND ? s - ply : s < -MATE_BOUND ? s + ply : s;
        if (ttFlag[t] === EXACT || (ttFlag[t] === LOWER && s >= beta) || (ttFlag[t] === UPPER && s <= alpha)) return s;
      }
    }

    const still = check ? -INF : evaluate();
    evals[ply] = still;
    const improving = !check && ply > 1 && still > evals[ply - 2];

    if (!thorough && !wide && !check && Math.abs(beta) < MATE_BOUND) {
      // So far ahead (or behind) that a full search is a waste of time.
      if (depth <= 7 && still - 75 * (depth - (improving ? 1 : 0)) >= beta) return still;
      if (depth <= 3 && still + 250 * depth < alpha) {
        const s = quiesce(alpha, beta, ply);
        if (s <= alpha) return s;
      }
      // If we could pass and still be winning, this position is good enough.
      if (canPass && depth >= 3 && still >= beta && nonPawns[side]) {
        const r = 3 + (depth / 4 | 0) + Math.min((still - beta) / 200 | 0, 3);
        makeNull();
        played[ply] = NONE;
        const s = -search(depth - r, -beta, -beta + 1, ply + 1, false);
        unmakeNull();
        if (stopped) return 0;
        if (s >= beta) return s > MATE_BOUND ? beta : s;
      }
    }
    if (!thorough && !hashMove && depth >= 4) depth--;

    const base = ply * PER_PLY, end = generate(base, false), alpha0 = alpha;
    scoreMoves(base, end, hashMove, ply);
    killers[ply * 2 + 2] = killers[ply * 2 + 3] = 0;
    let best = -INF, bestMove = 0, n = 0, skipQuiets = false;

    for (let i = base; i < end; i++) {
      const m = pick(i, end), rank = scores[i];
      const quiet = !capOf(m) && !promoOf(m);
      if (!thorough && ply > 0 && best > -MATE_BOUND && !check) {
        // Near the ends of branches, skip moves that are very unlikely to help.
        if (quiet) {
          if (skipQuiets) continue;
          if (depth <= 7 && n >= (improving ? 4 + depth * depth : 3 + depth * depth / 2)) { skipQuiets = true; continue; }
          if (depth <= 6 && still + 120 + 90 * depth <= alpha && rank < KILLER) { skipQuiets = true; continue; }
          if (depth <= 6 && rank < KILLER && tradeScore(m) < -50 * depth) continue;
        } else if (depth <= 5 && rank < 0 && tradeScore(m) < -100 * depth) continue;
      }
      const id = board[fromOf(m)] << 6 | sq64(toOf(m));
      if (!make(m)) continue;
      n++;
      played[ply] = id;

      let score;
      if (n === 1) score = -search(depth - 1, -beta, -alpha, ply + 1, true);
      else {
        // We expect the first move to be best, so just ask "is this one better?"
        // and look at unpromising moves less deeply. Look properly if it surprises us.
        let r = 0;
        if (!thorough && depth >= 3 && n > (wide ? 3 : 2) && (quiet || rank < 0)) {
          r = reductions[Math.min(depth, 63) << 6 | Math.min(n, 63)];
          if (wide) r--;
          if (!improving) r++;
          if (quiet) r -= rank >= KILLER ? 1 : rank / 12000 | 0;
          if (inCheck()) r--;
          r = Math.max(0, Math.min(r, depth - 2));
        }
        score = -search(depth - 1 - r, -alpha - 1, -alpha, ply + 1, true);
        if (r && score > alpha) score = -search(depth - 1, -alpha - 1, -alpha, ply + 1, true);
        if (wide && score > alpha) score = -search(depth - 1, -beta, -alpha, ply + 1, true);
      }
      unmake();
      if (stopped) return 0;

      if (score > best) {
        best = score;
        if (score > alpha) {
          alpha = score; bestMove = m;
          if (wide) {  // remember the main line
            const row = ply * MAX_PLY, below = row + MAX_PLY;
            pv[row] = m;
            for (let j = 0; j < pvLen[ply + 1]; j++) pv[row + 1 + j] = pv[below + j];
            pvLen[ply] = Math.min(pvLen[ply + 1] + 1, MAX_PLY - 1);
          }
          if (score >= beta) {
            if (quiet) {
              if (killers[ply * 2] !== m) { killers[ply * 2 + 1] = killers[ply * 2]; killers[ply * 2] = m; }
              const bonus = Math.min(depth * depth * 16 + 32 * depth, 2000);
              rewardQuiet(m, bonus, ply);
              for (let j = base; j < i; j++) if (!capOf(moves[j]) && !promoOf(moves[j])) rewardQuiet(moves[j], -bonus, ply);
            }
            break;
          }
        }
      }
    }
    if (!n) return check ? -MATE + ply : 0;  // checkmate or stalemate
    store(depth, best >= beta ? LOWER : best > alpha0 ? EXACT : UPPER, best, bestMove, ply);
    return best;
  }

  /**
   * Find the best move: search 1 level deep, then 2, then 3... until the time
   * or the depth limit runs out. Each round makes the next one faster, because
   * it tells us which moves to try first.
   */
  function think({ timeMs = 1000, maxDepth = 64, maxNodes = Infinity, onProgress = null } = {}) {
    const started = now(), all = legalMoves();
    if (!all.length) return null;
    if (!ttKey) resetMemory();
    age = age + 1 & 255;
    for (let i = 0; i < history.length; i++) history[i] >>= 1;
    killers.fill(0);
    nodes = 0; stopped = false; deadline = Infinity; nodeLimit = Infinity; deepest = 0;

    let result = { move: all[0], score: 0, depth: 0, line: [all[0]] };
    maxDepth = Math.max(1, Math.min(maxDepth, 64));
    thorough = maxDepth < 64;
    for (let depth = 1; depth <= maxDepth; depth++) {
      let window = depth >= 5 ? 25 : INF, low = Math.max(-INF, result.score - window), high = Math.min(INF, result.score + window), score;
      for (;;) {
        score = search(depth, low, high, 0, false);
        if (stopped) break;
        if (score <= low) low = Math.max(-INF, score - (window *= 3));
        else if (score >= high) high = Math.min(INF, score + (window *= 3));
        else break;
      }
      if (stopped) break;  // an unfinished round is not trustworthy, so keep the previous answer
      result = { move: pv[0], score, depth, line: Array.from(pv.subarray(0, pvLen[0])) };
      // Only now may the clock stop us, so there is always a real answer.
      deadline = started + timeMs; nodeLimit = maxNodes;
      if (onProgress) onProgress(report());
      if (all.length === 1 || now() - started > timeMs * 0.6 || nodes >= maxNodes) break;
      if (Math.abs(score) > MATE_BOUND && MATE - Math.abs(score) <= depth) break;  // checkmate found
    }
    return report();

    function report() {
      const ms = now() - started, white = side === WHITE ? 1 : -1, s = result.score, away = MATE - Math.abs(s);
      const line = [];
      let made = 0;
      for (const m of result.line) { line.push(san(m)); make(m); made++; }
      while (made--) unmake();
      return {
        move: uci(result.move), depth: result.depth, deepest, nodes, ms, line,
        score: s * white,  // from White's point of view
        mate: Math.abs(s) > MATE_BOUND ? Math.sign(s) * white * Math.ceil(away / 2) : 0,
      };
    }
  }

  setFen(START);

  return {
    START, setFen, getFen, perft, evaluate, status, san, think, resetMemory, tradeScore,
    inCheck, legalMoves, uci, unmake, fromUci,
    /** Play a move written like "e2e4" or "e7e8q". Returns false if it is not legal. */
    play(text) { const m = fromUci(text); return m ? make(m) : false; },
    turn: () => side === WHITE ? 'w' : 'b',
    pieceAt: name => LETTERS[board[squareFrom(name)]],
    kingSquare: color => squareName(kingSq[color === 'w' ? 0 : 1]),
    describe: m => ({
      from: squareName(fromOf(m)), to: squareName(toOf(m)), promotion: '..nbrq'[promoOf(m)] || '',
      captured: capOf(m) ? LETTERS[capOf(m)] : '',
    }),
  };
}

if (typeof module !== 'undefined') module.exports = createEngine;
