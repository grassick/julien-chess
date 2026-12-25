/*
 * Weird moves: the trickster picks a secret joke for the game and sticks with it.
 * At the end, or whenever you ask, you get to guess what it is. You can also choose
 * the joke yourself, and then there is no secret.
 *
 * This only decides which moves fit the joke. The engine (see `jokes` in thinkTricky)
 * makes sure that they do not cost too much.
 */
'use strict';

const WEIRD = true;   // set this to false to turn the whole feature off

const file = square => square.charCodeAt(0) - 97, rank = square => +square[1];
const steps = m => Math.max(Math.abs(file(m.from) - file(m.to)), Math.abs(rank(m.from) - rank(m.to)));
const castles = m => m.piece === 'k' && steps(m) === 2;

/*
 * The engine always plays Black. For each theme:
 *   fits(m, played)  how funny a move is: 0 if it does not fit, or 1 or 2
 *   opening          what to try as its first moves, before anything else (these may only prepare the joke)
 *   always           a joke that is hard to notice unless it tries harder
 */
const THEMES = [
  { name: 'The Floor Is Lava', joke: 'it only wanted to land on dark squares', always: true,
    fits: m => (file(m.to) + rank(m.to)) % 2, opening: [['g7g5', 'f7f6', 'h7h6']] },
  { name: 'Baby Steps', joke: 'every move should go just one square', always: true,
    fits: m => steps(m) === 1, opening: [['f7f6', 'a7a6', 'h7h6', 'b7b6'], ['e8f7', 'a7a6', 'h7h6', 'g7g6']] },
  { name: 'Pawn Parade', joke: 'pawns, pawns, pawns', always: true,
    fits: m => m.piece === 'p', opening: [['h7h5', 'a7a5', 'g7g5', 'b7b5'], ['a7a5', 'h7h5', 'f7f5']] },
  { name: 'Life on the Edge', joke: 'everything heads for the sides of the board',
    fits: m => 'ah'.includes(m.to[0]) && (m.piece === 'p' || m.piece === 'r' ? 1 : 2), opening: [['b8a6', 'g8h6', 'h7h5', 'a7a5'], ['b8a6', 'g8h6']] },
  { name: 'Homesick', joke: 'pieces keep going backward', backAgain: true,
    fits: m => m.piece !== 'p' && rank(m.to) > rank(m.from) && (rank(m.to) === 8 ? 2 : 1), opening: [['b8c6', 'g8f6'], ['c6b8', 'f6g8']] },
  { name: 'One-Piece Show', joke: 'one piece does all the work',
    fits: (m, played) => m.from === star(played), opening: [['b8c6', 'g8f6']] },
  { name: 'The Wandering King', joke: 'the king goes for walks', always: true,
    fits: m => m.piece === 'k' && !castles(m) && rank(m.to) < 8 && (rank(m.to) < rank(m.from) ? 2 : 1), opening: [['e7e5', 'e7e6', 'd7d6', 'f7f6'], ['e8e7', 'e8d7', 'e8f7']] },
  { name: 'Copycat', joke: 'it copies your last move, like a mirror',
    fits: (m, played) => m.text.slice(0, 4) === played.at(-1).slice(0, 4).replace(/\d/g, n => 9 - n), opening: [] },
];

/** Where Black's busiest piece stands now, not counting pawns. */
function star(played) {
  let pieces = {};
  played.forEach((text, i) => {
    const from = text.slice(0, 2), to = text.slice(2, 4), moves = pieces[from] || 0;
    delete pieces[from];
    delete pieces[to];  // captured, if there was one
    if (i % 2 && (moves || rank(from) === 8)) pieces[to] = moves + 1;
  });
  return Object.keys(pieces).sort((a, b) => pieces[b] - pieces[a])[0];
}

/** The legal moves to try for a theme, the funniest first: [{ move, fun, fits }]. `game` has the position after the moves `played`. */
function jokesFor(theme, game, played, random = Math.random) {
  if (game.inCheck() && !theme.always) return [];  // no time for jokes
  const before = played.at(-2) || '', mine = played.filter((_, i) => i % 2);
  const moves = game.legalMoves().map(m => {
    const text = game.uci(m);
    return { text, from: text.slice(0, 2), to: text.slice(2, 4), piece: game.pieceAt(text.slice(0, 2)).toLowerCase() };
  }).filter(m => !mine.includes(m.text) && (theme.backAgain || m.to + m.from !== before.slice(0, 4)));  // going back and forth is not funny
  const start = theme.opening[mine.length] || [];
  return moves.map(m => {
    const fun = Number(theme.fits(m, played));
    return { move: m.text, fits: fun > 0, fun: start.includes(m.text) ? 3 + random() : fun };  // a different start each time
  }).filter(j => j.fun).sort((a, b) => b.fun - a.fun);
}

// How far it goes for each level of daring, in hundredths of a pawn: what a joke may
// cost, what one may cost at the start, and what they may all cost together.
const LEVELS = [null, [15, 40, 150], [25, 70, 300], [40, 100, 450], [60, 150, 700], [100, 250, 1200]];
// If you chose the joke yourself, it need not be hard to notice: then it may cost this many
// times as much, and it goes on until the engine's position is this bad (for each level).
const BOLDER = 2, BOLDER_FLOOR = [null, -150, -200, -250, -350, -450];
const START = 6;    // for how many moves the themes with `always` count as being at the start

