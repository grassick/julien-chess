const test = require('node:test');
const assert = require('node:assert');
const { ChessComGames, readChessComGame } = require('../chesscom.js');

const game = (over = {}) => ({
  rules: 'chess', pgn: '1. e4 e5', end_time: 1000, time_class: 'blitz',
  white: { username: 'Julien', rating: 900, result: 'win' }, black: { username: 'Rival', rating: 950, result: 'resigned' }, ...over,
});

/** Pretend to be chess.com: `pages` maps the end of an address to an answer or an error number. */
function fakeChessCom(pages) {
  const asked = [];
  global.fetch = async url => {
    asked.push(url);
    const page = pages[Object.keys(pages).find(end => url.endsWith(end))];
    if (page === undefined) throw new TypeError('no network');
    return typeof page === 'number' ? { status: page, ok: false } : { status: 200, ok: true, json: async () => page };
  };
  return asked;
}
const month = m => `https://api.chess.com/pub/player/julien/games/2026/${m}`;

test('sees a game from the side of the player', () => {
  const won = readChessComGame(game(), 'julien');
  assert.deepEqual([won.you, won.result, won.opponent, won.rating, won.accuracy], ['white', 'won', 'Rival', 950, undefined].map(x => x ?? null));
  assert.deepEqual([readChessComGame(game(), 'RIVAL')].map(g => [g.you, g.result, g.opponent])[0], ['black', 'lost', 'Julien']);
  const draw = game({ white: { username: 'Julien', result: 'stalemate' }, black: { username: 'Rival', result: 'stalemate' }, accuracies: { white: 80.5, black: 70 } });
  assert.equal(readChessComGame(draw, 'julien').result, 'draw');
  assert.deepEqual(readChessComGame(draw, 'julien').accuracy, { w: 80.5, b: 70 });
  assert.equal(readChessComGame(game({ rules: 'crazyhouse' }), 'julien'), null);
});

test('hands out games newest first, going back through the months', async () => {
  const asked = fakeChessCom({
    archives: { archives: [month('10'), month('11'), month('12')] },
    '/12': { games: [game({ end_time: 300 }), game({ end_time: 400 })] }, '/11': { games: [] }, '/10': { games: [game({ end_time: 100 })] },
  });
  const games = new ChessComGames(' @Julien ');
  assert.deepEqual((await games.next(2)).map(g => +g.date / 1000), [400, 300]);
  assert.equal(asked.length, 2);  // no more than needed
  assert.ok(games.more);
  assert.deepEqual((await games.next(2)).map(g => +g.date / 1000), [100]);
  assert.ok(!games.more);
});

test('explains what went wrong, and can try again', async () => {
  fakeChessCom({ archives: 404 });
  await assert.rejects(new ChessComGames('nobody').next(5), /does not know/);
  await assert.rejects(new ChessComGames('../x').next(5), /type a chess.com username/);
  await assert.rejects(new ChessComGames('').next(5), /type a chess.com username/);
  fakeChessCom({});
  await assert.rejects(new ChessComGames('julien').next(5), /could not reach/);
  fakeChessCom({ archives: { archives: [month('12')] }, '/12': 429 });
  const games = new ChessComGames('julien');
  await assert.rejects(games.next(5), /slow down/);
  fakeChessCom({ '/12': { games: [game()] } });
  assert.equal((await games.next(5)).length, 1);
});
