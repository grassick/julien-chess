/* The board: shows the game, handles your moves, and asks the engine for its replies. */
'use strict';

const $ = id => document.getElementById(id);
const game = createEngine();   // used here only for the rules; the thinking happens in the worker
const POINTS = { p: 1, n: 3, b: 3, r: 5, q: 9 };
const TIMES = [0.2, 0.5, 1, 2, 5, 10, 30];   // seconds
const NO_LIMIT = 9;                          // top of the depth slider: 1 to 8, then no limit

let played = [];        // moves so far, such as "e2e4"
let names = [];         // the same moves in chess notation, such as "e4"
let captured = [];      // what each move captured ('' if nothing)
let selected = null;    // the square of the piece you picked up
let drag = null;
let thinking = false;

// ----- Drawing the pieces -----

const SHAPES = {
  p: '<circle cx="50" cy="30" r="13"/><path d="M38 44h24l-5 7c1 12 6 18 13 25H30c7-7 12-13 13-25z"/><path d="M24 76h52v11H24z"/>',
  r: '<path d="M27 18h11v8h7v-8h10v8h7v-8h11v20l-8 7H35l-8-7z"/><path d="M36 45h28l4 29H32z"/><path d="M23 74h54v13H23z"/>',
  n: '<path d="M30 76c0-17 19-22 19-35-7 5-12 6-17 12-3 4-8 5-11 1-3-3-2-7 1-11l12-19 2-12 9 7c22-2 34 18 33 57z"/><path d="M24 76h56v11H24z"/><circle class="eye" cx="41" cy="31" r="2.6"/>',
  b: '<circle cx="50" cy="15" r="5.5"/><path d="M50 20c13 9 19 18 19 27 0 8-4 13-9 16H40c-5-3-9-8-9-16 0-9 6-18 19-27z"/><path class="line" d="M50 33v16M42 41h16"/><path d="M39 63h22l3 12H36z"/><path d="M24 75h52v12H24z"/>',
  q: '<path d="M22 33l12 17 5-26 11 24 11-24 5 26 12-17-7 41H29z"/><circle cx="21" cy="28" r="5"/><circle cx="38" cy="19" r="5"/><circle cx="62" cy="19" r="5"/><circle cx="79" cy="28" r="5"/><path d="M25 74h50v13H25z"/>',
  k: '<path d="M46 9h8v7h7v8h-7v10h-8V24h-7v-8h7z"/><path d="M50 32c6-6 15-8 22-5 10 5 11 17 4 26L68 72H32L24 53c-7-9-6-21 4-26 7-3 16-1 22 5z"/><path class="line" d="M50 36v30"/><path d="M25 72h50v15H25z"/>',
};
const PIECE_NAMES = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };

function pieceSvg(letter) {
  const white = letter === letter.toUpperCase();
  const [fill, edge] = white ? ['#fff', '#20292d'] : ['#2a3337', '#0e1315'];
  const detail = white ? edge : '#d9e0e2';
  const shape = SHAPES[letter.toLowerCase()]
    .replace('class="eye"', `fill="${detail}" stroke="none"`)
    .replace('class="line"', `fill="none" stroke="${detail}"`);
  return `<svg class="piece" viewBox="0 0 100 100" fill="${fill}" stroke="${edge}" stroke-width="3.5" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">${shape}</svg>`;
}

// ----- Drawing the board -----

const squares = {};
for (let rank = 8; rank >= 1; rank--)
  for (let f = 0; f < 8; f++) {
    const name = 'abcdefgh'[f] + rank, el = document.createElement('div');
    el.dataset.square = name;
    el.tabIndex = 0;
    el.setAttribute('role', 'gridcell');
    squares[name] = el;
    $('board').append(el);
  }

const yourTurn = () => !thinking && game.turn() === 'w' && game.status() === 'playing';
const movesFrom = square => game.legalMoves().map(m => ({ ...game.describe(m), text: game.uci(m) })).filter(m => m.from === square);

