/*
 * The chess engine: the rules of chess, plus the "brain" that picks a move.
 *
 *   1. RULES       the board, making moves and taking them back, legal moves
 *   2. EVALUATION  gives a position a score, using a small neural network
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
  let searchStart = 0;                   // histLen where the search began: before it is the real game
  const hMove = new Int32Array(MAX_HISTORY), hCastling = new Uint8Array(MAX_HISTORY);
  const hEp = new Int16Array(MAX_HISTORY), hHalf = new Int32Array(MAX_HISTORY);
  // For the neural network: whether its middle layer is worked out for a point in the
  // history, and which pieces left or entered which squares (piece << 7 | square) to get
  // there. Kind 0 = passed the turn, 1 = moved, 2 = captured, 3 = castled.
  const fresh = new Uint8Array(MAX_HISTORY), changeKind = new Uint8Array(MAX_HISTORY), changes = new Int32Array(MAX_HISTORY * 4);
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
    const j = histLen * 4, mover = board[from];
    fresh[histLen] = 0;
    changes[j] = mover << 7 | from; changes[j + 1] = (promo ? us << 3 | promo : mover) << 7 | to;
    if (cap) { changeKind[histLen] = 2; changes[j + 2] = cap << 7 | (flag === EP ? to - up : to); }
    else if (flag === CASTLE) { changeKind[histLen] = 3; changes[j + 2] = (us << 3 | ROOK) << 7 | (to > from ? from + 3 : from - 4); changes[j + 3] = (us << 3 | ROOK) << 7 | (to > from ? from + 1 : from - 1); }
    else changeKind[histLen] = 1;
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
    fresh[histLen] = 0; changeKind[histLen] = 0;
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

  /**
   * Should the search call this position a draw? Yes if it repeats one from the
   * line being explored: whoever wanted that can do it again. But going back once
   * to a position from the real game is not a draw yet: that takes three times.
   */
  function drawnByRepetition() {
    let seen = 0;
    for (let i = histLen - 4, stop = Math.max(0, histLen - halfmoves); i >= stop; i -= 2)
      if (hKeyLo[i] === keyLo && hKeyHi[i] === keyHi && (i >= searchStart || ++seen === 2)) return true;
    return false;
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

  /** What is wrong with a position someone typed or set up ('' if it can be played). */
  function problemWith(fen) {
    const [placement = '', turn = '', , ep = '-'] = fen.trim().split(/\s+/), rows = placement.split('/');
    const size = row => [...row].reduce((n, ch) => n + (+ch || 1), 0);
    if (rows.length !== 8 || !rows.every(row => /^[1-8pnbrqkPNBRQK]+$/.test(row) && size(row) === 8)) return 'That is not a valid position.';
    if (!/^[wb]$/.test(turn) || !/^(-|[a-h][36])$/.test(ep)) return 'That is not a valid position.';
    for (const [name, letters] of [['White', 'PNBRQK'], ['Black', 'pnbrqk']]) {
      const pieces = [...placement].filter(ch => letters.includes(ch));
      if (pieces.filter(ch => ch === letters[5]).length !== 1) return `${name} needs exactly one king.`;
      if (pieces.length > 16) return `${name} has more than 16 pieces.`;
    }
    if (/p/i.test(rows[0] + rows[7])) return 'Pawns cannot stand on the first or last row.';
    const before = getFen();
    setFen(fen);
    const illegal = attacked(kingSq[side ^ 1], side);
    setFen(before);
    return illegal ? `${turn === 'w' ? 'Black' : 'White'} is in check, but it is ${turn === 'w' ? 'White' : 'Black'}'s turn.` : '';
  }

  const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

  function setFen(fen) {
    board.fill(0); count.fill(0); nonPawns.fill(0);
    mg = eg = phase = keyLo = keyHi = histLen = 0; fresh[0] = 0;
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
    // Castling is only possible if the king and rook are at home.
    [[1, 'K', 0x04, 0x07], [2, 'Q', 0x04, 0x00], [4, 'k', 0x74, 0x77], [8, 'q', 0x74, 0x70]].forEach(([right, ch, king, rook], i) => {
      const color = i < 2 ? 0 : 8;
      if (rights.includes(ch) && board[king] === (color | KING) && board[rook] === (color | ROOK)) castling |= right;
    });
    epSq = -1;
    if (ep !== '-') {
      const sq = squareFrom(ep), back = side === WHITE ? S : N;
      if (!board[sq] && board[sq + back] === ((side ^ 1) << 3 | PAWN))
        for (const d of [E, W]) if (!(sq + back + d & 0x88) && board[sq + back + d] === (side << 3 | PAWN)) epSq = sq;
    }
    halfmoves = +half || 0; fullmoves = +full || 1;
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
  // Scores are in hundredths of a pawn. They come from a neural network that
  // learned from positions scored by Stockfish; its numbers are in network.js.
  //
  // Before it, there is the older hand-made score: points for the pieces, their
  // squares and other things that matter. The engine still uses it when one side
  // has only a king left. There, pieces are worth different amounts in the
  // opening/middlegame (MG) and in the endgame (EG): we compute both and blend
  // them by how many pieces are left.
  // ======================================================================

  // tools/tune.js adjusts all the numbers between these two marks, by learning
  // from thousands of games that the engine played against itself.
  // <weights>
  //                  -   pawn knight bishop rook queen king
  const VALUE_MG = [0,   98,  336,  369,  486, 1028,    0];
  const VALUE_EG = [0,  129,  269,  293,  516,  945,    0];
  // Bonus for each piece on each square, seen from White's side of the board
  // (first row = 8th rank). They started out as the well-known public "PeSTO" tables.
  const SQUARES_MG = [null, [
       0,   0,   0,   0,   0,   0,   0,   0,
      80, 118,  46,  85,  48, 112,  13, -11,
     -13, -17,  17,  15,  33,  40,  14, -24,
     -23,  -5, -20,   4,   9,  -8,  -4, -31,
     -35, -25, -16,  -8,  -7, -11, -11, -40,
     -31, -25, -22, -34, -20, -22,  17, -25,
     -41, -20, -32, -41, -34,   6,  20, -33,
       0,   0,   0,   0,   0,   0,   0,   0], [
    -169, -87, -26, -45,  64, -99, -12,-108,
     -49, -29,  63,  39,  29,  59,   6, -18,
     -33,  43,  39,  66,  82,  92,  59,  29,
       5,   9,  26,  32,  21,  40,  15,  35,
       0,   0,  10,  14,  30,  19,  15,   4,
     -23,   7,   5,   9,  12,  12,  30, -11,
     -27, -43,  -3,   7,   8,  22,  -8, -17,
    -108, -19, -54, -13, -10, -16, -13, -21], [
     -22,   0, -77, -32, -31, -45,   5,  -9,
     -19,   5, -26,  -8,  12,  32,  18, -54,
     -17,  26,  28,  54,  25,  54,  31,   6,
     -19,   3,  10,  43,  19,  10,   6,  -3,
     -14,   2,   5,  17,  24,  -1,  -2,   9,
       1,  20,  -2,   7,  10,  10,  15,  -8,
      -6,  13,   3,  -5,   4,   7,  22,  -5,
     -18,  -2, -12, -28, -14, -15, -50, -27], [
      22,  37,  14,  39,  60,   4,  28,  25,
      15,   5,  43,  49,  72,  57,  33,  27,
     -21,  26,  13,  30,   9,  40,  55,  10,
     -29,  -2,  -3,  12,   7,  12, -26, -31,
     -41, -29, -22, -12,  -2, -12, -16, -32,
     -42, -35, -33,  -7,  -2, -18, -24, -42,
     -32, -23, -29, -18, -18,  -1,  -6, -66,
     -16, -11,  -5,   3,   5,   0, -45, -19], [
     -26,  -6,  24,   9,  56,  41,  35,  44,
      -7, -27,  -3,  -7, -11,  52,  28,  50,
     -12,  -9,  12,   6,  34,  62,  38,  37,
     -17, -16, -16, -11,   1,  -5,   5,   0,
      -7, -30,  -8, -20, -10, -18,  -6, -13,
     -17,  -3, -18,  -6,  -3,  -8,   3,   2,
     -29, -10,   6,  -3,   6,   3,  -2,   2,
      -6, -23, -14,   4, -26, -38, -37, -53], [
     -64,  27,  17, -14, -56, -34,   2,  15,
      36,   4, -16,  -6, -10, -13, -37, -33,
       0,  31,   7, -18, -26,   2,  16, -23,
     -13, -21, -11, -30, -40, -31, -19, -31,
     -48,  -2, -30, -42, -49, -45, -34, -46,
     -16, -26, -15, -52, -52, -37, -17, -21,
       0,  14,  -8, -38, -49, -14,  13,  11,
     -11,  30,  14, -58,  -2, -21,  27,  18]];
  const SQUARES_EG = [null, [
       0,   0,   0,   0,   0,   0,   0,   0,
     108, 130, 114,  94,  89, 110, 127, 120,
      29,  46,  25,   5,  -8,  14,  15,  18,
     -14, -24, -24, -33, -40, -37, -21, -18,
     -25, -28, -37, -40, -44, -33, -32, -26,
     -38, -42, -47, -40, -34, -28, -42, -36,
     -24, -40, -24, -28, -19, -32, -41, -41,
       0,   0,   0,   0,   0,   0,   0,   0], [
     -46, -19,   9,  -5, -10, -17, -45, -81,
       0,  17, -20,  13,  15,  -5,  -1, -33,
      -6,  -2,  13,  17,   8,  -9,   2, -35,
       9,  17,  19,  47,  42,  24,  26,   6,
      -5,   0,  43,  21,  17,  33,   8,   0,
     -17,   2,  12,  25,  38,  15,   3,  -9,
     -31,  16,  -7,  14,  11,  -4,   8, -24,
     -25, -33, -14,  13,  -4,  -1, -24, -50], [
       1, -25,  12,  -2,  -2,  -5,  -5, -19,
       6,   6,   2,   3, -12,  -8,   6,  -2,
      10,   6,   4, -13,   7,   9,   9,  10,
       7,   7,  17,  10,  13,   9,  11,  -7,
      -5,  10,   6,  19,   1,  18,   2, -15,
      -1,  -9,  18,  11,  15,  -2,  -8,  -8,
      -2, -10,  -7,   9,  -6,  -3, -20, -27,
     -11,  -8, -10, -14, -12, -15,  -1,  -7], [
      13,   4,  16,   5,   7,  21,  11,  14,
      11,  14,  15,   3, -10,  -2,  13,  -3,
      17,  12,  12,   2,  11,  -3,  -5,   7,
      19,   2,  14,  -1,  -2,   1,   5,   5,
      17,  14,  14,   6,  -5,  -5,  -8, -10,
     -10,   2,  -1,  -2, -13,  -4, -15, -22,
     -13, -16,   0,   0, -12, -18, -13,  -6,
     -20,   1,  -9,  -6, -13, -16,   4, -38], [
     -12,  14,  15,  16,  15,  13,   0,   4,
     -19,  22,  30,  35,  53,  17,  17, -10,
     -26,   4,  12,  30,  40,  24,  15,  -5,
      -4,  22,  26,  39,  47,  35,  57,  31,
     -27,  21,   3,  24,  23,  25,  24,  18,
     -27, -30,  10, -10,   6,  16,   0,  -4,
     -23, -33, -47, -21, -37, -49, -50, -39,
     -40, -31, -33, -59, -22, -41, -30, -52], [
     -75, -26, -17, -14,  -8,   7,   4, -26,
     -10,  13,  13,   4,   5,  30,  22,  -9,
       8,  22,  29,  19,  27,  42,  40,   4,
      -8,   5,  31,  33,  33,  35,  21,  12,
     -14,   6,  26,  30,  26,  18,  14, -11,
     -21,   0,  10,  21,  22,   7,   1, -14,
     -12,  -6,   3,   1,  10,   4,  -8, -16,
     -46, -14, -14,  -7, -26, -14, -21, -41]];

  // Everything else, as name: [middlegame, endgame]. Lists are explained in the comment.
  const BONUSES = {
    isolated: [-10, -14],          // pawn with no friendly pawns on the files beside it
    doubled: [-10, -21],           // pawn stuck behind another one
    guarded: [7, 2],               // pawn protected by a pawn
    guardedRank: [1, 1],           // ...and more for each step it has advanced
    passed: [[0, -6, -6, 5, 17, 54, 104, 0], [0, 17, 18, 33, 65, 72, 81, 0]], // no enemy pawn can stop it (by steps advanced)
    passedBlocked: [[0, -1, 15, -16, -10, -8, 5, 0], [0, -18, -8, -19, -28, -39, -84, 0]], // ...but a piece is in the way
    passedEnemyKing: [0, 8],       // ...per square the enemy king is away from it
    passedOwnKing: [1, -5],        // ...per square our own king is away from it
    mobility: [[0, 0, 5, 4, 2, 1], [0, 0, 2, 4, 3, 4]], // each extra square a piece can reach (by piece)
    threat: [31, 25],              // attacking a more valuable piece
    hitByPawn: [-42, -36],         // a pawn is attacking our piece
    openFile: [33, -6],            // rook on a file with no pawns
    halfOpenFile: [15, 6],         // rook on a file with only enemy pawns
    outpost: [11, 13],             // advanced knight protected by a pawn
    bishopPair: [22, 53],          // having both bishops
    danger: [[0, 0, 1, 2, 14, 17, 22, 9, 10, 20, 33, 41, 34, 41, 51, 58, 62, 69, 80, 73, 102, 108, 122, 133, 137, 158, 168, 183, 194, 204, 225, 240, 256, 273, 287, 307, 324, 341, 361, 380, 400], [0, 0, 0, 0, -2, 6, -6, -1, -3, 8, -10, -1, 8, -10, 0, 3, -5, 9, -3, 7, 14, 6, 17, 15, 11, 20, 20, 22, 22, 21, 28, 30, 32, 34, 34, 39, 40, 41, 45, 47, 50]], // attacking the enemy king (by strength of the attack)
    shelterOpen: [-30, 1],         // no pawns at all on a file next to our king
    shelterHalfOpen: [-19, 16],    // ...only enemy pawns
    shelterBehind: [-7, 11],       // ...our pawn has not stayed in front of the king
    shelterClose: [12, 0],         // ...our pawn is right in front of the king
    shelterNear: [4, 1],           // ...our pawn has moved one step
  };
  // </weights>

  // How much each piece counts towards "still the middlegame" (24 at the start).
  const PHASE = [0, 0, 1, 1, 2, 4, 0];
  // Rounder values, for judging trades.
  const TRADE = [0, 100, 320, 330, 500, 950, 20000];
  // A normal number of squares for a piece to reach, and how scary it is near a king.
  const MOBILITY_BASE = [0, 0, 4, 6, 7, 13];
  const KING_ATTACK = [0, 0, 2, 2, 3, 5];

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

  // The bonuses in two flat lists, because that is much faster to read from.
  const bonusStart = {}, flatMg = [], flatEg = [];
  for (const [name, [m, e]] of Object.entries(BONUSES)) {
    bonusStart[name] = flatMg.length;
    flatMg.push(...[m].flat()); flatEg.push(...[e].flat());
  }
  const MG = Int32Array.from(flatMg), EG = Int32Array.from(flatEg);
  const {
    isolated: ISOLATED, doubled: DOUBLED, guarded: GUARDED, guardedRank: GUARDED_RANK, passed: PASSED,
    passedBlocked: PASSED_BLOCKED, passedEnemyKing: PASSED_ENEMY_KING, passedOwnKing: PASSED_OWN_KING,
    mobility: MOBILITY, threat: THREAT, hitByPawn: HIT_BY_PAWN, openFile: OPEN_FILE, halfOpenFile: HALF_OPEN_FILE,
    outpost: OUTPOST, bishopPair: BISHOP_PAIR, danger: DANGER, shelterOpen: SHELTER_OPEN,
    shelterHalfOpen: SHELTER_HALF_OPEN, shelterBehind: SHELTER_BEHIND, shelterClose: SHELTER_CLOSE, shelterNear: SHELTER_NEAR,
  } = bonusStart;
  const MAX_DANGER = BONUSES.danger[0].length - 1;
  let lastMg = 0, lastEg = 0, lastScale = 1;  // parts of the latest score, for the tuner

  const distance = (a, b) => Math.max(Math.abs((a & 7) - (b & 7)), Math.abs((a >> 4) - (b >> 4)));

  // Scratch data. Files are numbered 1-8 so that files 0 and 9 exist as blanks.
  const pawnsOnFile = [new Int32Array(10), new Int32Array(10)];
  const rearPawn = [new Int32Array(10), new Int32Array(10)];  // rank of the least advanced pawn
  const pawnGuard = new Int32Array(256);                      // squares attacked by pawns
  let guardStamp = 0;

  // ----- The neural network -----
  //
  // It has 768 inputs that are on or off, one for every kind of piece on every
  // square. They feed a middle layer of a few numbers, worked out twice: as White
  // sees the board and as Black sees it. The output adds those up into a score,
  // with different weights depending on how many pieces are left.
  // A move only switches two to four inputs, so we update the middle layer of the
  // position before it instead of starting over.
  const NET = typeof NETWORK !== 'undefined' ? NETWORK : require('./network.js');
  const HID = NET.hidden, netAll = new Int16Array(Uint8Array.from(atob(NET.weights), ch => ch.charCodeAt(0)).buffer);
  const wIn = netAll.slice(0, 768 * HID), wBias = netAll.slice(768 * HID, 769 * HID), wOut = netAll.slice(769 * HID), bOut = Int32Array.from(NET.bias);
  const acc = new Int16Array(MAX_HISTORY * 2 * HID);   // middle layer for each point in the history: White's view, then Black's
  // Where a piece on a square starts in wIn, seen by White and by Black.
  const inW = new Int32Array(16 * 128), inB = new Int32Array(16 * 128);
  for (let c = 0; c < 2; c++) for (let t = 1; t <= 6; t++) for (let sq = 0; sq < 128; sq++) {
    if (sq & 0x88) continue;
    const s64 = (sq >> 4) * 8 + (sq & 7), i = (c << 3 | t) << 7 | sq;
    inW[i] = (c * 384 + (t - 1) * 64 + s64) * HID; inB[i] = ((c ^ 1) * 384 + (t - 1) * 64 + (s64 ^ 56)) * HID;
  }
  /** Work out the middle layer from scratch. */
  function refresh(h) {
    const base = h * 2 * HID;
    for (let i = 0; i < HID; i++) acc[base + i] = acc[base + HID + i] = wBias[i];
    for (let c = 0; c < 2; c++) for (let k = c * 16, end = k + count[c]; k < end; k++) {
      const sq = list[k], a = inW[board[sq] << 7 | sq], b = inB[board[sq] << 7 | sq];
      for (let i = 0; i < HID; i++) { acc[base + i] += wIn[a + i]; acc[base + HID + i] += wIn[b + i]; }
    }
    fresh[h] = 1;
  }
  /** Work out the middle layer at point `h` in the history from the one before it. */
  function advance(h) {
    const dst = h * 2 * HID, src = dst - 2 * HID, j = h * 4, kind = changeKind[h];
    for (let v = 0; v < 2; v++) {
      const t = v ? inB : inW, s = src + v * HID, d = dst + v * HID;
      if (kind === 0) { for (let i = 0; i < HID; i++) acc[d + i] = acc[s + i]; continue; }
      const a = t[changes[j]], b = t[changes[j + 1]];
      if (kind === 1) for (let i = 0; i < HID; i++) acc[d + i] = acc[s + i] - wIn[a + i] + wIn[b + i];
      else {
        const x = t[changes[j + 2]];
        if (kind === 2) for (let i = 0; i < HID; i++) acc[d + i] = acc[s + i] - wIn[a + i] + wIn[b + i] - wIn[x + i];
        else { const y = t[changes[j + 3]]; for (let i = 0; i < HID; i++) acc[d + i] = acc[s + i] - wIn[a + i] + wIn[b + i] - wIn[x + i] + wIn[y + i]; }
      }
    }
    fresh[h] = 1;
  }
  function networkScore() {
    let h = histLen;
    while (h > 0 && !fresh[h] && histLen - h < 8) h--;
    if (!fresh[h]) refresh(histLen); else while (h < histLen) advance(++h);
    const base = histLen * 2 * HID, us = base + (side ? HID : 0), them = base + (side ? 0 : HID), o = (count[0] + count[1] - 1 >> 2) * 2 * HID;
    let sum = 0;
    for (let i = 0; i < HID; i++) {
      let x = acc[us + i], y = acc[them + i];
      x = x < 0 ? 0 : x > 255 ? 255 : x; y = y < 0 ? 0 : y > 255 ? 255 : y;
      sum = sum + x * x * wOut[o + i] + y * y * wOut[o + HID + i] | 0;
    }
    // tools/train.py multiplied the weights by 255 and 64 to make them whole numbers.
    return (sum / 255 + bOut[o / (2 * HID)]) / (255 * 64) / 0.0042 | 0;  // from winning chances to hundredths of a pawn
  }

  /** Score for the side to move: positive means that side is better. */
  function evaluate() {
    if (count[0] === 1 || count[1] === 1) return evaluateByHand();  // it knows how to chase a lone king
    let score = networkScore();
    // Without pawns, being up by just a knight or bishop is not enough to win.
    const winner = (score > 0) === (side === WHITE) ? 0 : 1;
    if (count[winner] - 1 === nonPawns[winner] && nonPawns[winner] <= nonPawns[winner ^ 1] + 1 && Math.abs(eg) < 400) score = score / 4 | 0;
    score = Math.max(-25000, Math.min(25000, score));           // must not look like checkmate
    return score * (200 - halfmoves) / 200 | 0;                 // drift towards a draw if nothing happens
  }

  /** The same, from the hand-made list of bonuses instead of the network. */
  function evaluateByHand() {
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
          if (!own[f - 1] && !own[f + 1]) { a += MG[ISOLATED]; b += EG[ISOLATED]; }
          if (own[f] > 1 && rearPawn[c][f] !== r) { a += MG[DOUBLED]; b += EG[DOUBLED]; }
          if (pawnGuard[c << 7 | sq] === guardStamp) {
            a += MG[GUARDED] + MG[GUARDED_RANK] * rel; b += EG[GUARDED] + EG[GUARDED_RANK] * rel;
          }
          const passed = c === WHITE
            ? bRear[f - 1] <= r && bRear[f] <= r && bRear[f + 1] <= r
            : wRear[f - 1] >= r && wRear[f] >= r && wRear[f + 1] >= r;
          if (passed) {
            const stop = sq + up;
            a += MG[PASSED + rel]; b += EG[PASSED + rel];
            if (board[stop]) { a += MG[PASSED_BLOCKED + rel]; b += EG[PASSED_BLOCKED + rel]; }
            if (rel >= 3) {
              const theirs = distance(enemyKing, stop) * (rel - 2), ours = distance(ourKing, stop) * (rel - 2);
              a += MG[PASSED_ENEMY_KING] * theirs + MG[PASSED_OWN_KING] * ours;
              b += EG[PASSED_ENEMY_KING] * theirs + EG[PASSED_OWN_KING] * ours;
            }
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
                if ((p & 7) > type && (p & 7) !== KING) { a += MG[THREAT]; b += EG[THREAT]; }
              }
              break;
            }
            if (pawnGuard[them << 7 | to] !== guardStamp) free++;
            if (type === KNIGHT) break;
            to += step;
          }
        }
        a += (free - MOBILITY_BASE[type]) * MG[MOBILITY + type];
        b += (free - MOBILITY_BASE[type]) * EG[MOBILITY + type];
        if (hits) { attackers++; attack += KING_ATTACK[type] * hits; }
        if (type !== QUEEN && pawnGuard[them << 7 | sq] === guardStamp) { a += MG[HIT_BY_PAWN]; b += EG[HIT_BY_PAWN]; }
        if (type === BISHOP) bishops++;
        else if (type === ROOK && !own[f]) {
          const i = enemy[f] ? HALF_OPEN_FILE : OPEN_FILE;
          a += MG[i]; b += EG[i];
        } else if (type === KNIGHT && pawnGuard[c << 7 | sq] === guardStamp && (c === WHITE ? sq >> 4 >= 3 : sq >> 4 <= 4)) {
          a += MG[OUTPOST]; b += EG[OUTPOST];
        }
      }
      if (bishops >= 2) { a += MG[BISHOP_PAIR]; b += EG[BISHOP_PAIR]; }
      if (attackers >= 2) { const i = DANGER + Math.min(attack, MAX_DANGER); a += MG[i]; b += EG[i]; }

      // King shelter: missing pawns in front of the king are a danger.
      const kf = (ourKing & 7) + 1, home = c === WHITE ? ourKing >> 4 : 7 - (ourKing >> 4);
      for (let f = Math.max(1, kf - 1); f <= Math.min(8, kf + 1); f++) {
        let i = -1;
        if (!own[f]) i = enemy[f] ? SHELTER_HALF_OPEN : SHELTER_OPEN;
        else {
          const steps = (c === WHITE ? wRear[f] : 7 - bRear[f]) - home;
          if (steps <= 0) i = SHELTER_BEHIND; else if (steps === 1) i = SHELTER_CLOSE; else if (steps === 2) i = SHELTER_NEAR;
        }
        if (i >= 0) { a += MG[i]; b += EG[i]; }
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
    const drawish = !pawnsOnFile[winner].some(Boolean) && nonPawns[winner] <= nonPawns[winner ^ 1] + 1 && Math.abs(eg) < 400;
    lastMg = m; lastEg = e; lastScale = drawish ? 0.25 : 1;
    if (drawish) e = e / 4 | 0;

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
  // A quick look that must not use what deeper searches already found out.
  let glancing = false;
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
    if (glancing) return;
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
    if (!glancing && ttFlag[t] && ttKey[t] === keyHi) {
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
      if (insufficientMaterial() || drawnByRepetition()) return 0;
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
    if (!glancing && ttFlag[t] && ttKey[t] === keyHi) {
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
   *
   * With `resume`, carry on from where the last call stopped (same position).
   * That lets a long think be split into short ones, with pauses to listen for
   * the player's move.
   */
  let result = null;
  function think({ timeMs = 1000, maxDepth = 64, maxNodes = Infinity, onProgress = null, resume = false } = {}) {
    const started = now(), all = legalMoves();
    if (!all.length) return null;
    if (!ttKey) resetMemory();
    nodes = 0; stopped = false; searchStart = histLen;
    if (resume && result) { deadline = started + timeMs; nodeLimit = maxNodes; }
    else {
      age = age + 1 & 255;
      for (let i = 0; i < history.length; i++) history[i] >>= 1;
      killers.fill(0);
      deadline = Infinity; nodeLimit = Infinity; deepest = 0;
      result = { move: all[0], score: 0, depth: 0, line: [all[0]] };
    }
    maxDepth = Math.max(1, Math.min(maxDepth, 64));
    thorough = maxDepth < 64;
    for (let depth = result.depth + 1; depth <= maxDepth; depth++) {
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
      if (onProgress) onProgress(report(started));
      if (all.length === 1 || (!resume && now() - started > timeMs * 0.6) || nodes >= maxNodes) break;
      if (Math.abs(score) > MATE_BOUND && MATE - Math.abs(score) <= depth) break;  // checkmate found
    }
    return report(started);
  }

  /** Describe `result` for the page. */
  function report(started) {
    const ms = now() - started, white = side === WHITE ? 1 : -1, s = result.score, away = MATE - Math.abs(s);
    const line = [];
    let made = 0;
    for (const m of result.line) { line.push(san(m)); make(m); made++; }
    while (made--) unmake();
    return {
      move: uci(result.move), reply: result.line[1] ? uci(result.line[1]) : '', depth: result.depth, deepest, nodes, ms, line,
      score: s * white,  // from White's point of view
      mate: Math.abs(s) > MATE_BOUND ? Math.sign(s) * white * Math.ceil(away / 2) : 0,
    };
  }

  // ----- The trickster: plays moves that look like blunders but work, best of all sacrifices -----

  const GLANCE_DEPTH = 3;        // what a quick look sees: its move, your reply, its next move
  const LOOKS_BAD = 80;          // how much worse than the best-looking move a trick must seem
  const MIN_OFFER = 100;         // giving up at least a pawn makes it a sacrifice
  const TOO_EMPTY = 8;           // with fewer pieces left than this (a queen is 4, a rook 2), only sacrifices
  const TOO_EASY = 4;            // if more moves than this look bad but work, none of them is clever

  /** What the opponent can win right after `m`, minus what `m` itself captured. */
  function materialOffered(m) {
    const gained = TRADE[capOf(m) & 7] + (promoOf(m) ? TRADE[promoOf(m)] - 100 : 0);
    let amount = 0, piece = 0;
    make(m);
    const base = (MAX_PLY + 3) * PER_PLY, end = generate(base, true);
    for (let i = base; i < end; i++) {
      const reply = moves[i], wins = capOf(reply) ? tradeScore(reply) : 0;
      if (wins > amount && make(reply)) { unmake(); amount = wins; piece = capOf(reply) & 7; }
    }
    unmake();
    return { amount: amount - gained, piece };
  }

  /**
   * Like `think`, but look for a move that seems bad at a glance and is nearly as
   * good as the best move. Sacrifices come first; other moves only if none works.
   *   allowance  the most that giving up a whole piece may cost, compared with the
   *              best move (giving up a pawn, or nothing, may cost a third of that)
   *   floor      never end up worse than this because of a trick
   *   jokes      { moves: [{ move, fun }], allowance, floor }: moves to prefer if no sacrifice
   *              works, the funniest first, as long as they cost no more than `allowance`
   *              (they can have a `floor` of their own)
   * If there is a good one, the answer has `trick`: what it offers (`offers` is ''
   * if it is not a sacrifice), how much worse it looks, and what it costs.
   * If it chose one of the jokes, it has `joke`: what that costs.
   */
  function thinkTricky({ timeMs = 1000, allowance = 30, floor = -50, jokes = null, onProgress = null } = {}) {
    const started = now();
    if (!think({ timeMs: timeMs * 0.5, onProgress })) return null;
    const normal = result, normalNodes = nodes;
    if (Math.abs(normal.score) > MATE_BOUND) return report(started);  // checkmate is in sight
    // Tricks must not throw away a winning position either.
    let jokeFloor = jokes?.floor ?? floor;
    if (normal.score >= 200) { floor = Math.max(floor, normal.score >> 1); jokeFloor = Math.max(jokeFloor, normal.score >> 1); }

    nodes = 0; stopped = false; deadline = started + timeMs; nodeLimit = Infinity;
    // Which moves look bad at a glance?
    const calm = normal.score < floor || normal.depth < 8;  // already in trouble, or not enough time to be sure
    let tricks = calm ? [] : legalMoves().map(m => ({ m, ...materialOffered(m) }));
    glancing = thorough = true;
    const bestLooking = tricks.length ? search(GLANCE_DEPTH, -INF, INF, 0, false) : 0;
    for (const o of tricks) {
      make(o.m);
      played[0] = NONE;
      o.gap = bestLooking + search(GLANCE_DEPTH - 1, -INF, INF, 1, true);
      unmake();
      o.sacrifice = o.amount >= MIN_OFFER;
      o.least = Math.max(normal.score - Math.round(allowance * (o.sacrifice ? Math.min(1, o.amount / 300) : 1 / 3)), floor);
    }
    glancing = thorough = false;
    // (Unless it is a sacrifice, everyone sees why you would capture or promote.)
    tricks = tricks.filter(o => o.gap >= LOOKS_BAD && (o.sacrifice || !(capOf(o.m) || promoOf(o.m)))).sort((a, b) => b.gap + b.amount / 2 - a.gap - a.amount / 2);

    const most = normal.score + 50;
    const tryMove = (o, depth, low, high) => {
      make(o.m);
      played[0] = NONE;
      const score = -search(depth - 1, -high, -low, 1, true);
      const line = [o.m, ...pv.subarray(MAX_PLY, MAX_PLY + pvLen[1])];
      unmake();
      return { ...o, score, line };
    };
    // Most are simply blunders. Asking only "is it good enough?" is quick, but it has to
    // be as deep as for the normal move: a shallower look would miss the best tricks.
    const works = o => !stopped && (o.m === normal.move || tryMove(o, normal.depth, o.least - 1, o.least).score >= o.least) && !stopped;
    // Get the exact score of the ones that work, the most shocking one first.
    const pick = working => {
      for (const o of working) {
        const found = o.m === normal.move ? { ...o, score: normal.score, line: normal.line } : tryMove(o, normal.depth, o.least - 1, most);
        if (stopped) return null;
        if (found.score >= o.least) return found;
      }
      return null;
    };
    let trick = pick(tricks.filter(o => o.sacrifice && works(o)));
    if (!trick && jokes && normal.score >= jokeFloor && normal.depth >= 6) {
      // The funniest one that is good enough, and the best of those that are equally funny.
      const options = jokes.moves.map(j => ({ m: fromUci(j.move), fun: j.fun })).filter(o => o.m)
        .sort((a, b) => b.fun - a.fun || (b.m === normal.move) - (a.m === normal.move));
      let best = null;
      for (const o of options) {
        if (best && o.fun < best.fun) break;
        const least = best ? best.score + 1 : Math.max(normal.score - jokes.allowance, jokeFloor);
        if (o.m === normal.move) { if (normal.score >= least) best = { ...o, score: normal.score, line: normal.line }; continue; }
        if (stopped || least > most) break;
        const found = tryMove(o, normal.depth, least - 1, most);
        if (!stopped && found.score >= least) best = found;
      }
      if (best) {
        result = { move: best.m, score: best.score, depth: normal.depth, line: best.line };
        nodes += normalNodes;
        return { ...report(started), joke: { cost: Math.max(0, normal.score - best.score) } };
      }
    }
    if (!trick && phase >= TOO_EMPTY) {
      const working = [];
      for (const o of tricks) {
        if (!o.sacrifice && works(o)) working.push(o);
        if (stopped || working.length > TOO_EASY) break;
      }
      if (!stopped && working.length <= TOO_EASY) trick = pick(working);
    }
    if (trick) {
      result = { move: trick.m, score: trick.score, depth: normal.depth, line: trick.line };
      nodes += normalNodes;
      return { ...report(started), trick: {
        offers: trick.sacrifice ? LETTERS[trick.piece] : '', amount: trick.sacrifice ? trick.amount : 0, looks: Math.min(trick.gap, 2000),
        cost: Math.max(0, normal.score - trick.score), instead: san(normal.move),
      } };
    }
    // No trick this time: spend what is left of the time on finding the best move.
    result = normal;
    const left = timeMs - (now() - started), before = nodes + normalNodes;
    if (left > timeMs * 0.1) think({ timeMs: left, resume: true }); else nodes = 0;
    nodes += before;
    return report(started);
  }

  setFen(START);

  // For tools/tune.js: the weights, and the parts that make up a position's score.
  const tuning = {
    VALUE_MG, VALUE_EG, SQUARES_MG, SQUARES_EG, BONUSES, MG, EG,
    parts() { evaluateByHand(); return { mg: lastMg, eg: lastEg, scale: lastScale, phase: Math.min(phase, 24) }; },
  };

  return {
    tuning,
    START, setFen, getFen, perft, evaluate, status, san, think, thinkTricky, resetMemory, tradeScore,
    inCheck, legalMoves, uci, unmake, fromUci, problemWith,
    /** Play a move written like "e2e4" or "e7e8q". Returns false if it is not legal. */
    play(text) { const m = fromUci(text); return m ? make(m) : false; },
    turn: () => side === WHITE ? 'w' : 'b',
    pieceAt: name => LETTERS[board[squareFrom(name)]],
    kingSquare: color => squareName(kingSq[color === 'w' ? 0 : 1]),
    describe: m => ({
      from: squareName(fromOf(m)), to: squareName(toOf(m)), promotion: promoOf(m) ? '..nbrq'[promoOf(m)] : '',
      captured: capOf(m) ? LETTERS[capOf(m)] : '',
    }),
  };
}

if (typeof module !== 'undefined') module.exports = createEngine;
