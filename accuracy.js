/* How accurately each side played, as a percentage. This is the method Lichess uses. */
'use strict';

/** 100 for a move that gives nothing away, dropping quickly as it loses winning chances (in %). */
const moveAccuracy = loss => Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * Math.max(0, loss)) - 3.1669));

/**
 * chances: White's winning chances (0-100) before the first move and after every move
 * losses:  the winning chances each move gave away
 * first:   who made the first move, 'w' or 'b'
 * Returns { w, b }, with null for a side that has not moved.
 */
function gameAccuracy(chances, losses, first) {
  const n = losses.length, size = Math.max(2, Math.min(8, Math.floor(n / 10)));
  const sides = { w: [], b: [] };
  losses.forEach((loss, i) => {
    // Moves count for more when the game is swinging back and forth around them.
    const start = Math.max(0, i - size + 2), near = chances.slice(start, start + size);
    const mean = near.reduce((a, b) => a + b, 0) / near.length;
    const swing = Math.sqrt(near.reduce((sum, c) => sum + (c - mean) ** 2, 0) / near.length);
    sides[(first === 'w') === (i % 2 === 0) ? 'w' : 'b'].push({ accuracy: moveAccuracy(loss), weight: Math.max(0.5, Math.min(12, swing)) });
  });
  const total = moves => {
    if (!moves.length) return null;
    const weighted = moves.reduce((s, m) => s + m.accuracy * m.weight, 0) / moves.reduce((s, m) => s + m.weight, 0);
    // The harmonic mean is pulled down by a few terrible moves, which a plain average would hide.
    const harmonic = moves.length / moves.reduce((s, m) => s + 1 / Math.max(1, m.accuracy), 0);
    return (weighted + harmonic) / 2;
  };
  return { w: total(sides.w), b: total(sides.b) };
}

if (typeof module !== 'undefined') module.exports = { moveAccuracy, gameAccuracy };
