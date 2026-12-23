/* Fetching a player's finished games from chess.com. Only the username is needed. */
'use strict';

const CHESSCOM = 'https://api.chess.com/pub/player/';

/** Ask chess.com for something. Errors have messages that can be shown to the player. */
async function askChessCom(url) {
  let answer;
  try { answer = await fetch(url); } catch { throw new Error('I could not reach chess.com. Is the internet working?'); }
  if (answer.status === 404) throw new Error('Chess.com does not know a player with that name.');
  if (answer.status === 429) throw new Error('Chess.com is asking us to slow down. Please try again in a minute.');
  if (!answer.ok) throw new Error(`Chess.com had a problem (error ${answer.status}). Please try again later.`);
  try { return await answer.json(); } catch { throw new Error('Chess.com sent something I could not read.'); }
}

/** Turn one of chess.com's games into what the page needs, seen from the side of `username`. */
function readChessComGame(raw, username) {
  if (raw.rules !== 'chess' || !raw.pgn) return null;  // other kinds of chess, such as Crazyhouse
  const you = raw.white.username.toLowerCase() === username.toLowerCase() ? 'white' : 'black';
  const other = raw[you === 'white' ? 'black' : 'white'];
  const accuracy = raw.accuracies && [raw.accuracies.white, raw.accuracies.black].map(Number);
  return {
    pgn: raw.pgn, you, opponent: other.username, rating: other.rating,
    result: raw[you].result === 'win' ? 'won' : other.result === 'win' ? 'lost' : 'draw',
    date: new Date(raw.end_time * 1000), speed: raw.time_class,
    accuracy: accuracy && accuracy.every(Number.isFinite) ? { w: accuracy[0], b: accuracy[1] } : null,
  };
}

/** A player's games, newest first. Chess.com keeps them by month, so they are fetched a month at a time. */
class ChessComGames {
  constructor(username) {
    this.username = username.trim().replace(/^@/, '');
    this.months = null;   // months that are not fetched yet, oldest first
    this.waiting = [];    // fetched games that have not been handed out
  }

  /** The next games, up to `count` of them. An empty list means there are no more. */
  async next(count) {
    if (!/^[\w-]+$/.test(this.username)) throw new Error('Please type a chess.com username.');
    if (!this.months) {
      const { archives } = await askChessCom(`${CHESSCOM}${this.username.toLowerCase()}/games/archives`);
      this.months = archives.filter(url => url.startsWith(CHESSCOM));
    }
    // Look back a few months at most, in case someone rarely plays.
    for (let tries = 0; this.waiting.length < count && this.months.length && tries < 6; tries++) {
      const { games } = await askChessCom(this.months.at(-1));
      this.months.pop();  // only once it arrived, so that trying again works
      const readable = games.map(g => readChessComGame(g, this.username)).filter(Boolean);
      this.waiting.push(...readable.sort((a, b) => b.date - a.date));
    }
    return this.waiting.splice(0, count);
  }

  get more() { return this.waiting.length > 0 || !this.months || this.months.length > 0; }
}

if (typeof module !== 'undefined') module.exports = { ChessComGames, readChessComGame };
