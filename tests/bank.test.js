'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const core = require('../backend/core');

const bank = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'backend', 'questions.json'), 'utf8'));

test('actual 794-question bank validates and matches Gate 1 digest', () => {
  assert.equal(core.validateBank(bank), true);
  assert.equal(bank.length, 794);
  assert.equal(new Set(bank.map(q => q.qid)).size, 794);
  assert.equal(new Set(bank.map(q => q.word)).size, 150);
  assert.ok(bank.every(q => q.options.length === 4 && new Set(q.options).size === 4));
  assert.ok(bank.every(q => q.options.includes(q.answer)));
  assert.equal(
    core.bankDigest(bank),
    '7ac8ab3e742fea73c8c50023ff5101c48d35baab0fa1700dd303671487cb4389'
  );
});

test('actual bank selection respects exclusion, fallback, uniqueness, and word cap', () => {
  const progress = core.DEFAULT();
  progress.last = bank.slice(0, 20).map(q => q.qid);
  const picked = core.pick(bank, progress, () => 0.25);
  assert.equal(picked.length, 20);
  assert.equal(new Set(picked.map(q => q.qid)).size, 20);
  assert.ok(picked.every(q => !progress.last.includes(q.qid)));
  const counts = new Map();
  for (const q of picked) counts.set(q.word, (counts.get(q.word) || 0) + 1);
  assert.ok([...counts.values()].every(n => n <= 2));

  const fallbackProgress = core.DEFAULT();
  fallbackProgress.last = bank.map(q => q.qid);
  const fallback = core.pick(bank, fallbackProgress, () => 0);
  assert.equal(fallback.length, 20);
  assert.equal(new Set(fallback.map(q => q.qid)).size, 20);
  assert.ok(fallback.every(q => bank.some(b => b.qid === q.qid)));
});