function allowanceFor(theme, jokes, played, daring, spent, chosen = false) {
  const [usual, start, total] = LEVELS[daring].map(n => chosen ? n * BOLDER : n), early = jokes[0]?.fun >= 3 || (theme.always && played.length < 2 * START);
  return Math.min(early ? start : usual, total - spent);
}

/** The theme with this name, or a random one if there is none, but not the `last` one again. */
function chooseTheme(name, last, random = Math.random) {
  const choices = THEMES.filter(t => t.name !== last);
  return THEMES.find(t => t.name === name) || choices[Math.floor(random() * choices.length)];
}

const weird = typeof document === 'undefined' ? null : (() => {
  const ENOUGH = 3;    // with fewer moves than this that fit, there is nothing to guess
  const GIVE_UP = '-';
  const box = $('weird'), toggle = $('weird-on'), menu = $('weird-theme');
  let theme = null, last = '';
  let choice = '';     // what the menu said when the theme was chosen: '' for a surprise
  let asked = false;   // whether you want to know before the game is over
  let guess = '';      // the name of a theme, or GIVE_UP
  let isOut = false;   // whether the secret is out
  let notes = [];      // for each of its moves: { fits, cost }
  let offered = [];

  const spent = () => notes.reduce((sum, n) => sum + (n ? n.cost : 0), 0);

  $('weird-setting').hidden = !WEIRD;
  try { toggle.checked = localStorage.getItem('julien-chess-weird') !== 'off'; } catch { /* storage is optional */ }
  menu.append(...THEMES.map(t => new Option(t.name)));
  try { menu.value = localStorage.getItem('julien-chess-weird-theme') || ''; } catch { /* same */ }
  if (menu.selectedIndex < 0) menu.value = '';  // a theme that no longer exists
  toggle.onchange = menu.onchange = () => {
    try {
      localStorage.setItem('julien-chess-weird', toggle.checked ? 'on' : 'off');
      localStorage.setItem('julien-chess-weird-theme', menu.value);
    } catch { /* same */ }
    showSetting();
  };

  function showSetting() {
    const chosen = THEMES.find(t => t.name === menu.value);
    menu.hidden = $('weird-hint').hidden = !toggle.checked;
    $('weird-hint').textContent = (chosen ? `${chosen.joke[0].toUpperCase()}${chosen.joke.slice(1)}.` : 'Picks a secret joke for the whole game. Can you guess it?') +
      (theme && menu.value !== choice ? ' Starts with your next game.' : '');
  }
  showSetting();

  return {
    reset() { theme = null; guess = ''; notes = []; asked = isOut = false; },

    /** What to ask of the engine for its next move, or null for no jokes. */
    plan(game, played, daring) {
      notes.length = Math.min(notes.length, played.length);  // some moves may have been undone
      offered = [];
      if (!WEIRD || !toggle.checked) return null;
      if (!theme || (played.length < 2 && menu.value !== choice)) {  // you can still change it before its first move
        choice = menu.value;
        theme = chooseTheme(choice, last);
        last = theme.name;
      }
      offered = jokesFor(theme, game, played);
      return { moves: offered, allowance: allowanceFor(theme, offered, played, daring, spent(), choice !== ''), floor: choice ? BOLDER_FLOOR[daring] : undefined };
    },

    /** Remember what the engine played as move number `i`. */
    note(i, move, joke) { notes[i] = { fits: offered.some(o => o.move === move && o.fits), cost: joke ? joke.cost : 0 }; },

    /** A mark for move number `i` in the list of moves, once the secret is out. */
    label: i => isOut && notes[i]?.fits ? { kind: 'joke', mark: '☺' } : null,

    /** When the game is over, or when you ask for it: let you guess, then tell. */
    show(over, count, redraw) {
      showSetting();
      const mine = notes.slice(0, count).filter(Boolean), fitting = mine.filter(n => n.fits).length;
      box.hidden = !theme || !mine.length;
      isOut = !box.hidden && (choice !== '' || guess !== '' || (over && fitting < ENOUGH));
      if (box.hidden) return;
      box.innerHTML = '';
      const bold = textContent => Object.assign(document.createElement('b'), { textContent });
      const button = (content, onclick) => {
        const b = document.createElement('button');
        b.append(...content);
        b.onclick = () => { onclick(); redraw(); };
        box.append(b);
      };
      if (!isOut && !over && !asked) { button(['Reveal the secret joke'], () => { asked = true; }); return; }
      if (!isOut) {
        box.append(bold('What do you think its secret joke is?'));
        for (const t of THEMES) button([bold(t.name), ` ${t.joke}`], () => { guess = t.name; });
        button(['Just tell me'], () => { guess = GIVE_UP; });
        if (!over) button(['Not yet, keep playing'], () => { asked = false; });
        return;
      }
      if (guess && guess !== GIVE_UP) box.append(bold(guess === theme.name ? 'You got it!' : `Not ${guess}!`));
      const cost = mine.reduce((sum, n) => sum + n.cost, 0);
      const chance = fitting ? `${fitting} of its ${mine.length} moves fit` : over ? 'None of its moves really fit' : 'None of its moves really fit yet';
      box.append(Object.assign(document.createElement('p'), { textContent:
        `The ${choice ? '' : 'secret '}joke is ${theme.name}: ${theme.joke}. ${chance}${cost >= 10 ? `, and it gave up about ${(cost / 100).toFixed(1)} pawns for it` : ''}.` }));
    },
  };
})();

if (typeof module !== 'undefined') module.exports = { THEMES, chooseTheme, jokesFor, allowanceFor, star };
