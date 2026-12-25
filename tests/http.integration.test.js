'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const core = require('../backend/core');

const TEST_URL = process.env.V2_TEST_DATABASE_URL;
const ENABLED = !!TEST_URL && process.env.V2_TEST_DISPOSABLE === '1';
const SKIP = ENABLED ? false : 'set V2_TEST_DATABASE_URL and V2_TEST_DISPOSABLE=1 against a disposable local PostgreSQL';
const BANK_VERSION = 'bank-7ac8ab3e742fea73';
const FORBIDDEN_REPORT_KEYS = ['answer', 'options', 'modern'];

const { Client } = require(require.resolve('pg', {
  paths: [path.join(__dirname, '..', 'backend'), path.join(__dirname, '..')],
}));

let api;
let admin;
let server;
let rootUrl;

before(async () => {
  if (!ENABLED) return;
  process.env.V2_DATABASE_URL = TEST_URL;
  api = require('../backend/index');
  admin = new Client({ connectionString: TEST_URL });
  await admin.connect();
  const schema = fs.readFileSync(path.join(__dirname, '..', 'sql', 'v2-schema.sql'), 'utf8');
  await admin.query(schema);
  server = http.createServer(api.handler);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  rootUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (!ENABLED) return;
  if (server) await new Promise(resolve => server.close(resolve));
  if (api) await api.close();
  if (admin) await admin.end();
});

async function request(method, fullPath, { body, rawBody, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (body !== undefined) {
    init.headers['content-type'] = init.headers['content-type'] || 'application/json';
    init.body = JSON.stringify(body);
  } else if (rawBody !== undefined) {
    init.body = rawBody;
  }
  const res = await fetch(rootUrl + fullPath, init);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, headers: res.headers, text, json };
}

async function start(token, extra = {}) {
  const r = await request('POST', '/quiz-v2/session/start', { body: { token, ...extra } });
  assert.equal(r.status, 200, r.text);
  return r.json;
}

async function complete(token, body) {
  return request('POST', '/quiz-v2/session/complete', { body: { token, ...body } });
}

function makeAnswers(questions, correctCount) {
  return questions.map((q, i) => ({
    qid: q.qid,
    selected: i < correctCount ? q.answer : q.options.find(o => o !== q.answer),
  }));
}

function expectedProgress(questions, correctCount) {
  const q = {};
  questions.forEach((question, i) => {
    q[question.qid] = i < correctCount ? [1, 0, 1] : [0, 1, 0];
  });
  return {
    v: 1,
    rev: 1,
    sessions: 1,
    total: 20,
    correct: correctCount,
    last: questions.map(x => x.qid),
    q,
  };
}

test('GET progress/report are read-only and report exposes only approved metadata', { skip: SKIP }, async () => {
  const token = 'synthetic-gate2b-readonly-0001';
  const key = core.keyFor(token);

  const progress = await request('GET', `/quiz-v2/progress?token=${encodeURIComponent(token)}`);
  assert.equal(progress.status, 200);
  assert.equal(progress.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.match(progress.headers.get('cache-control'), /no-store/);
  assert.equal(progress.headers.get('access-control-allow-origin'), null);
  assert.equal(progress.headers.get('access-control-allow-credentials'), null);
  assert.equal(progress.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(progress.headers.get('set-cookie'), null);
  assert.deepEqual(progress.json, {
    ok: true,
    bankVersion: BANK_VERSION,
    revision: 0,
    userNickname: '',
    progress: core.DEFAULT(),
  });

  const report = await request('GET', `/quiz-v2/report?token=${encodeURIComponent(token)}`);
  assert.equal(report.status, 200);
  assert.equal(report.json.ok, true);
  assert.equal(report.json.bankVersion, BANK_VERSION);
  assert.equal(report.json.revision, 0);
  assert.equal(report.json.userNickname, '');
  assert.equal(report.json.totalQuestions, 794);
  assert.equal(report.json.questions.length, 794);
  assert.deepEqual(report.json.progress, core.DEFAULT());
  const bank = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'backend', 'questions.json'), 'utf8'));
  assert.deepEqual(report.json.questions.map(q => q.qid), bank.map(q => q.qid));
  for (const q of report.json.questions) {
    assert.deepEqual(Object.keys(q).sort(), ['qid', 'sentence', 'source', 'word']);
    for (const forbidden of FORBIDDEN_REPORT_KEYS) assert.equal(Object.hasOwn(q, forbidden), false);
  }
  assert.equal(/"answer"|"options"|"modern"/.test(report.text), false);
  assert.equal(report.text.includes(token), false);

  const rows = await admin.query('SELECT count(*)::int AS n FROM public.quiz_kv_v2 WHERE user_key=$1', [key]);
  assert.equal(rows.rows[0].n, 0);
  const sessions = await admin.query('SELECT count(*)::int AS n FROM public.quiz_sessions_v2 WHERE user_key=$1', [key]);
  assert.equal(sessions.rows[0].n, 0);
});

