/* The board on the screen: drawing it, and moving pieces with a mouse, finger or keyboard. */
'use strict';

const $ = id => document.getElementById(id);
const POINTS = { p: 1, n: 3, b: 3, r: 5, q: 9 };
const PIECE_NAMES = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const SHAPES = {
  p: '<circle cx="50" cy="30" r="13"/><path d="M38 44h24l-5 7c1 12 6 18 13 25H30c7-7 12-13 13-25z"/><path d="M24 76h52v11H24z"/>',
  r: '<path d="M27 18h11v8h7v-8h10v8h7v-8h11v20l-8 7H35l-8-7z"/><path d="M36 45h28l4 29H32z"/><path d="M23 74h54v13H23z"/>',
  n: '<path d="M30 76c0-17 19-22 19-35-7 5-12 6-17 12-3 4-8 5-11 1-3-3-2-7 1-11l12-19 2-12 9 7c22-2 34 18 33 57z"/><path d="M24 76h56v11H24z"/><circle class="eye" cx="41" cy="31" r="2.6"/>',
  b: '<circle cx="50" cy="15" r="5.5"/><path d="M50 20c13 9 19 18 19 27 0 8-4 13-9 16H40c-5-3-9-8-9-16 0-9 6-18 19-27z"/><path class="line" d="M50 33v16M42 41h16"/><path d="M39 63h22l3 12H36z"/><path d="M24 75h52v12H24z"/>',
  q: '<path d="M22 33l12 17 5-26 11 24 11-24 5 26 12-17-7 41H29z"/><circle cx="21" cy="28" r="5"/><circle cx="38" cy="19" r="5"/><circle cx="62" cy="19" r="5"/><circle cx="79" cy="28" r="5"/><path d="M25 74h50v13H25z"/>',
  k: '<path d="M46 9h8v7h7v8h-7v10h-8V24h-7v-8h7z"/><path d="M50 32c6-6 15-8 22-5 10 5 11 17 4 26L68 72H32L24 53c-7-9-6-21 4-26 7-3 16-1 22 5z"/><path class="line" d="M50 36v30"/><path d="M25 72h50v15H25z"/>',
};

const isWhite = letter => letter !== letter.toLowerCase();

function pieceSvg(letter) {
  const white = isWhite(letter), [fill, edge] = white ? ['#fff', '#20292d'] : ['#2a3337', '#0e1315'];
  const detail = white ? edge : '#d9e0e2';
  const shape = SHAPES[letter.toLowerCase()]
    .replace('class="eye"', `fill="${detail}" stroke="none"`)
    .replace('class="line"', `fill="none" stroke="${detail}"`);
  return `<svg class="piece" viewBox="0 0 100 100" fill="${fill}" stroke="${edge}" stroke-width="3.5" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">${shape}</svg>`;
}

/** Ask which piece a pawn becomes: 'q', 'r', 'b', 'n', or '' if closed. */
function choosePromotion(white) {
  const box = $('promotion');
  box.innerHTML = '';
  box.returnValue = '';
  for (const p of 'qrbn') {
    const b = document.createElement('button');
    b.innerHTML = pieceSvg(white ? p.toUpperCase() : p);
    b.setAttribute('aria-label', PIECE_NAMES[p]);
    b.onclick = () => box.close(p);
    box.append(b);
  }
  box.showModal();
  return new Promise(done => box.addEventListener('close', () => done(box.returnValue), { once: true }));
}

/**
 * The board asks its current `player` what is allowed:
 *   movesFrom(square)  the moves a piece there can make, as text such as "e2e4"
 *   onMove(text)       a move was made on the board
 *   onClear()          a click on nothing, or with the right button (optional; returns whether that did something)
 * or, for setting up a position by hand:
 *   free: true, onTap(square), onDrop(from, to or null when dropped off the board)
 */