function draw() {
  const last = played.at(-1) || '', targets = selected ? movesFrom(selected).map(m => m.to) : [];
  const checked = game.inCheck() ? game.kingSquare(game.turn()) : '';
  for (const [name, el] of Object.entries(squares)) {
    const piece = game.pieceAt(name), has = piece !== '.';
    const dark = (name.charCodeAt(0) + +name[1]) % 2 === 0;
    el.className = 'sq';
    const mark = (cls, on) => el.classList.toggle(cls, on);
    mark('dark', dark);
    mark('last', last.slice(0, 2) === name || last.slice(2, 4) === name);
    mark('selected', selected === name);
    mark('target', targets.includes(name));
    mark('occupied', has);
    mark('check', checked === name);
    mark('mine', has && piece === piece.toUpperCase());
    el.innerHTML = (has ? pieceSvg(piece) : '') +
      (name[0] === 'a' ? `<i class="rank">${name[1]}</i>` : '') + (name[1] === '1' ? `<i class="file">${name[0]}</i>` : '');
    const color = piece === piece.toUpperCase() ? 'white' : 'black';
    el.setAttribute('aria-label', name + (has ? `, ${color} ${PIECE_NAMES[piece.toLowerCase()]}` : ', empty'));
  }

  $('moves').innerHTML = '';
  for (let i = 0; i < names.length; i += 2) {
    const li = document.createElement('li');
    for (const text of [`${i / 2 + 1}.`, names[i], names[i + 1] || '']) li.append(Object.assign(document.createElement('span'), { textContent: text }));
    $('moves').append(li);
  }
  $('moves').scrollTop = $('moves').scrollHeight;

  const taken = [captured.filter((_, i) => i % 2 === 0), captured.filter((_, i) => i % 2 === 1)].map(l => l.filter(Boolean));
  const total = taken.map(l => l.reduce((sum, p) => sum + POINTS[p.toLowerCase()], 0));
  ['taken-by-white', 'taken-by-black'].forEach((id, i) => {
    taken[i].sort((a, b) => POINTS[a.toLowerCase()] - POINTS[b.toLowerCase()]);
    $(id).innerHTML = taken[i].map(p => pieceSvg(p).replace('class="piece" ', '')).join('') +
      (total[i] ? `<b>${total[i]} point${total[i] === 1 ? '' : 's'}</b>` : '');
  });
  $('undo').disabled = !played.length;
  $('status').textContent = statusText();
}

function statusText() {
  switch (game.status()) {
    case 'checkmate': return game.turn() === 'b' ? 'Checkmate. You win!' : 'Checkmate. The engine wins.';
    case 'stalemate': return 'Draw: stalemate, no legal moves.';
    case 'insufficient': return 'Draw: not enough pieces to checkmate.';
    case 'repetition': return 'Draw: the same position came up three times.';
    case 'fifty': return 'Draw: 50 moves without a capture or pawn move.';
  }
  if (thinking) return 'Engine is thinking…';
  return game.inCheck() ? 'You are in check!' : 'Your move.';
}

// ----- Playing moves -----

function playMove(text) {
  const move = game.fromUci(text);
  names.push(game.san(move));
  captured.push(game.describe(move).captured);
  played.push(text);
  game.play(text);
  selected = null;
}

async function tryMove(from, to) {
  const options = movesFrom(from).filter(m => m.to === to);
  if (!options.length) return false;
  let text = options[0].text;
  if (options.length > 1) {
    const choice = await choosePromotion();
    if (!choice || !yourTurn()) { selected = null; draw(); return true; }
    text = from + to + choice;
  }
  playMove(text);
  askEngine();
  draw();
  return true;
}

function choosePromotion() {
  const box = $('promotion');
  box.innerHTML = '';
  box.returnValue = '';
  for (const p of 'qrbn') {
    const b = document.createElement('button');
    b.innerHTML = pieceSvg(p.toUpperCase());
    b.setAttribute('aria-label', PIECE_NAMES[p]);
    b.onclick = () => box.close(p);
    box.append(b);
  }
  box.showModal();
  return new Promise(done => box.addEventListener('close', () => done(box.returnValue), { once: true }));
}

function clickSquare(name) {
  if (!yourTurn()) return;
  if (selected && selected !== name && movesFrom(selected).some(m => m.to === name)) { tryMove(selected, name); return; }
  const mine = squares[name].classList.contains('mine');
  selected = mine && selected !== name ? name : null;
  draw();
}

// Works for mouse and touch: a press that moves is a drag, otherwise it is a click.
const squareAt = e => document.elementFromPoint(e.clientX, e.clientY)?.closest('.sq');

$('board').addEventListener('pointerdown', e => {
  const el = e.target.closest('.sq');
  if (!el || e.button || drag) return;
  drag = { from: el.dataset.square, x: e.clientX, y: e.clientY, ghost: null, canDrag: yourTurn() && el.classList.contains('mine') };
});

addEventListener('pointermove', e => {
  if (!drag || !drag.canDrag) return;
  if (!drag.ghost) {
    if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5) return;
    selected = drag.from;
    draw();
    const el = squares[drag.from];
    drag.ghost = el.querySelector('.piece').cloneNode(true);
    drag.ghost.classList.add('dragging');
    drag.size = el.offsetWidth;
    drag.ghost.style.width = drag.ghost.style.height = drag.size + 'px';
    document.body.append(drag.ghost);
    el.classList.add('lifted');
  }
  drag.ghost.style.left = e.clientX - drag.size / 2 + 'px';
  drag.ghost.style.top = e.clientY - drag.size / 2 + 'px';
  document.querySelector('.hover')?.classList.remove('hover');
  const over = squareAt(e);
  if (over?.classList.contains('target')) over.classList.add('hover');
});

