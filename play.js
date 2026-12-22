/* Playing a game: you are White and the engine is Black. */
'use strict';

const play = (() => {
  const TIMES = [0.2, 0.5, 1, 2, 5, 10, 30];   // seconds
  const NO_LIMIT = 9;                          // top of the depth slider: 1 to 8, then no limit
  const PONDER_MS = 60000;                     // longest it thinks during your turn

  const game = createEngine();   // used here only for the rules
  const thinker = new Thinker();
  let played = [];        // moves so far, such as "e2e4"
  let names = [];         // the same moves in chess notation, such as "e4"
  let captured = [];      // what each move captured ('' if nothing)
  let thinking = false, active = false, latest = null, failed = false;

  const unlimited = () => +$('depth').value === NO_LIMIT;

  function draw() {
    if (!active) return;
    board.show({
      pieceAt: game.pieceAt, last: played.at(-1),
      check: game.inCheck() ? game.kingSquare(game.turn()) : '',
    });
    showMoves(names, 'w', 1);
    showPlayers({ name: 'You' }, { name: 'Engine' }, takenBy(captured, 'w'));
    showThinking(latest);
    $('undo').disabled = $('review-this').disabled = !played.length;
    $('status').textContent = statusText();
  }

  function statusText() {
    const status = game.status();
    if (status === 'checkmate') return game.turn() === 'b' ? 'Checkmate. You win!' : 'Checkmate. The engine wins.';
    if (status !== 'playing') return ENDINGS[status];
    if (failed) return 'The engine stopped working. Press Undo and try again.';
    if (thinking) return 'Engine is thinking…';
    return game.inCheck() ? 'You are in check!' : 'Your move.';
  }

  function record(text) {
    const move = game.fromUci(text);
    names.push(game.san(move));
    captured.push(game.describe(move).captured);
    played.push(text);
    game.play(text);
  }

  function askEngine() {
    if (game.status() !== 'playing') { thinker.pause(); return; }
    thinking = true;
    thinker.run({
      type: 'think', start: game.START, moves: played,
      timeMs: TIMES[$('time').value] * 1000, maxDepth: unlimited() ? 64 : +$('depth').value,
    }, {
      onInfo: r => { latest = r; if (active) showThinking(r); },
      onDone: r => { thinking = false; record(r.move); draw(); ponder(r.reply); },
      onFail: () => { thinking = false; failed = true; draw(); },
    });
  }

  /**
   * While you think, study the reply the engine expects from you. If you do play
   * it, the engine remembers what it found and gets further in the same time.
   * With a depth limit this would make it stronger than you asked for, so it waits.
   */
  function ponder(reply) {
    if (!$('ponder').checked || !unlimited() || !reply || document.hidden || game.status() !== 'playing') return;
    thinker.run({ type: 'study', start: game.START, moves: [...played, reply], timeMs: PONDER_MS });
  }

  const player = {
    movesFrom: square => thinking || failed || game.turn() !== 'w' || game.status() !== 'playing' ? []
      : game.legalMoves().map(game.uci).filter(m => m.startsWith(square)),
    onMove(text) { record(text); askEngine(); draw(); },
  };

  function reset() { thinker.kill(); thinking = failed = false; latest = null; }

  $('new').onclick = () => {
    reset();
    played = []; names = []; captured = [];
    game.setFen(game.START);
    draw();
  };

  $('undo').onclick = () => {
    reset();
    // Go back to your previous turn: usually that undoes the engine's move and yours.
    do { game.unmake(); played.pop(); names.pop(); captured.pop(); } while (game.turn() === 'b');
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
    $('ponder').disabled = d !== NO_LIMIT;
    $('ponder-label').title = d === NO_LIMIT ? '' : 'Only when it looks as far as it can';
    try { localStorage.setItem('julien-chess', JSON.stringify({ depth: d, time: $('time').value, ponder: $('ponder').checked })); } catch { /* storage is optional */ }
  }
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem('julien-chess')) || {}; } catch { /* start with the defaults */ }
  $('depth').value = saved.depth ?? NO_LIMIT;
  $('time').value = saved.time ?? 3;
  $('ponder').checked = saved.ponder ?? true;
  $('depth').oninput = $('time').oninput = $('ponder').onchange = () => {
    showSettings();
    if (!thinking && (!unlimited() || !$('ponder').checked)) thinker.pause();
  };
  showSettings();

  // Don't use up the battery while the page is out of sight.
  document.addEventListener('visibilitychange', () => { if (document.hidden && !thinking) thinker.pause(); });

  return {
    enter() { active = true; board.setFlipped(false); board.player = player; draw(); },
    leave() { active = false; if (!thinking) thinker.pause(); },
  };
})();