class Board {
  constructor(el) {
    this.el = el;
    this.player = { movesFrom: () => [], onMove() {} };
    this.view = null;
    this.selected = null;
    this.drag = null;
    this.flipped = false;
    this.squares = {};
    this.build();
    el.addEventListener('pointerdown', e => this.press(e));
    // Clicking a square should not grab the keyboard: the arrow keys step through a game.
    el.addEventListener('mousedown', e => { e.preventDefault(); document.activeElement?.blur(); });
    addEventListener('pointermove', e => this.move(e));
    addEventListener('pointerup', e => this.release(e, false));
    addEventListener('pointercancel', e => this.release(e, true));
    el.addEventListener('keydown', e => this.key(e));
    el.addEventListener('contextmenu', e => { if (this.player.onClear?.()) e.preventDefault(); });
  }

  build() {
    this.el.innerHTML = '';
    for (let i = 0; i < 64; i++) {
      const j = this.flipped ? 63 - i : i, name = 'abcdefgh'[j % 8] + (8 - (j >> 3));
      const el = this.squares[name] || document.createElement('div');
      el.dataset.square = name;
      el.tabIndex = 0;
      el.setAttribute('role', 'gridcell');
      this.squares[name] = el;
      this.el.append(el);
    }
  }

  setFlipped(flipped) { if (flipped !== this.flipped) { this.flipped = flipped; this.build(); } }

  /**
   * view: { pieceAt(square), last: "e2e4", premove: "e2e4", check: square, arrow: "e2e4", badge: { square, kind, text } }
   * With `keep`, you stay holding the piece you had picked up, if it is still there.
   */
  show(view, keep = false) {
    const before = this.view, held = this.drag?.canDrag ? this.drag.from : this.selected;
    this.view = view;
    if (!keep || !held || view.pieceAt(held) !== before.pieceAt(held) || !this.player.movesFrom(held).length) { this.selected = null; this.cancelDrag(); }
    this.draw();
    if (this.drag?.ghost) this.squares[this.drag.from].classList.add('lifted');
  }

  draw() {
    const { pieceAt, last = '', premove = '', check = '', arrow = '', badge = null } = this.view;
    const targets = this.selected && !this.player.free ? this.player.movesFrom(this.selected).map(m => m.slice(2, 4)) : [];
    const [leftFile, bottomRank] = this.flipped ? ['h', '8'] : ['a', '1'];
    for (const [name, el] of Object.entries(this.squares)) {
      const piece = pieceAt(name), has = piece !== '.';
      el.className = 'sq';
      const mark = (cls, on) => el.classList.toggle(cls, !!on);
      mark('dark', (name.charCodeAt(0) + +name[1]) % 2 === 0);
      mark('last', last.slice(0, 2) === name || last.slice(2, 4) === name);
      mark('premove', premove.slice(0, 2) === name || premove.slice(2, 4) === name);
      mark('selected', this.selected === name);
      mark('target', targets.includes(name));
      mark('occupied', has);
      mark('check', check === name);
      mark('mine', has && (this.player.free || this.player.movesFrom(name).length));
      el.innerHTML = (has ? pieceSvg(piece) : '') +
        (name[0] === leftFile ? `<i class="rank">${name[1]}</i>` : '') + (name[1] === bottomRank ? `<i class="file">${name[0]}</i>` : '') +
        (badge?.square === name ? `<b class="badge ${badge.kind}">${badge.text}</b>` : '');
      el.setAttribute('aria-label', name + (has ? `, ${isWhite(piece) ? 'white' : 'black'} ${PIECE_NAMES[piece.toLowerCase()]}` : ', empty'));
    }
    this.el.querySelector('.arrow')?.remove();
    if (arrow) this.el.insertAdjacentHTML('beforeend', this.arrowSvg(arrow));
  }