function endDrag(e, cancelled) {
  if (!drag) return;
  const { from, ghost } = drag;
  drag = null;
  const name = squareAt(e)?.dataset.square;
  if (!ghost) { if (!cancelled && name === from) clickSquare(from); return; }
  ghost.remove();
  selected = null;
  if (cancelled || !name || !yourTurn()) { draw(); return; }
  tryMove(from, name).then(ok => { if (!ok) draw(); });
}
addEventListener('pointerup', e => endDrag(e, false));
addEventListener('pointercancel', e => endDrag(e, true));

$('board').addEventListener('keydown', e => {
  const name = e.target.dataset.square;
  if (!name) return;
  const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
  if (step) squares[String.fromCharCode(name.charCodeAt(0) + step[0]) + (+name[1] + step[1])]?.focus();
  else if (e.key === 'Enter' || e.key === ' ') clickSquare(name);
  else return;
  e.preventDefault();
});

// ----- The engine, running in the background -----

// The worker is built from createEngine's own source code, so the page also
// works when opened straight from a folder, without a web server.
function workerMain() {
  const engine = createEngine();
  onmessage = ({ data }) => {
    engine.setFen(engine.START);
    for (const m of data.moves) engine.play(m);
    const best = engine.think({ timeMs: data.timeMs, maxDepth: data.maxDepth, onProgress: r => postMessage({ progress: r }) });
    postMessage({ done: best });
  };
}
const workerUrl = URL.createObjectURL(new Blob([`${createEngine}\n(${workerMain})();`], { type: 'text/javascript' }));
let worker = null;

function askEngine() {
  if (game.status() !== 'playing') return;
  thinking = true;
  if (!worker) {
    worker = new Worker(workerUrl);
    worker.onmessage = ({ data }) => {
      showThinking(data.progress || data.done);
      if (!data.done) return;
      thinking = false;
      playMove(data.done.move);
      draw();
    };
    worker.onerror = () => { stopEngine(); draw(); $('status').textContent = 'The engine stopped working. Press Undo and try again.'; };
  }
  const depth = +$('depth').value;
  worker.postMessage({ moves: played, timeMs: TIMES[$('time').value] * 1000, maxDepth: depth === NO_LIMIT ? 64 : depth });
}

function stopEngine() {
  worker?.terminate();
  worker = null;
  thinking = false;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function showThinking(r) {
  const pawns = r.score / 100;
  $('score').textContent = r.mate ? `${r.mate > 0 ? 'White' : 'Black'} mates in ${Math.abs(r.mate)}`
    : Math.abs(pawns) < 0.3 ? 'About equal' : `${pawns > 0 ? 'White' : 'Black'} is ahead by ${Math.abs(pawns).toFixed(1)}`;
  $('looked').textContent = `${plural(r.depth, 'turn')} (up to ${r.deepest})`;
  $('nodes').textContent = r.nodes.toLocaleString();
  $('line').textContent = r.line.slice(0, 6).join(' ');
  $('bar-white').style.height = (r.mate ? (r.mate > 0 ? 100 : 0) : 100 / (1 + Math.exp(-pawns / 2.5))) + '%';
}

function clearThinking() {
  for (const id of ['score', 'looked', 'nodes', 'line']) $(id).textContent = '–';
  $('bar-white').style.height = '50%';
}

// ----- Buttons and settings -----

$('new').onclick = () => {
  stopEngine();
  played = []; names = []; captured = []; selected = null;
  game.setFen(game.START);
  clearThinking();
  draw();
};

$('undo').onclick = () => {
  stopEngine();
  // Go back to your previous turn: usually that undoes the engine's move and yours.
  do { game.unmake(); played.pop(); names.pop(); captured.pop(); } while (game.turn() === 'b');
  selected = null;
  clearThinking();
  draw();
};

function showSettings() {
  const d = +$('depth').value, t = TIMES[$('time').value];
  $('depth-text').textContent = d === NO_LIMIT ? 'as far as it can' : plural(d, 'turn');
  $('time-text').textContent = plural(t, 'second');
  try { localStorage.setItem('julien-chess', JSON.stringify({ depth: d, time: $('time').value })); } catch { /* storage is optional */ }
}
let saved = {};
try { saved = JSON.parse(localStorage.getItem('julien-chess')) || {}; } catch { /* start with the defaults */ }
$('depth').value = saved.depth ?? NO_LIMIT;
$('time').value = saved.time ?? 3;
$('depth').oninput = $('time').oninput = showSettings;

showSettings();
draw();
