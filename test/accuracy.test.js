const test = require('node:test');
const assert = require('node:assert');
const { moveAccuracy, gameAccuracy } = require('../accuracy.js');

const near = (a, b) => assert.ok(Math.abs(a - b) < 0.1, `${a} is not close to ${b}`);

test('a move is worth less the more it gives away', () => {
  near(moveAccuracy(0), 100); near(moveAccuracy(10), 63.6); near(moveAccuracy(100), 0);
  assert.equal(moveAccuracy(-5), moveAccuracy(0));
});

test('perfect play is 100%, and only the side that errs loses accuracy', () => {
  const perfect = gameAccuracy([50, 50, 50, 50, 50], [0, 0, 0, 0], 'w');
  near(perfect.w, 100); near(perfect.b, 100);
  const slip = gameAccuracy([50, 50, 80, 80, 80], [0, 30, 0, 0], 'w');
  near(slip.w, 100); assert.ok(slip.b < 60);
  const blackFirst = gameAccuracy([50, 80, 80], [30, 0], 'b');
  near(blackFirst.w, 100); assert.ok(blackFirst.b < 30);
});

test('a side that has not moved has no accuracy', () => {
  assert.deepEqual(gameAccuracy([50], [], 'w'), { w: null, b: null });
  assert.equal(gameAccuracy([50, 50], [0], 'w').b, null);
});
