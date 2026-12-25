'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../backend/core');

function syntheticBank(n) {
  return Array.from({ length: n }, (_, i) => ({
    qid: 'q_' + i,
    word: 'w_' + i,
    sentence: 's',
    source: 'src',
    modern: 'm',
    options: ['a', 'b', 'c', 'd'],
    answer: 'a',
  }));
}

test('selection uses the V1 inclusive RNG cumulative boundary', () => {
  const bank = syntheticBank(20);
  // 20 equal weights (total 20): 0.05*20 == 1 exactly. V1 picks the first
  // item when roll - weight <= 0; the old strict < 0 branch picked the second.
  assert.equal(core.pick(bank, core.DEFAULT(), () => 0.05)[0].qid, 'q_0');
  // 0.25*20 == 5: the first selection ends exactly on the fifth cumulative boundary.
  assert.equal(core.pick(bank, core.DEFAULT(), () => 0.25)[0].qid, 'q_4');
  // A value just below the boundary still picks the preceding item.
  assert.equal(core.pick(bank, core.DEFAULT(), () => 0.0499)[0].qid, 'q_0');
  assert.equal(core.pick(bank, core.DEFAULT(), () => 0.0501)[0].qid, 'q_1');
});

test('selection rejects a bank pool shorter than 20 instead of hanging', () => {
  assert.throws(() => core.pick(syntheticBank(19), core.DEFAULT(), () => 0), /bank_pool_too_small/);
  assert.throws(() => core.pick(null, core.DEFAULT(), () => 0), /bank_pool_too_small/);
  assert.equal(core.pick(syntheticBank(20), core.DEFAULT(), () => 0.05).length, 20);
});

test('malformed progress remains defensively tolerated', () => {
  const bank = syntheticBank(20);
  const malformed = { last: null, q: { q_0: [0, -2, -3], q_1: { 1: 4, 2: 2 } } };
  assert.equal(core.weight(bank[0], malformed), 1);
  assert.equal(core.weight(bank[1], malformed), 3.375);
  assert.equal(core.pick(bank, malformed, () => 0.05).length, 20);
  assert.equal(core.pick(bank, { last: 'not-an-array', q: null }, () => 0.05).length, 20);
});