test('start issues one seven-day session, resumes it on retry/explicit id, and never writes progress', { skip: SKIP }, async () => {
  const token = 'synthetic-gate2b-start-0001';
  const key = core.keyFor(token);
  const first = await start(token);

  assert.equal(first.ok, true);
  assert.equal(first.bankVersion, BANK_VERSION);
  assert.equal(first.revision, 0);
  assert.equal(first.resumed, false);
  assert.equal(first.userNickname, '匿名用户');
  assert.match(first.sessionId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.ok(Number.isFinite(Date.parse(first.expiresAt)));
  assert.deepEqual(first.progress, core.DEFAULT());
  assert.equal(first.questions.length, 20);
  assert.equal(new Set(first.questions.map(q => q.qid)).size, 20);
  for (const q of first.questions) {
    assert.deepEqual(Object.keys(q).sort(), ['answer', 'modern', 'options', 'qid', 'sentence', 'source', 'word']);
    assert.equal(q.options.length, 4);
    assert.equal(new Set(q.options).size, 4);
    assert.ok(q.options.includes(q.answer));
  }
  assert.equal(JSON.stringify(first).includes(token), false);
  assert.equal(JSON.stringify(first).includes(key), false);

  const sessionRows = await admin.query(
    'SELECT session_id, user_key, status, question_ids, bank_version, issued_at, expires_at, completed_at, answers, summary, EXTRACT(EPOCH FROM (expires_at-issued_at))::int AS ttl FROM public.quiz_sessions_v2 WHERE user_key=$1',
    [key]
  );
  assert.equal(sessionRows.rows.length, 1);
  const s = sessionRows.rows[0];
  assert.equal(s.session_id, first.sessionId);
  assert.equal(s.user_key, key);
  assert.equal(s.status, 'issued');
  assert.deepEqual(s.question_ids, first.questions.map(q => q.qid));
  assert.equal(s.bank_version, BANK_VERSION);
  assert.equal(s.completed_at, null);
  assert.equal(s.answers, null);
  assert.equal(s.summary, null);
  assert.equal(s.ttl, 7 * 24 * 60 * 60);

  const kv = await admin.query('SELECT progress, revision, user_nickname FROM public.quiz_kv_v2 WHERE user_key=$1', [key]);
  assert.equal(kv.rows.length, 1);
  assert.deepEqual(kv.rows[0].progress, core.DEFAULT());
  assert.equal(Number(kv.rows[0].revision), 0);
  assert.equal(kv.rows[0].user_nickname, '匿名用户');

  const retry = await start(token);
  assert.equal(retry.resumed, true);
  assert.equal(retry.sessionId, first.sessionId);
  assert.equal(retry.expiresAt, first.expiresAt);
  assert.deepEqual(retry.questions, first.questions);
  assert.equal(retry.revision, 0);

  const explicit = await start(token, { sessionId: first.sessionId });
  assert.equal(explicit.resumed, true);
  assert.equal(explicit.sessionId, first.sessionId);
  assert.deepEqual(explicit.questions, first.questions);

  const sessions = await admin.query('SELECT count(*)::int AS n FROM public.quiz_sessions_v2 WHERE user_key=$1', [key]);
  assert.equal(sessions.rows[0].n, 1);
  const progress = await request('GET', `/quiz-v2/progress?token=${encodeURIComponent(token)}`);
  assert.equal(progress.status, 200);
  assert.deepEqual(progress.json.progress, core.DEFAULT());
  assert.equal(progress.json.revision, 0);
  assert.equal(progress.json.userNickname, '匿名用户');
});

test('complete is atomic, revision conflicts write nothing, and replay is idempotent', { skip: SKIP }, async () => {
  const token = 'synthetic-gate2b-complete-0001';
  const key = core.keyFor(token);
  const nickname = '合成测试昵称';
  const started = await start(token);
  await admin.query('UPDATE public.quiz_kv_v2 SET user_nickname=$1 WHERE user_key=$2', [nickname, key]);

  const answers = makeAnswers(started.questions, 15);
  const base = { sessionId: started.sessionId, revision: 0, answers };

  const conflict = await complete(token, { ...base, revision: 1 });
  assert.equal(conflict.status, 409);
  assert.deepEqual(conflict.json, { ok: false, error: 'revision_conflict', currentRevision: 0 });
  assert.equal(conflict.text.includes(token), false);

  let kv = await admin.query('SELECT progress, revision, user_nickname FROM public.quiz_kv_v2 WHERE user_key=$1', [key]);
  assert.deepEqual(kv.rows[0].progress, core.DEFAULT());
  assert.equal(Number(kv.rows[0].revision), 0);
  let session = await admin.query('SELECT status, completed_at, answers, summary FROM public.quiz_sessions_v2 WHERE session_id=$1', [started.sessionId]);
  assert.equal(session.rows[0].status, 'issued');
  assert.equal(session.rows[0].completed_at, null);
  assert.equal(session.rows[0].answers, null);
  assert.equal(session.rows[0].summary, null);

  const done = await complete(token, base);
  assert.equal(done.status, 200, done.text);
  assert.equal(done.json.ok, true);
  assert.equal(done.json.sessionId, started.sessionId);
  assert.equal(done.json.bankVersion, BANK_VERSION);
  assert.equal(done.json.revision, 1);
  assert.equal(done.json.previousRevision, 0);
  assert.equal(done.json.idempotentReplay, false);
  assert.equal(done.json.userNickname, nickname);
  assert.deepEqual(done.json.summary, { total: 20, correct: 15, percent: 75 });
  assert.deepEqual(done.json.progress, expectedProgress(started.questions, 15));
  assert.ok(Number.isFinite(Date.parse(done.json.completedAt)));
  assert.equal(done.text.includes(token), false);
  assert.equal(done.text.includes(key), false);
  assert.equal(done.text.includes('quiz:progress:'), false);

  const gradedExpected = answers.map((a, i) => ({ ...a, correct: i < 15 }));
  session = await admin.query('SELECT status, completed_at, answers, summary, user_key FROM public.quiz_sessions_v2 WHERE session_id=$1', [started.sessionId]);
  assert.equal(session.rows[0].status, 'completed');
  assert.equal(session.rows[0].user_key, key);
  assert.ok(session.rows[0].completed_at);
  assert.deepEqual(session.rows[0].answers, gradedExpected);
  assert.deepEqual(session.rows[0].summary, { total: 20, correct: 15, percent: 75 });
  kv = await admin.query('SELECT progress, revision, user_nickname FROM public.quiz_kv_v2 WHERE user_key=$1', [key]);
  assert.equal(Number(kv.rows[0].revision), 1);
  assert.equal(kv.rows[0].user_nickname, nickname);
  assert.deepEqual(kv.rows[0].progress, expectedProgress(started.questions, 15));

  const completedAt = done.json.completedAt;
  const replay = await complete(token, base);
  assert.equal(replay.status, 200, replay.text);
  assert.equal(replay.json.idempotentReplay, true);
  assert.equal(replay.json.revision, 1);
  assert.equal(replay.json.previousRevision, 1);
  assert.equal(replay.json.completedAt, completedAt);
  assert.deepEqual(replay.json.summary, { total: 20, correct: 15, percent: 75 });
  assert.deepEqual(replay.json.progress, expectedProgress(started.questions, 15));
  assert.equal(replay.json.userNickname, nickname);

  const changedAnswers = makeAnswers(started.questions, 14);
  const changed = await complete(token, { sessionId: started.sessionId, revision: 1, answers: changedAnswers });
  assert.equal(changed.status, 409);
  assert.deepEqual(changed.json, { ok: false, error: 'session_already_completed' });
  assert.equal(changed.text.includes(token), false);

  kv = await admin.query('SELECT progress, revision FROM public.quiz_kv_v2 WHERE user_key=$1', [key]);
  assert.equal(Number(kv.rows[0].revision), 1);
  assert.deepEqual(kv.rows[0].progress, expectedProgress(started.questions, 15));
  session = await admin.query('SELECT status, completed_at, summary FROM public.quiz_sessions_v2 WHERE session_id=$1', [started.sessionId]);
  assert.equal(session.rows[0].status, 'completed');
  assert.equal(session.rows[0].completed_at.toISOString(), completedAt);
  assert.deepEqual(session.rows[0].summary, { total: 20, correct: 15, percent: 75 });
  const counts = await admin.query('SELECT count(*)::int AS n FROM public.quiz_sessions_v2 WHERE user_key=$1', [key]);
  assert.equal(counts.rows[0].n, 1);

  const resumeCompleted = await request('POST', '/quiz-v2/session/start', { body: { token, sessionId: started.sessionId } });
  assert.equal(resumeCompleted.status, 409);
  assert.deepEqual(resumeCompleted.json, { ok: false, error: 'session_already_completed' });

  const next = await start(token);
  assert.equal(next.resumed, false);
  assert.notEqual(next.sessionId, started.sessionId);
  assert.equal(next.revision, 1);
  assert.deepEqual(next.progress, expectedProgress(started.questions, 15));
  assert.equal(next.userNickname, nickname);
  const afterNext = await admin.query('SELECT count(*)::int AS n FROM public.quiz_sessions_v2 WHERE user_key=$1', [key]);
  assert.equal(afterNext.rows[0].n, 2);
});

test('expired sessions transition to expired, reject completion, and are replaced by start', { skip: SKIP }, async () => {
  const token = 'synthetic-gate2b-expire-complete-0001';
  const key = core.keyFor(token);
  const started = await start(token);
  const answers = makeAnswers(started.questions, 3);

  await admin.query(
    "UPDATE public.quiz_sessions_v2 SET issued_at=now()-interval '8 days', expires_at=now()-interval '1 day' WHERE session_id=$1",
    [started.sessionId]
  );
  let session = await admin.query('SELECT status FROM public.quiz_sessions_v2 WHERE session_id=$1', [started.sessionId]);
  assert.equal(session.rows[0].status, 'issued');

  const expired = await complete(token, { sessionId: started.sessionId, revision: 0, answers });
  assert.equal(expired.status, 409);
  assert.deepEqual(expired.json, { ok: false, error: 'session_expired' });
  session = await admin.query('SELECT status, completed_at, answers, summary FROM public.quiz_sessions_v2 WHERE session_id=$1', [started.sessionId]);
  assert.equal(session.rows[0].status, 'expired');
  assert.equal(session.rows[0].completed_at, null);
  assert.equal(session.rows[0].answers, null);
  assert.equal(session.rows[0].summary, null);
  let kv = await admin.query('SELECT progress, revision FROM public.quiz_kv_v2 WHERE user_key=$1', [key]);
  assert.deepEqual(kv.rows[0].progress, core.DEFAULT());
  assert.equal(Number(kv.rows[0].revision), 0);

  const repeated = await complete(token, { sessionId: started.sessionId, revision: 0, answers });
  assert.equal(repeated.status, 409);
  assert.deepEqual(repeated.json, { ok: false, error: 'session_expired' });
  kv = await admin.query('SELECT progress, revision FROM public.quiz_kv_v2 WHERE user_key=$1', [key]);
  assert.equal(Number(kv.rows[0].revision), 0);

  const explicit = await request('POST', '/quiz-v2/session/start', { body: { token, sessionId: started.sessionId } });
  assert.equal(explicit.status, 409);
  assert.deepEqual(explicit.json, { ok: false, error: 'session_expired' });

  const fresh = await start(token);
  assert.equal(fresh.resumed, false);
  assert.notEqual(fresh.sessionId, started.sessionId);
  assert.equal(fresh.revision, 0);
  session = await admin.query('SELECT session_id, status FROM public.quiz_sessions_v2 WHERE user_key=$1 ORDER BY issued_at', [key]);
  assert.equal(session.rows.length, 2);
  assert.deepEqual(session.rows.map(r => r.status).sort(), ['expired', 'issued']);
  const old = session.rows.find(r => r.session_id === started.sessionId);
  assert.equal(old.status, 'expired');

  // start without sessionId must also expire a still-issued stale row before creating a new one.
  const token2 = 'synthetic-gate2b-expire-start-0001';
  const key2 = core.keyFor(token2);
  const stale = await start(token2);
  await admin.query(
    "UPDATE public.quiz_sessions_v2 SET issued_at=now()-interval '8 days', expires_at=now()-interval '1 day' WHERE session_id=$1",
    [stale.sessionId]
  );
  const replacement = await start(token2);
  assert.equal(replacement.resumed, false);
  assert.notEqual(replacement.sessionId, stale.sessionId);
  const rows2 = await admin.query('SELECT session_id, status FROM public.quiz_sessions_v2 WHERE user_key=$1', [key2]);
  assert.equal(rows2.rows.length, 2);
  assert.equal(rows2.rows.find(r => r.session_id === stale.sessionId).status, 'expired');
  assert.equal(rows2.rows.find(r => r.session_id === replacement.sessionId).status, 'issued');
  const oldComplete = await complete(token2, {
    sessionId: stale.sessionId,
    revision: 0,
    answers: makeAnswers(stale.questions, 2),
  });
  assert.equal(oldComplete.status, 409);
  assert.deepEqual(oldComplete.json, { ok: false, error: 'session_expired' });
  const newComplete = await complete(token2, {
    sessionId: replacement.sessionId,
    revision: 0,
    answers: makeAnswers(replacement.questions, 4),
  });
  assert.equal(newComplete.status, 200, newComplete.text);
  assert.equal(newComplete.json.summary.correct, 4);
  assert.equal(newComplete.json.revision, 1);

  // Explicit resume of a stale issued session must persist the expired transition.
  const token3 = 'synthetic-gate2b-expire-explicit-0001';
  const key3 = core.keyFor(token3);
  const explicitStale = await start(token3);
  await admin.query(
    "UPDATE public.quiz_sessions_v2 SET issued_at=now()-interval '8 days', expires_at=now()-interval '1 day' WHERE session_id=$1",
    [explicitStale.sessionId]
  );
  const explicitExpired = await request('POST', '/quiz-v2/session/start', { body: { token: token3, sessionId: explicitStale.sessionId } });
  assert.equal(explicitExpired.status, 409);
  assert.deepEqual(explicitExpired.json, { ok: false, error: 'session_expired' });
  const explicitRow = await admin.query('SELECT status FROM public.quiz_sessions_v2 WHERE session_id=$1', [explicitStale.sessionId]);
  assert.equal(explicitRow.rows[0].status, 'expired');
  const afterExplicit = await start(token3);
  assert.equal(afterExplicit.resumed, false);
  assert.notEqual(afterExplicit.sessionId, explicitStale.sessionId);
  const kv3 = await admin.query('SELECT progress, revision FROM public.quiz_kv_v2 WHERE user_key=$1', [key3]);
  assert.deepEqual(kv3.rows[0].progress, core.DEFAULT());
  assert.equal(Number(kv3.rows[0].revision), 0);
});

test('bank version and ownership guards reject stale or foreign sessions', { skip: SKIP }, async () => {
  const token = 'synthetic-gate2b-bank-0001';
  const key = core.keyFor(token);
  const started = await start(token);
  const answers = makeAnswers(started.questions, 5);
  await admin.query("UPDATE public.quiz_sessions_v2 SET bank_version='bank-old-version' WHERE session_id=$1", [started.sessionId]);

  const outdated = await complete(token, { sessionId: started.sessionId, revision: 0, answers });
  assert.equal(outdated.status, 409);
  assert.deepEqual(outdated.json, { ok: false, error: 'session_bank_outdated' });
  let kv = await admin.query('SELECT progress, revision FROM public.quiz_kv_v2 WHERE user_key=$1', [key]);
  assert.deepEqual(kv.rows[0].progress, core.DEFAULT());
  assert.equal(Number(kv.rows[0].revision), 0);
  let session = await admin.query('SELECT status FROM public.quiz_sessions_v2 WHERE session_id=$1', [started.sessionId]);
  assert.equal(session.rows[0].status, 'issued');

  const explicit = await request('POST', '/quiz-v2/session/start', { body: { token, sessionId: started.sessionId } });
  assert.equal(explicit.status, 409);
  assert.deepEqual(explicit.json, { ok: false, error: 'session_bank_outdated' });

  const replacement = await start(token);
  assert.equal(replacement.resumed, false);
  assert.notEqual(replacement.sessionId, started.sessionId);
  session = await admin.query('SELECT session_id, status FROM public.quiz_sessions_v2 WHERE user_key=$1', [key]);
  assert.equal(session.rows.find(r => r.session_id === started.sessionId).status, 'expired');
  assert.equal(session.rows.find(r => r.session_id === replacement.sessionId).status, 'issued');

  const owner = 'synthetic-gate2b-owner-a-0001';
  const other = 'synthetic-gate2b-owner-b-0001';
  const otherKey = core.keyFor(other);
  const owned = await start(owner);
  const ownedAnswers = makeAnswers(owned.questions, 6);
  const foreignStart = await request('POST', '/quiz-v2/session/start', { body: { token: other, sessionId: owned.sessionId } });
  assert.equal(foreignStart.status, 404);
  assert.deepEqual(foreignStart.json, { ok: false, error: 'session_not_found' });
  assert.equal(foreignStart.text.includes(other), false);
  const otherRow = await admin.query('SELECT count(*)::int AS n FROM public.quiz_kv_v2 WHERE user_key=$1', [otherKey]);
  assert.equal(otherRow.rows[0].n, 0);

  const foreignComplete = await complete(other, { sessionId: owned.sessionId, revision: 0, answers: ownedAnswers });
  assert.equal(foreignComplete.status, 404);
  assert.deepEqual(foreignComplete.json, { ok: false, error: 'session_not_found' });
  const otherRow2 = await admin.query('SELECT count(*)::int AS n FROM public.quiz_kv_v2 WHERE user_key=$1', [otherKey]);
  assert.equal(otherRow2.rows[0].n, 0);
  const ownedState = await admin.query('SELECT status FROM public.quiz_sessions_v2 WHERE session_id=$1', [owned.sessionId]);
  assert.equal(ownedState.rows[0].status, 'issued');
});

test('concurrent completion applies exactly one progression and replays/conflicts safely', { skip: SKIP }, async () => {
  const token = 'synthetic-gate2b-concurrent-same-0001';
  const key = core.keyFor(token);
  const started = await start(token);
  const answers = makeAnswers(started.questions, 20);
  const body = { sessionId: started.sessionId, revision: 0, answers };
  const results = await Promise.all(Array.from({ length: 4 }, () => complete(token, body)));
  for (const r of results) assert.equal(r.status, 200, r.text);
  const fresh = results.filter(r => r.json.idempotentReplay === false);
  const replays = results.filter(r => r.json.idempotentReplay === true);
  assert.equal(fresh.length, 1);
  assert.equal(replays.length, 3);
  for (const r of results) {
    assert.equal(r.json.revision, 1);
    assert.deepEqual(r.json.summary, { total: 20, correct: 20, percent: 100 });
    assert.deepEqual(r.json.progress, expectedProgress(started.questions, 20));
    assert.equal(r.json.completedAt, fresh[0].json.completedAt);
  }
  assert.equal(fresh[0].json.previousRevision, 0);
  for (const r of replays) assert.equal(r.json.previousRevision, 1);

  let kv = await admin.query('SELECT progress, revision FROM public.quiz_kv_v2 WHERE user_key=$1', [key]);
  assert.equal(Number(kv.rows[0].revision), 1);
  assert.deepEqual(kv.rows[0].progress, expectedProgress(started.questions, 20));
  let sessions = await admin.query('SELECT status FROM public.quiz_sessions_v2 WHERE user_key=$1', [key]);
  assert.equal(sessions.rows.length, 1);
  assert.equal(sessions.rows[0].status, 'completed');

  const token2 = 'synthetic-gate2b-concurrent-diff-0001';
  const key2 = core.keyFor(token2);
  const started2 = await start(token2);
  const correct = makeAnswers(started2.questions, 20);
  const wrong = started2.questions.map(q => ({ qid: q.qid, selected: q.options.find(o => o !== q.answer) }));
  const pair = await Promise.all([
    complete(token2, { sessionId: started2.sessionId, revision: 0, answers: correct }),
    complete(token2, { sessionId: started2.sessionId, revision: 0, answers: wrong }),
  ]);
  const statuses = pair.map(r => r.status).sort((a, b) => a - b);
  assert.deepEqual(statuses, [200, 409]);
  const winner = pair.find(r => r.status === 200);
  const loser = pair.find(r => r.status === 409);
  assert.equal(winner.json.idempotentReplay, false);
  assert.equal(winner.json.revision, 1);
  assert.deepEqual(loser.json, { ok: false, error: 'session_already_completed' });
  const winnerProgress = winner.json.progress;
  kv = await admin.query('SELECT progress, revision FROM public.quiz_kv_v2 WHERE user_key=$1', [key2]);
  assert.equal(Number(kv.rows[0].revision), 1);
  assert.equal(kv.rows[0].progress.sessions, 1);
  assert.equal(kv.rows[0].progress.total, 20);
  assert.equal(kv.rows[0].progress.correct, winnerProgress.correct);
  assert.deepEqual(kv.rows[0].progress, winnerProgress);
  assert.equal(winnerProgress.correct === 20 || winnerProgress.correct === 0, true);
});

test('HTTP validation rejects bad paths, methods, media types, payloads and never echoes tokens', { skip: SKIP }, async () => {
  const token = 'synthetic-gate2b-http-0001';
  const key = core.keyFor(token);

  for (const fullPath of ['/session/start', '/quiz/v2/session/start', '/quiz-v2evil/session/start', '/quiz-v2', '/quiz-v2/constructor']) {
    const r = await request('POST', fullPath, { body: { token } });
    assert.equal(r.status, 404, fullPath);
    assert.deepEqual(r.json, { ok: false, error: 'not_found' });
    assert.equal(r.text.includes(token), false);
  }
  const row = await admin.query('SELECT count(*)::int AS n FROM public.quiz_kv_v2 WHERE user_key=$1', [key]);
  assert.equal(row.rows[0].n, 0);

  const badGet = await request('GET', '/quiz-v2/session/start');
  assert.equal(badGet.status, 405);
  assert.deepEqual(badGet.json, { ok: false, error: 'method_not_allowed' });
  assert.equal(badGet.headers.get('allow'), 'POST');
  const badPost = await request('POST', '/quiz-v2/progress', { body: {} });
  assert.equal(badPost.status, 405);
  assert.deepEqual(badPost.json, { ok: false, error: 'method_not_allowed' });
  assert.equal(badPost.headers.get('allow'), 'GET');
  const options = await request('OPTIONS', '/quiz-v2/progress');
  assert.equal(options.status, 405);
  assert.equal(options.headers.get('access-control-allow-origin'), null);
  assert.equal(options.headers.get('access-control-allow-credentials'), null);
  const unknown = await request('GET', '/quiz-v2/unknown');
  assert.equal(unknown.status, 404);
  assert.deepEqual(unknown.json, { ok: false, error: 'not_found' });

  const wrongType = await request('POST', '/quiz-v2/session/start', { rawBody: JSON.stringify({ token }), headers: { 'content-type': 'text/plain' } });
  assert.equal(wrongType.status, 415);
  assert.deepEqual(wrongType.json, { ok: false, error: 'unsupported_media_type' });
  const malformed = await request('POST', '/quiz-v2/session/start', { rawBody: '{', headers: { 'content-type': 'application/json' } });
  assert.equal(malformed.status, 400);
  assert.deepEqual(malformed.json, { ok: false, error: 'invalid_json' });
  const arrayBody = await request('POST', '/quiz-v2/session/start', { rawBody: '[]', headers: { 'content-type': 'application/json' } });
  assert.equal(arrayBody.status, 400);
  assert.deepEqual(arrayBody.json, { ok: false, error: 'invalid_json' });
  const nonObject = await request('POST', '/quiz-v2/session/start', { rawBody: '"x"', headers: { 'content-type': 'application/json' } });
  assert.equal(nonObject.status, 400);
  assert.deepEqual(nonObject.json, { ok: false, error: 'invalid_json' });
  const oversized = await request('POST', '/quiz-v2/session/start', { rawBody: JSON.stringify({ token, pad: 'x'.repeat(70000) }), headers: { 'content-type': 'application/json' } });
  assert.equal(oversized.status, 413);
  assert.deepEqual(oversized.json, { ok: false, error: 'payload_too_large' });

  const extra = await request('POST', '/quiz-v2/session/start', { body: { token, extra: 1 } });
  assert.equal(extra.status, 400);
  assert.deepEqual(extra.json, { ok: false, error: 'invalid_request' });
  const queryOnly = await request('POST', `/quiz-v2/session/start?token=${encodeURIComponent(token)}`, { body: {} });
  assert.equal(queryOnly.status, 400);
  assert.deepEqual(queryOnly.json, { ok: false, error: 'invalid_request' });
  const shortToken = await request('POST', '/quiz-v2/session/start', { body: { token: 'short' } });
  assert.equal(shortToken.status, 400);
  assert.deepEqual(shortToken.json, { ok: false, error: 'invalid_token' });
  const badId = await request('POST', '/quiz-v2/session/start', { body: { token, sessionId: 'not-a-uuid' } });
  assert.equal(badId.status, 400);
  assert.deepEqual(badId.json, { ok: false, error: 'invalid_session_id' });
  const badTokenGet = await request('GET', '/quiz-v2/progress?token=short');
  assert.equal(badTokenGet.status, 400);
  assert.deepEqual(badTokenGet.json, { ok: false, error: 'invalid_token' });
  const missingTokenGet = await request('GET', '/quiz-v2/report');
  assert.equal(missingTokenGet.status, 400);
  assert.deepEqual(missingTokenGet.json, { ok: false, error: 'invalid_token' });

  const started = await start(token);
  const answers = makeAnswers(started.questions, 20);
  const badRevision = await complete(token, { sessionId: started.sessionId, revision: 1.5, answers });
  assert.equal(badRevision.status, 400);
  assert.deepEqual(badRevision.json, { ok: false, error: 'invalid_request' });
  const negativeRevision = await complete(token, { sessionId: started.sessionId, revision: -1, answers });
  assert.equal(negativeRevision.status, 400);
  assert.deepEqual(negativeRevision.json, { ok: false, error: 'invalid_request' });
  const shortAnswers = await complete(token, { sessionId: started.sessionId, revision: 0, answers: answers.slice(0, 19) });
  assert.equal(shortAnswers.status, 400);
  assert.deepEqual(shortAnswers.json, { ok: false, error: 'invalid_answers' });
  const reversed = await complete(token, { sessionId: started.sessionId, revision: 0, answers: [...answers].reverse() });
  assert.equal(reversed.status, 400);
  assert.deepEqual(reversed.json, { ok: false, error: 'invalid_answers' });
  const extraAnswerField = answers.map((a, i) => i === 0 ? { ...a, correct: true } : a);
  const extraFieldResult = await complete(token, { sessionId: started.sessionId, revision: 0, answers: extraAnswerField });
  assert.equal(extraFieldResult.status, 400);
  assert.deepEqual(extraFieldResult.json, { ok: false, error: 'invalid_answers' });
  const badOptionAnswers = answers.map((a, i) => i === 0 ? { ...a, selected: 'not-an-option' } : a);
  const badOption = await complete(token, { sessionId: started.sessionId, revision: 0, answers: badOptionAnswers });
  assert.equal(badOption.status, 400);
  assert.deepEqual(badOption.json, { ok: false, error: 'invalid_answer_option' });
  const nonStringAnswers = answers.map((a, i) => i === 0 ? { ...a, selected: 1 } : a);
  const nonString = await complete(token, { sessionId: started.sessionId, revision: 0, answers: nonStringAnswers });
  assert.equal(nonString.status, 400);
  assert.deepEqual(nonString.json, { ok: false, error: 'invalid_answer_option' });

  for (const r of [wrongType, malformed, arrayBody, nonObject, oversized, extra, queryOnly, shortToken, badId, badTokenGet, missingTokenGet, badRevision, negativeRevision, shortAnswers, reversed, extraFieldResult, badOption, nonString]) {
    assert.equal(r.text.includes(token), false);
    assert.equal(/password|stack|select |insert |update |postgres:\/\//i.test(r.text), false);
  }
  const state = await admin.query('SELECT status FROM public.quiz_sessions_v2 WHERE session_id=$1', [started.sessionId]);
  assert.equal(state.rows[0].status, 'issued');
  const kv = await admin.query('SELECT progress, revision FROM public.quiz_kv_v2 WHERE user_key=$1', [key]);
  assert.equal(Number(kv.rows[0].revision), 0);
  assert.deepEqual(kv.rows[0].progress, core.DEFAULT());
});

test('no handler transaction is left idle after errors and concurrent requests', { skip: SKIP }, async () => {
  const r = await admin.query(
    "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND state LIKE 'idle in transaction%'"
  );
  assert.equal(r.rows[0].n, 0);
});
