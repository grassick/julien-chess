/* Playing a game: you are White and the engine is Black. */
'use strict';

const play = (() => {
  const TIMES = [0.2, 0.5, 1, 2, 5, 10, 30];   // seconds
  const NO_LIMIT = 9;                          // top of the depth slider: 1 to 8, then no limit
  const PREMOVE_MS = 250;                      // you see the engine's move for this long before your pre-move
  const PONDER_MS = 60000;                     // longest it thinks during your turn
  // How far the trickster goes, in hundredths of a pawn: what giving up a piece
  // may cost, what all tricks in a game may cost together, and the worst
  // position it accepts for one.
  const DARING = [null,
    { name: 'careful', allowance: 30, total: 100, floor: -50 },
    { name: 'playful', allowance: 60, total: 200, floor: -80 },
    { name: 'bold', allowance: 100, total: 350, floor: -120 },
    { name: 'reckless', allowance: 160, total: 600, floor: -180 },
    { name: 'crazy', allowance: 250, total: 1000, floor: -300 },
  ];

  const game = createEngine();   // used here only for the rules
  const thinker = new Thinker();
  let played = [];        // moves so far, such as "e2e4"
  let names = [];         // the same moves in chess notation, such as "e4"
  let captured = [];      // what each move captured ('' if nothing)
  let tricks = [];        // for each move, the trick it was (or null)
  let premove = '';       // the move you chose while the engine was thinking
  let thinking = false, active = false, latest = null, failed = false, resigned = false;

  const tricky = () => document.querySelector('[name=style]:checked').value === 'trickster';
  const unlimited = () => tricky() || +$('depth').value === NO_LIMIT;

  const isOver = () => resigned || game.status() !== 'playing';

  function draw(keep = false) {
    if (!active) return;
    board.show({
      pieceAt: game.pieceAt, last: played.at(-1), premove,
      check: game.inCheck() ? game.kingSquare(game.turn()) : '',
    }, keep);
    const over = isOver();
    document.body.classList.toggle('secret', tricky() && !over);
    weird.show(over, played.length, () => draw());
    showMoves(names, 'w', 1, { labels: tricks.map((t, i) => over && t ? { kind: 'trick', mark: '!?' } : weird.label(i)) });
    showTricks(over);
    showPlayers({ name: 'You' }, { name: 'Engine' }, takenBy(captured, 'w'));
    showThinking(latest);
    $('undo').disabled = $('review-this').disabled = !played.length;
    $('resign').disabled = over || !played.length;
    $('status').textContent = statusText();
  }

  function statusText() {
    const status = game.status();
    if (status === 'checkmate') return game.turn() === 'b' ? 'Checkmate. You win!' : 'Checkmate. The engine wins.';
    if (status !== 'playing') return ENDINGS[status];
    if (resigned) return 'You resigned. The engine wins.';
    if (failed) return 'The engine stopped working. Press Undo and try again.';
    if (thinking) return premove ? 'Engine is thinking… Your pre-move is ready.' : 'Engine is thinking…';
    return game.inCheck() ? 'You are in check!' : 'Your move.';
  }

  /** Once the game is over, own up to the tricks. */
  function showTricks(over) {
    const box = $('tricks'), list = document.createElement('ul');
    box.hidden = !over || !(tricky() || tricks.some(Boolean));
    if (box.hidden) return;
    tricks.forEach((t, i) => {
      if (!t) return;
      const cost = t.instead === names[i] ? 'It was also the best move!'
        : t.cost < 10 ? `It was just as good as ${t.instead}.` : `It cost about ${(t.cost / 100).toFixed(1)} pawns compared with ${t.instead}.`;
      const how = t.offers ? `offered a ${PIECE_NAMES[t.offers.toLowerCase()]}`
        : t.looks >= 900 ? 'looked like a disaster' : `looked like a mistake worth about ${(t.looks / 100).toFixed(1)} pawns`;
      const text = `${(i >> 1) + 1}… ${names[i]} ${how}. ${cost}`;
      list.append(Object.assign(document.createElement('li'), { textContent: text }));
    });
    box.innerHTML = `<b>${list.children.length ? 'Its tricks this game' : 'It found no good tricks this game.'}</b>`;
    if (list.children.length) box.append(list);
  }

  function record(text, trick = null) {
    const move = game.fromUci(text);
    names.push(game.san(move));
    captured.push(game.describe(move).captured);
    played.push(text);
    tricks.push(trick);
    game.play(text);
  }

  function askEngine() {
    if (game.status() !== 'playing') { thinker.pause(); return; }
    thinking = true;
    const { allowance, total, floor } = DARING[$('daring').value], spent = tricks.reduce((sum, t) => sum + (t ? t.cost : 0), 0);
    thinker.run({
      type: 'think', start: game.START, moves: played,
      timeMs: TIMES[$('time').value] * 1000, maxDepth: unlimited() ? 64 : +$('depth').value,
      tricky: tricky() ? { allowance: Math.min(allowance, total - spent), floor, jokes: weird.plan(game, played, $('daring').value) } : null,
    }, {
      onInfo: r => { latest = r; if (active) showThinking(r); },
      onDone: r => { thinking = false; weird.note(played.length, r.move, r.joke); record(r.move, r.trick); afterEngine(); ponder(r.reply); },
      onFail: () => { thinking = false; failed = true; draw(); },
    });
  }

  /** Show the engine's move, and then play your pre-move if it is possible now. */
  function afterEngine() {
    if (!game.fromUci(premove)) premove = '';
    draw(true);
    if (premove) setTimeout(playPremove, PREMOVE_MS);
  }

  function playPremove() {
    if (premove && !thinking && !isOver() && game.fromUci(premove)) player.onMove(premove);
  }

  /**
   * While you think, study the reply the engine expects from you. If you do play
   * it, the engine remembers what it found and gets further in the same time.
   * With a depth limit this would make it stronger than you asked for, so it waits.
   */
  function ponder(reply) {
    if (!$('ponder').checked || !unlimited() || !reply || document.hidden || isOver()) return;
    thinker.run({ type: 'study', start: game.START, moves: [...played, reply], timeMs: PONDER_MS });
  }

  const player = {
    movesFrom: square => failed || isOver() ? []
      : thinking ? premovesFrom(game.pieceAt, square, game.getFen().split(' ')[2])
        : game.legalMoves().map(game.uci).filter(m => m.startsWith(square)),
    onMove(text) {
      if (thinking) premove = text;
      else { premove = ''; record(text); askEngine(); }
      draw();
    },
    onClear() {
      if (!premove) return false;
      premove = '';
      draw();
      return true;
    },
  };

  function reset() { thinker.kill(); thinking = failed = false; latest = null; premove = ''; }

  $('new').onclick = () => {
    reset();
    resigned = false;
    played = []; names = []; captured = []; tricks = [];
    weird.reset();
    game.setFen(game.START);
    draw();
  };

  $('resign').onclick = () => { reset(); resigned = true; draw(); };

  $('undo').onclick = () => {
    reset();
    const wasResigned = resigned;
    resigned = false;
    if (wasResigned && game.turn() === 'w') { draw(); return; }  // changed your mind: just play on
    // Go back to your previous turn: usually that undoes the engine's move and yours.
    do { game.unmake(); played.pop(); names.pop(); captured.pop(); tricks.pop(); } while (game.turn() === 'b');
    draw();
  };

  $('review-this').onclick = () => {
    const moves = [...played];
    go('review');
    review.load({ start: game.START, moves, white: 'You', black: 'Engine', problem: '' });
  };

  // ----- Settings -----

  function showSettings() {
    const d = +$('depth').value, t = TIMES[$('time').value];
    $('depth-text').textContent = d === NO_LIMIT ? 'as far as it can' : plural(d, 'turn');
    $('time-text').textContent = plural(t, 'second');
    $('daring-text').textContent = DARING[$('daring').value].name;
    document.body.classList.toggle('trickster', tricky());
    document.body.classList.toggle('show-bar', $('show-bar').checked);
    $('ponder').disabled = !unlimited();
    $('ponder-label').title = unlimited() ? '' : 'Only when it looks as far as it can';
    try { localStorage.setItem('julien-chess', JSON.stringify({
        depth: d, time: $('time').value, ponder: $('ponder').checked, style: tricky() ? 'trickster' : 'normal', daring: $('daring').value, bar: $('show-bar').checked,
      })); } catch { /* storage is optional */ }
  }
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem('julien-chess')) || {}; } catch { /* start with the defaults */ }
  $('depth').value = saved.depth ?? NO_LIMIT;
  $('time').value = saved.time ?? 3;
  $('ponder').checked = saved.ponder ?? true;
  $('daring').value = saved.daring ?? 3;
  $('show-bar').checked = saved.bar ?? false;
  for (const b of document.querySelectorAll('[name=style]')) { b.checked = b.value === (saved.style ?? 'normal'); b.onchange = () => { settingsChanged(); draw(); }; }
  function settingsChanged() {
    showSettings();
    if (!thinking && (!unlimited() || !$('ponder').checked)) thinker.pause();
  }
  $('depth').oninput = $('time').oninput = $('daring').oninput = $('ponder').onchange = $('show-bar').onchange = settingsChanged;
  showSettings();

  // Don't use up the battery while the page is out of sight.
  document.addEventListener('visibilitychange', () => { if (document.hidden && !thinking) thinker.pause(); });

  return {
    enter() { active = true; board.setFlipped(false); board.player = player; draw(); },
    leave() { active = false; premove = ''; if (!thinking) thinker.pause(); },
    pgn() {
      const now = new Date(), date = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(n => String(n).padStart(2, '0')).join('.');
      return writeGame({ start: game.START, names, white: 'You', black: 'Engine', result: resigned ? '0-1' : resultOf(game), date }, game.START);
    },
  };
})();