  arrowSvg(move) {
    const at = s => { const x = s.charCodeAt(0) - 97, y = 8 - s[1]; return this.flipped ? [7.5 - x, 7.5 - y] : [x + 0.5, y + 0.5]; };
    const [x1, y1] = at(move.slice(0, 2)), [x2, y2] = at(move.slice(2, 4));
    const len = Math.hypot(x2 - x1, y2 - y1), ux = (x2 - x1) / len, uy = (y2 - y1) / len;
    const bx = x2 - ux * 0.42, by = y2 - uy * 0.42;  // where the arrow head begins
    return `<svg class="arrow" viewBox="0 0 8 8" aria-hidden="true"><path d="M${x1 + ux * 0.25} ${y1 + uy * 0.25}L${bx} ${by}" stroke-width=".16"/>` +
      `<path class="head" d="M${x2} ${y2}L${bx - uy * 0.22} ${by + ux * 0.22}L${bx + uy * 0.22} ${by - ux * 0.22}z"/></svg>`;
  }

  async tryMove(from, to) {
    const options = this.player.movesFrom(from).filter(m => m.slice(2, 4) === to), { player, view } = this;
    this.selected = null;
    if (!options.length) { this.draw(); return; }
    let text = options[0];
    if (options.length > 1) {
      this.draw();
      const choice = await choosePromotion(isWhite(view.pieceAt(from)));
      if (!choice || this.player !== player || this.view !== view) return;
      text = from + to + choice;
    }
    player.onMove(text);
  }

  click(name) {
    if (this.player.free) { this.player.onTap(name); return; }
    if (this.selected && this.selected !== name && this.player.movesFrom(this.selected).some(m => m.slice(2, 4) === name)) { this.tryMove(this.selected, name); return; }
    this.selected = this.squares[name].classList.contains('mine') && this.selected !== name ? name : null;
    if (!this.selected) this.player.onClear?.();
    this.draw();
  }

  // A press that moves is a drag, otherwise it is a click.
  squareAt(e) { return document.elementFromPoint(e.clientX, e.clientY)?.closest('.sq')?.dataset.square; }

  press(e) {
    const el = e.target.closest('.sq');
    if (!el || e.button || this.drag) return;
    this.drag = { from: el.dataset.square, x: e.clientX, y: e.clientY, ghost: null, canDrag: el.classList.contains('mine') };
  }

  move(e) {
    const d = this.drag;
    if (!d?.canDrag) return;
    if (!d.ghost) {
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < 5) return;
      this.selected = this.player.free ? null : d.from;
      this.draw();
      const el = this.squares[d.from];
      d.ghost = el.querySelector('.piece').cloneNode(true);
      d.ghost.classList.add('dragging');
      d.size = el.offsetWidth;
      d.ghost.style.width = d.ghost.style.height = d.size + 'px';
      document.body.append(d.ghost);
      el.classList.add('lifted');
    }
    d.ghost.style.left = e.clientX - d.size / 2 + 'px';
    d.ghost.style.top = e.clientY - d.size / 2 + 'px';
    document.querySelector('.hover')?.classList.remove('hover');
    const over = this.squares[this.squareAt(e)];
    if (over && (this.player.free || over.classList.contains('target'))) over.classList.add('hover');
  }

  release(e, cancelled) {
    const d = this.drag;
    if (!d) return;
    this.cancelDrag();
    const name = this.squareAt(e);
    if (!d.ghost) { if (!cancelled && name === d.from) this.click(name); return; }
    if (cancelled) { this.selected = null; this.draw(); }
    else if (this.player.free) this.player.onDrop(d.from, name || null);
    else if (name) this.tryMove(d.from, name);
    else { this.selected = null; this.draw(); }
  }

  cancelDrag() { this.drag?.ghost?.remove(); this.drag = null; }

  key(e) {
    const name = e.target.dataset.square;
    if (!name) return;
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
    if (step) {
      const way = this.flipped ? -1 : 1;
      this.squares[String.fromCharCode(name.charCodeAt(0) + step[0] * way) + (+name[1] + step[1] * way)]?.focus();
    } else if (e.key === 'Enter' || e.key === ' ') this.click(name);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }
}

const board = new Board($('board'));

