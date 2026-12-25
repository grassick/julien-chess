/* Reviewing: a game from chess.com, a pasted one, a position you set up, or moves for both sides. */
'use strict';

const review = (() => {
  const rules = createEngine();
  const analyst = new Thinker();       // looks at the position on the board
  const STUDY_MS = 20000;
  // How much winning chance (in %) a move has to throw away to get each label.
  const LABELS = [
    { kind: 'blunder', mark: '??', loss: 15, text: 'a blunder' },
    { kind: 'mistake', mark: '?', loss: 10, text: 'a mistake' },
    { kind: 'inaccuracy', mark: '?!', loss: 5, text: 'inaccurate' },
  ];

  let active = false, flipped = false, source = 'moves';
  let game = null;         // { start, moves, names, taken, white, black, infos, theirAccuracy }
  let side = null;         // trying something else: { at, moves, names, taken }
  let cursor = 0;          // how many moves of the current line are on the board
  let live = null;         // the analyst's latest thoughts about this position
  let checkers = [];       // the workers going through the whole game
  let setup = null;        // { pieces: { e1: 'K', ... }, tool: 'P' | 'erase' | null } while setting up

  // ----- The game and the line being shown -----

  const line = () => side ? { moves: [...game.moves.slice(0, side.at), ...side.moves], names: [...game.names.slice(0, side.at), ...side.names], taken: [...game.taken.slice(0, side.at), ...side.taken] } : game;
  const firstTurn = () => game.start.split(' ')[1];
  const firstNumber = () => +game.start.split(' ')[5] || 1;
  /** Who plays move number `i` of the line (0 is the first). */
  const mover = i => (firstTurn() === 'w') === (i % 2 === 0) ? 'w' : 'b';
  const moveName = (i, name) => {
    const n = firstNumber() + ((i + (firstTurn() === 'b' ? 1 : 0)) >> 1);
    return `${n}${mover(i) === 'w' ? '.' : '…'} ${name}`;
  };

  function putOnBoard() {
    rules.setFen(game.start);
    for (const m of line().moves.slice(0, cursor)) rules.play(m);
  }

  function load({ start, moves, white, black, problem, theirAccuracy = null, asBlack = false }) {
    stopChecking();
    flipped = asBlack;
    game = { start, moves: [], names: [], taken: [], white, black, infos: [], theirAccuracy };
    side = null; setup = null;
    rules.setFen(start);
    for (const m of moves) append(game, m);
    cursor = 0;
    $('review-error').textContent = problem;
    openForm('');
    update();
    if (moves.length) checkGame();
  }

  function append(list, text) {
    const m = rules.fromUci(text);
    list.moves.push(text); list.names.push(rules.san(m)); list.taken.push(rules.describe(m).captured);
    rules.play(text);
  }

  function goTo(n) {
    const max = line().moves.length;
    n = Math.max(0, Math.min(n, max));
    if (side && n <= side.at) side = null;  // back in the real game
    if (n === cursor && live) return;
    cursor = n;
    update();
  }

  const player = {
    movesFrom: square => rules.status() !== 'playing' ? [] : rules.legalMoves().map(rules.uci).filter(m => m.startsWith(square)),
    onMove(text) {
      if (line().moves[cursor] === text) { goTo(cursor + 1); return; }
      if (!side && cursor === game.moves.length) append(game, text);
      else {
        // A different move than in the game: keep the game and try this beside it.
        if (!side) side = { at: cursor, moves: [], names: [], taken: [] };
        const keep = cursor - side.at;
        side.moves.length = side.names.length = side.taken.length = keep;
        append(side, text);
      }
      cursor++;
      update();
    },
  };

  // ----- Showing it -----

  /** Show the position under the cursor, and have the engine study it. */
  function update() {
    if (!active) return;
    putOnBoard();
    live = null;
    draw();
    if (rules.status() !== 'playing') { analyst.pause(); return; }
    analyst.run({ type: 'study', start: game.start, moves: line().moves.slice(0, cursor), timeMs: STUDY_MS }, {
      onInfo: r => {
        live = r;
        // After a full check, only a deeper look replaces the thoughts on screen.
        const known = !side && game.infos[cursor];
        if (!known || r.depth >= known.depth) showThoughts();
      },
    });
  }

  /** What we know about the position: from checking the game, or from right now. */
  function thoughts() {
    const known = !side && game.infos[cursor];
    return known && (!live || known.depth > live.depth) ? known : live;
  }

  function showThoughts() { showThinking(thoughts()); }

  /** Judge move `i` of the game, once the positions before and after it are both checked. */
  function judge(i) {
    const before = game.infos[i], after = game.infos[i + 1];
    if (!before || !after) return null;
    const sign = mover(i) === 'w' ? 1 : -1, loss = (whiteChance(before) - whiteChance(after)) * sign;
    const best = before.move === game.moves[i];
    const label = best ? null : LABELS.find(l => loss >= l.loss);
    return { best, loss, label, better: before.line[0], betterMove: before.move };
  }

  function verdictText() {
    const status = rules.status();
    if (status === 'checkmate') return `Checkmate. ${rules.turn() === 'w' ? 'Black' : 'White'} wins.`;
    if (status !== 'playing') return ENDINGS[status];
    if (!cursor) return `${rules.turn() === 'w' ? 'White' : 'Black'} to move.`;
    const name = moveName(cursor - 1, line().names[cursor - 1]), verdict = side ? null : judge(cursor - 1);
    if (side) return `${name} (your idea, not in the game)`;
    if (!verdict) return name;
    if (verdict.best) return `${name} is the best move.`;
    if (!verdict.label) return `${name} is fine. The engine likes ${verdict.better} a little more.`;
    return `${name} is ${verdict.label.text}. Better was ${verdict.better}.`;
  }

  function draw() {
    if (!active) return;
    board.setFlipped(flipped);
    if (setup) { drawSetup(); return; }
    const now = line(), last = now.moves[cursor - 1], verdict = !side && cursor ? judge(cursor - 1) : null;
    board.player = player;
    board.show({
      pieceAt: rules.pieceAt, last,
      check: rules.inCheck() ? rules.kingSquare(rules.turn()) : '',
      arrow: verdict?.label ? verdict.betterMove : '',
      badge: verdict?.label ? { square: last.slice(2, 4), kind: verdict.label.kind, text: verdict.label.mark } : null,
    });
    showPlayers({ name: game.white || 'White' }, { name: game.black || 'Black' }, takenBy(now.taken.slice(0, cursor), firstTurn()));
    const labels = game.moves.map((_, i) => judge(i)?.label);
    showMoves(game.names, firstTurn(), firstNumber(), { current: side ? side.at : cursor, labels, onPick: goTo });
    drawSideLine();
    showThoughts();
    $('verdict').textContent = verdictText();
    $('verdict').dataset.kind = verdict?.label?.kind || '';
    $('first').disabled = $('back').disabled = !cursor;
    $('last').disabled = $('forward').disabled = cursor >= now.moves.length;
    drawReview();
  }

  function drawSideLine() {
    const box = $('side-line');
    box.hidden = !side;
    if (!side) return;
    box.innerHTML = '<b>Your idea:</b> ';
    side.names.forEach((name, j) => {
      const i = side.at + j, b = document.createElement('button');
      b.textContent = j === 0 || mover(i) === 'w' ? moveName(i, name) : name;
      b.className = cursor === i + 1 ? 'current' : '';
      b.onclick = () => goTo(i + 1);
      box.append(b);
    });
    const back = document.createElement('button');
    back.textContent = 'Back to the game';
    back.className = 'leave';
    back.onclick = () => { cursor = side.at; side = null; update(); };
    box.append(back);
  }

  // ----- Checking the whole game for mistakes -----

  function stopChecking() {
    checkers.forEach(c => c.kill());
    checkers = [];
  }

  function checkGame() {
    stopChecking();
    const mine = game, timeMs = +$('review-speed').value, total = mine.moves.length + 1;
    mine.infos = []; mine.checked = 0; mine.checking = total;
    rules.setFen(mine.start);
    mine.moves.forEach(m => rules.play(m));
    // The final position may already be decided.
    const end = rules.status();
    if (end !== 'playing') {
      const mate = end === 'checkmate' ? (rules.turn() === 'w' ? -1 : 1) : 0;
      mine.infos[total - 1] = { score: 0, mate, over: true, depth: 0, deepest: 0, nodes: 0, line: [], move: '' };
      mine.checked++;
    }
    putOnBoard();
    // Go through the game backwards, in stretches of neighboring moves. A worker
    // then remembers what happened later when it judges the move before.
    const jobs = end === 'playing' ? total : total - 1, STRETCH = 12, stretches = [];
    for (let to = jobs; to > 0; to -= STRETCH) stretches.push(Array.from({ length: Math.min(STRETCH, to) }, (_, k) => to - 1 - k));
    const giveWork = worker => {
      if (game !== mine) return;
      if (!worker.todo?.length) worker.todo = stretches.shift();
      if (!worker.todo) return;
      const i = worker.todo.shift();
      worker.run({ type: 'think', start: mine.start, moves: mine.moves.slice(0, i), timeMs, maxDepth: 64 }, {
        onDone: info => {
          mine.infos[i] = info;
          mine.checked++;
          if (mine.checked === total) { mine.checking = 0; stopChecking(); draw(); }
          else { if (active && !setup) drawProgress(); giveWork(worker); }
        },
        onFail: () => { stopChecking(); mine.checking = 0; $('review-error').textContent = 'The engine stopped working. Please try again.'; draw(); },
      });
    };
    // Several workers share the job, but leave some of the computer free.
    const workers = Math.max(1, Math.min(6, (navigator.hardwareConcurrency || 2) >> 1));
    checkers = Array.from({ length: Math.min(workers, jobs) }, () => new Thinker());
    checkers.forEach(giveWork);
    draw();
  }

  function drawProgress() {
    $('review-progress').value = game.checked / game.checking;
    $('run-review').textContent = `Checking… ${Math.round(100 * game.checked / game.checking)}%`;
  }

  function drawReview() {
    const busy = !!game.checking, done = !busy && game.infos.length > 0;
    $('review-start').hidden = !game.moves.length;
    $('review-progress').hidden = !busy;
    $('run-review').disabled = $('review-speed').disabled = busy;
    if (busy) drawProgress();
    else $('run-review').textContent = done ? 'Check again' : 'Find the mistakes';
    $('graph').hidden = $('summary').hidden = !done;
    if (!done) return;
    drawGraph();
    const verdicts = game.moves.map((_, i) => [mover(i), judge(i)?.label?.kind]);
    const count = (color, kind) => verdicts.filter(([c, k]) => c === color && k === kind).length;
    // Only the moves that were checked: more can have been added at the end since.
    const checked = game.infos.slice(0, -1).map((_, i) => judge(i));
    const accuracy = gameAccuracy(game.infos.map(whiteChance), checked.map(v => v.best ? 0 : v.loss), firstTurn());
    const percent = a => a === null ? '–' : `${Math.round(a)}%`;
    $('summary').innerHTML = '<tr><td></td><th scope="col">White</th><th scope="col">Black</th></tr>' +
      `<tr class="accuracy"><th scope="row">Accuracy</th><td>${percent(accuracy.w)}</td><td>${percent(accuracy.b)}</td></tr>` +
      (game.theirAccuracy ? `<tr class="theirs"><th scope="row">Chess.com says</th><td>${percent(game.theirAccuracy.w)}</td><td>${percent(game.theirAccuracy.b)}</td></tr>` : '') +
      [['Inaccurate', 'inaccuracy', '?!'], ['Mistakes', 'mistake', '?'], ['Blunders', 'blunder', '??']].map(([title, kind, mark]) =>
        `<tr><th scope="row"><b class="chip ${kind}">${mark}</b> ${title}</th><td>${count('w', kind)}</td><td>${count('b', kind)}</td></tr>`).join('');
  }

  // White's chances after every move. Click or drag along it to jump around the game.
  function drawGraph() {
    const W = 300, H = 90, n = game.infos.length - 1;
    const x = i => n ? i / n * W : 0, y = info => H - whiteChance(info) / 100 * H;
    const known = game.infos.map((info, i) => [i, info]).filter(([, info]) => info);
    const points = known.map(([i, info]) => `${x(i).toFixed(1)} ${y(info).toFixed(1)}`);
    const dots = game.moves.map((_, i) => [i + 1, judge(i)?.label]).filter(([, l]) => l && l.kind !== 'inaccuracy');
    const at = side ? side.at : cursor;
    $('graph').innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="White's chances after every move">
      <rect class="black-area" width="${W}" height="${H}"/>
      <path class="white-area" d="M0 ${H}L${points.join('L')}L${W} ${H}z"/>
      <line class="middle" x1="0" x2="${W}" y1="${H / 2}" y2="${H / 2}"/>
      <path class="curve" d="M${points.join('L')}"/>
      <line class="now" x1="${x(at)}" x2="${x(at)}" y1="0" y2="${H}"/></svg>` +
      dots.map(([i, l]) => `<i class="dot ${l.kind}" style="left:${x(i) / W * 100}%;top:${y(game.infos[i]) / H * 100}%"></i>`).join('') +
      '<span class="end top">White winning</span><span class="end bottom">Black winning</span><div class="tip" hidden></div>';
  }

  const graphIndex = e => {
    const box = $('graph').getBoundingClientRect(), n = game.infos.length - 1;
    return Math.max(0, Math.min(n, Math.round((e.clientX - box.left) / box.width * n)));
  };
  $('graph').addEventListener('pointermove', e => {
    const i = graphIndex(e), info = game.infos[i], tip = $('graph').querySelector('.tip');
    if (!info) return;
    const label = i ? judge(i - 1)?.label : null;
    tip.textContent = `${i ? moveName(i - 1, game.names[i - 1]) + (label?.mark || '') : 'Start'}: ${info.over ? 'game over' : scoreText(info)}`;
    tip.hidden = false;
    tip.style.left = Math.max(22, Math.min(78, i / (game.infos.length - 1 || 1) * 100)) + '%';
  });
  $('graph').addEventListener('pointerleave', () => { const tip = $('graph').querySelector('.tip'); if (tip) tip.hidden = true; });
  $('graph').addEventListener('click', e => { side = null; cursor = graphIndex(e); update(); });

  // ----- Setting up a position -----

  const TOOLS = ['K', 'Q', 'R', 'B', 'N', 'P', 'k', 'q', 'r', 'b', 'n', 'p'];
  $('palette').innerHTML = TOOLS.map(t => `<button type="button" data-tool="${t}" aria-label="${isWhite(t) ? 'white' : 'black'} ${PIECE_NAMES[t.toLowerCase()]}">${pieceSvg(t)}</button>`).join('') +
    '<button type="button" data-tool="erase">Erase</button>';

  function startSetup(fen) {
    rules.setFen(fen);
    setup = { pieces: {}, tool: null };
    for (const name of Object.keys(board.squares)) if (rules.pieceAt(name) !== '.') setup.pieces[name] = rules.pieceAt(name);
    const [, turn, rights] = fen.split(' '), form = $('setup-form').elements;
    form.turn.value = turn;
    for (const box of form.castle) box.checked = rights.includes(box.value);
    analyst.pause();
    draw();
  }

  function drawSetup() {
    board.player = {
      free: true,
      onTap(name) {
        const { tool, pieces } = setup;
        if (!tool) return;
        if (tool === 'erase' || pieces[name] === tool) delete pieces[name];
        else pieces[name] = tool;
        draw();
      },
      onDrop(from, to) {
        const piece = setup.pieces[from];
        delete setup.pieces[from];
        if (to) setup.pieces[to] = piece;
        draw();
      },
    };
    board.show({ pieceAt: name => setup.pieces[name] || '.' });
    $('review-error').textContent = '';
    showPlayers({ name: 'White' }, { name: 'Black' }, { white: [], black: [] });
    showBar(50);
    for (const b of $('palette').children) b.setAttribute('aria-pressed', b.dataset.tool === setup.tool);
  }

  function setupFen() {
    const form = $('setup-form').elements, rows = [];
    for (let r = 8; r >= 1; r--) {
      const row = [...'abcdefgh'].map(f => setup.pieces[f + r] || '1').join('');
      rows.push(row.replace(/1+/g, ones => ones.length));
    }
    const rights = [...form.castle].filter(b => b.checked).map(b => b.value).join('') || '-';
    return `${rows.join('/')} ${form.turn.value} ${rights} - 0 1`;
  }

  $('palette').onclick = e => {
    const tool = e.target.closest('button')?.dataset.tool;
    if (tool) { setup.tool = setup.tool === tool ? null : tool; draw(); }
  };
  $('setup-clear').onclick = () => { setup.pieces = {}; for (const b of $('setup-form').elements.castle) b.checked = false; draw(); };
  $('setup-start').onclick = () => startSetup(rules.START);
  $('setup-form').onsubmit = e => {
    e.preventDefault();
    const fen = setupFen(), problem = rules.problemWith(fen);
    if (problem) { $('review-error').textContent = problem; return; }
    load({ start: fen, moves: [], white: '', black: '', problem: '' });
  };

  // ----- Choosing what to review -----

  function openForm(name) {
    $('chesscom-panel').hidden = name !== 'chesscom';
    $('paste-form').hidden = name !== 'paste';
    $('setup-form').hidden = name !== 'setup';
    $('review-panel').classList.toggle('busy', !!name);
    document.body.classList.toggle('form-open', !!name);
    for (const b of $('sources').children) b.setAttribute('aria-expanded', b.dataset.source === name);
  }

  $('sources').onclick = e => {
    source = e.target.dataset.source;
    if (!source) return;
    $('review-error').textContent = '';
    const wasSettingUp = !!setup;
    if (source === 'moves') { load({ start: rules.START, moves: [], white: '', black: '', problem: '' }); return; }
    if (source === 'setup') {
      openForm('setup');
      if (!wasSettingUp) { putOnBoard(); startSetup(rules.getFen()); }
      return;
    }
    openForm(source);
    setup = null;
    if (wasSettingUp) update();
    $(source === 'paste' ? 'paste-text' : 'chesscom-name').focus();
  };

  $('paste-form').onsubmit = e => {
    e.preventDefault();
    const pasted = readGame($('paste-text').value, rules);
    // Nothing usable: say why, and leave the text there to fix.
    if (pasted.problem && !pasted.moves.length) { putOnBoard(); $('review-error').textContent = pasted.problem; return; }
    load(pasted);
  };

  // ----- Games from chess.com -----

  const NAME_KEY = 'julien-chess-username', PAGE = 25;
  let theirGames = null;   // the ChessComGames being listed
  try { $('chesscom-name').value = localStorage.getItem(NAME_KEY) || ''; } catch { /* storage is optional */ }

  async function listGames() {
    const mine = theirGames, list = $('chesscom-games');
    $('chesscom-note').textContent = 'Asking chess.com…';
    $('chesscom-more').hidden = true;
    $('review-error').textContent = '';
    let games = [], problem = '';
    try { games = await mine.next(PAGE); } catch (e) { problem = e.message; }
    if (mine !== theirGames) return;  // another name was typed in the meantime
    if (!problem) try { localStorage.setItem(NAME_KEY, mine.username); } catch { /* storage is optional */ }
    for (const g of games) list.append(gameRow(g));
    $('chesscom-note').textContent = problem ? '' : list.children.length ? 'Pick a game to review.' : mine.more ? 'No games in the last few months.' : 'No games found.';
    $('review-error').textContent = problem;
    $('chesscom-more').textContent = problem ? 'Try again' : 'Show older games';
    $('chesscom-more').hidden = problem ? !mine.months : !mine.more;
  }

  function gameRow(g) {
    const li = document.createElement('li'), b = document.createElement('button');
    const add = (cls, text) => b.append(Object.assign(document.createElement('span'), { className: cls, textContent: text }));
    add(`result ${g.result}`, { won: 'Won', lost: 'Lost', draw: 'Draw' }[g.result]);
    add('who', `${g.opponent}${g.rating ? ` (${g.rating})` : ''}`);
    add('when', `${g.date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}, ${g.speed}, you were ${g.you === 'white' ? 'White' : 'Black'}`);
    b.onclick = () => {
      load({ ...readGame(g.pgn, rules), theirAccuracy: g.accuracy, asBlack: g.you === 'black' });
    };
    li.append(b);
    return li;
  }

  $('chesscom-form').onsubmit = e => {
    e.preventDefault();
    theirGames = new ChessComGames($('chesscom-name').value);
    $('chesscom-games').innerHTML = '';
    listGames();
  };
  $('chesscom-more').onclick = listGames;

  $('first').onclick = () => goTo(0);
  $('back').onclick = () => goTo(cursor - 1);
  $('forward').onclick = () => goTo(cursor + 1);
  $('last').onclick = () => goTo(line().moves.length);
  $('flip').onclick = () => { flipped = !flipped; draw(); };
  $('run-review').onclick = checkGame;
  addEventListener('keydown', e => {
    if (!active || setup || /^(TEXTAREA|INPUT|SELECT)$/.test(e.target.tagName) || e.ctrlKey || e.metaKey || e.altKey) return;
    const step = { ArrowLeft: cursor - 1, ArrowRight: cursor + 1, Home: 0, End: Infinity }[e.key];
    if (step === undefined) return;
    e.preventDefault();
    goTo(step);
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) analyst.pause(); });

  return {
    load,
    enter() {
      active = true;
      if (!game) load({ start: rules.START, moves: [], white: '', black: '', problem: '' });
      else if (setup) draw();
      else update();
    },
    leave() { active = false; analyst.pause(); },
    /** The game itself, without your own ideas beside it. */
    pgn() {
      rules.setFen(game.start);
      for (const m of game.moves) rules.play(m);
      const result = resultOf(rules);
      putOnBoard();
      return writeGame({ ...game, result }, rules.START);
    },
  };
})();