// ----- Things around the board that both modes use -----

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function scoreText(r) {
  const pawns = r.score / 100;
  if (r.mate) return `${r.mate > 0 ? 'White' : 'Black'} mates in ${Math.abs(r.mate)}`;
  return Math.abs(pawns) < 0.3 ? 'About equal' : `${pawns > 0 ? 'White' : 'Black'} is ahead by ${Math.abs(pawns).toFixed(1)}`;
}

/** White's chance of doing well, from 0 to 100, for a score in centipawns. */
const whiteChance = r => r.mate ? (r.mate > 0 ? 100 : 0) : 100 / (1 + Math.exp(-0.00368 * r.score));

function showThinking(r) {
  $('score').textContent = r ? scoreText(r) : '–';
  $('looked').textContent = r ? `${plural(r.depth, 'turn')} (up to ${r.deepest})` : '–';
  $('nodes').textContent = r ? r.nodes.toLocaleString() : '–';
  $('line').textContent = r ? r.line.slice(0, 6).join(' ') : '–';
  showBar(r ? whiteChance(r) : 50);
}

function showBar(percent) {
  $('bar-white').style.height = percent + '%';
  $('bar-white').parentElement.classList.toggle('flipped', board.flipped);
}

/** Names and captured pieces above and below the board. taken: { white: [letters], black: [letters] } */
function showPlayers(white, black, taken) {
  for (const [id, color] of [['player-top', board.flipped ? 'white' : 'black'], ['player-bottom', board.flipped ? 'black' : 'white']]) {
    const name = $(id).querySelector('.name'), label = color === 'white' ? white : black;
    name.textContent = label.name + ' ';
    if (label.name.toLowerCase() !== color) name.append(Object.assign(document.createElement('small'), { textContent: color }));
    const list = [...taken[color]].sort((a, b) => POINTS[a.toLowerCase()] - POINTS[b.toLowerCase()]);
    const total = list.reduce((sum, p) => sum + POINTS[p.toLowerCase()], 0);
    $(id).querySelector('.taken').innerHTML = list.map(p => pieceSvg(p).replace('class="piece" ', '')).join('') +
      (total ? `<b>${plural(total, 'point')}</b>` : '');
  }
}

const ENDINGS = {
  stalemate: 'Draw: stalemate, no legal moves.',
  insufficient: 'Draw: not enough pieces to checkmate.',
  repetition: 'Draw: the same position came up three times.',
  fifty: 'Draw: 50 moves without a capture or pawn move.',
};

/** Split captures between the two sides: `first` is who made the first move. */
function takenBy(captured, first) {
  const [a, b] = [captured.filter((p, i) => p && i % 2 === 0), captured.filter((p, i) => p && i % 2 === 1)];
  return first === 'w' ? { white: a, black: b } : { white: b, black: a };
}

/** The move list. With `onPick`, moves can be clicked: it gets the number of moves played by then. */
function showMoves(names, first, number, { current = names.length, labels = [], onPick = null } = {}) {
  const list = $('moves'), cells = first === 'b' ? [null, ...names.keys()] : [...names.keys()];
  list.innerHTML = '';
  for (let i = 0; i < cells.length; i += 2) {
    const li = document.createElement('li');
    li.append(Object.assign(document.createElement('span'), { textContent: `${number + i / 2}.` }));
    for (const k of [cells[i], cells[i + 1]]) {
      const el = document.createElement(onPick && k != null ? 'button' : 'span');
      el.textContent = k === null ? '…' : k === undefined ? '' : names[k];
      if (labels[k]) el.insertAdjacentHTML('beforeend', `<b class="chip ${labels[k].kind}">${labels[k].mark}</b>`);
      if (onPick && k != null) { el.onclick = () => onPick(k + 1); if (k + 1 === current) el.className = 'current'; }
      li.append(el);
    }
    list.append(li);
  }
  $('copy-game').disabled = !names.length;
  const now = list.querySelector('.current');
  if (now) list.scrollTop = now.offsetTop - list.offsetTop - list.clientHeight / 2;
  else list.scrollTop = onPick ? 0 : list.scrollHeight;
}
