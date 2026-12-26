'use strict';
// Gate 2C deployed end-to-end suite for /quiz-v2 (PostgreSQL RPC storage).
// Enable with V2_E2E=1. Synthetic tokens only; all rows created are deleted in after().
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const core = require('../backend/core');
const bank = require('../backend/questions.json');

const ENABLED = process.env.V2_E2E === '1';
const SKIP = ENABLED ? false : 'set V2_E2E=1 (and optionally V2_E2E_BASE_URL / CLOUDBASE_CLI_JS) to run deployed /quiz-v2 E2E tests';
const BASE_URL = (process.env.V2_E2E_BASE_URL || 'https://jealous-mockingbird-d5bne38576d9-1515092565.ap-shanghai.app.tcloudbase.com/quiz-v2').replace(/\/+$/, '');
const ORIGIN = new URL(BASE_URL).origin;
const PREFIX = new URL(BASE_URL).pathname.replace(/\/+$/, '') || '/quiz-v2';
const ENV_ID = process.env.V2_E2E_ENV_ID || 'jealous-mockingbird-d5bne38576d9';
const CLI_JS = process.env.CLOUDBASE_CLI_JS || '';
const BANK_VERSION = 'bank-7ac8ab3e742fea73';
const FORBIDDEN_REPORT_KEYS = ['answer', 'options', 'modern'];
const RUN = 'synthetic-gate2c-' + Date.now().toString(36) + '-' + crypto.randomBytes(3).toString('hex');
const touchedKeys = new Set();

const qs = value => "'" + String(value).replace(/'/g, "''") + "'";
const token = suffix => `${RUN}-${suffix}`.slice(0, 128);
function remember(t) {
  const key = core.keyFor(t);
  touchedKeys.add(key);
  return key;
}
function parseMaybeJson(value) {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return value; }
}
function cbsql(stmt) {
  const args = ['db', 'execute', '-e', ENV_ID, '--json', '--sql', stmt];
  const r = CLI_JS
    ? spawnSync(process.execPath, [CLI_JS, ...args], { encoding: 'utf8', windowsHide: true, timeout: 60000 })
    : spawnSync(process.env.CLOUDBASE_BIN || 'cloudbase', args, { encoding: 'utf8', windowsHide: true, timeout: 60000, shell: process.platform === 'win32' });
  if (r.status !== 0) throw new Error('admin SQL failed status=' + r.status + ' ' + String(r.stdout || '').slice(0, 240) + ' ' + String(r.stderr || '').slice(0, 240));
  let parsed;
  try { parsed = JSON.parse(String(r.stdout || '').trim()); } catch { throw new Error('admin SQL non-JSON output'); }
  if (parsed.error || !parsed.data) throw new Error('admin SQL error ' + JSON.stringify(parsed.error || {}).slice(0, 240));
  if (parsed.data.Error) throw new Error('admin SQL data error ' + JSON.stringify(parsed.data.Error).slice(0, 240));
  return parsed.data;
}
function query(stmt) {
  const data = cbsql(stmt);
  return (data.Rows || []).map(row => JSON.parse(row));
}
function exec(stmt) { cbsql(stmt); }
function kvRow(key) {
  const rows = query(`SELECT progress, revision, user_nickname FROM public.quiz_kv_v2 WHERE user_key=${qs(key)}`);
  if (!rows.length) return null;
  return { progress: parseMaybeJson(rows[0][0]), revision: Number(rows[0][1]), user_nickname: rows[0][2] };
}
function sessionRows(key) {
  return query(
    `SELECT session_id, user_key, status, to_jsonb(question_ids) AS question_ids, bank_version, issued_at, expires_at, completed_at, answers, summary, EXTRACT(EPOCH FROM (expires_at-issued_at))::int AS ttl FROM public.quiz_sessions_v2 WHERE user_key=${qs(key)} ORDER BY issued_at`
  ).map(r => ({
    session_id: r[0],
    user_key: r[1],
    status: r[2],
    question_ids: parseMaybeJson(r[3]),
    bank_version: r[4],
    issued_at: r[5],
    expires_at: r[6],
    completed_at: r[7],
    answers: parseMaybeJson(r[8]),
    summary: parseMaybeJson(r[9]),
    ttl: Number(r[10]),
  }));
}
function countRows(table, key) {
  return Number(query(`SELECT count(*)::int AS n FROM public.${table} WHERE user_key=${qs(key)}`)[0][0]);
}

after(async () => {
  if (!ENABLED || touchedKeys.size === 0) return;
  const list = [...touchedKeys].map(qs).join(',');
  try { exec(`DELETE FROM public.quiz_sessions_v2 WHERE user_key IN (${list})`); } catch {}
  try { exec(`DELETE FROM public.quiz_kv_v2 WHERE user_key IN (${list})`); } catch {}
});

async function fetchRaw(pathname, { method = 'GET', body, rawBody, headers = {}, redirect } = {}) {
  const init = { method, headers: { ...headers } };
  if (redirect !== undefined) init.redirect = redirect;
  if (body !== undefined) {
    init.headers['content-type'] = init.headers['content-type'] || 'application/json';
    init.body = JSON.stringify(body);
  } else if (rawBody !== undefined) {
    init.body = rawBody;
  }
  const res = await fetch(ORIGIN + pathname, init);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, headers: res.headers, text, json };
}
async function request(method, suffix, opts = {}) {
  return fetchRaw(PREFIX + suffix, { method, ...opts });
}
async function start(t, extra = {}) {
  const r = await request('POST', '/session/start', { body: { token: t, ...extra } });
  assert.equal(r.status, 200, r.text);
  return r.json;
}
async function complete(t, body) {
  return request('POST', '/session/complete', { body: { token: t, ...body } });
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
  return { v: 1, rev: 1, sessions: 1, total: 20, correct: correctCount, last: questions.map(x => x.qid), q };
}

test('GET progress/report are read-only and report exposes only approved metadata', { skip: SKIP }, async () => {
  const t = token('readonly');
  const key = remember(t);

  const progress = await request('GET', `/progress?token=${encodeURIComponent(t)}`);
  assert.equal(progress.status, 200, progress.text);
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

  const report = await request('GET', `/report?token=${encodeURIComponent(t)}`);
  assert.equal(report.status, 200, report.text);
  assert.equal(report.json.ok, true);
  assert.equal(report.json.bankVersion, BANK_VERSION);
  assert.equal(report.json.revision, 0);
  assert.equal(report.json.userNickname, '');
  assert.equal(report.json.totalQuestions, 794);
  assert.equal(report.json.questions.length, 794);
  assert.deepEqual(report.json.progress, core.DEFAULT());
  assert.deepEqual(report.json.questions.map(q => q.qid), bank.map(q => q.qid));
  for (const q of report.json.questions) {
    assert.deepEqual(Object.keys(q).sort(), ['qid', 'sentence', 'source', 'word']);
    for (const forbidden of FORBIDDEN_REPORT_KEYS) assert.equal(Object.hasOwn(q, forbidden), false);
  }
  assert.equal(/"answer"|"options"|"modern"/.test(report.text), false);
  assert.equal(report.text.includes(t), false);
  assert.equal(countRows('quiz_kv_v2', key), 0);
  assert.equal(countRows('quiz_sessions_v2', key), 0);
});

test('start issues one seven-day session, resumes it on retry/explicit id, and never writes progress', { skip: SKIP }, async () => {
  const t = token('start');
  const key = remember(t);
  const first = await start(t);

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
  assert.equal(JSON.stringify(first).includes(t), false);
  assert.equal(JSON.stringify(first).includes(key), false);

  const sessions = sessionRows(key);
  assert.equal(sessions.length, 1);
  const s = sessions[0];
  assert.equal(s.session_id, first.sessionId);
  assert.equal(s.user_key, key);
  assert.equal(s.status, 'issued');
  assert.deepEqual(s.question_ids, first.questions.map(q => q.qid));
  assert.equal(s.bank_version, BANK_VERSION);
  assert.equal(s.completed_at, null);
  assert.equal(s.answers, null);
  assert.equal(s.summary, null);
  assert.equal(s.ttl, 7 * 24 * 60 * 60);

  const kv = kvRow(key);
  assert.ok(kv);
  assert.deepEqual(kv.progress, core.DEFAULT());
  assert.equal(kv.revision, 0);
  assert.equal(kv.user_nickname, '匿名用户');

  const retry = await start(t);
  assert.equal(retry.resumed, true);
  assert.equal(retry.sessionId, first.sessionId);
  assert.equal(retry.expiresAt, first.expiresAt);
  assert.deepEqual(retry.questions, first.questions);
  assert.equal(retry.revision, 0);

  const explicit = await start(t, { sessionId: first.sessionId });
  assert.equal(explicit.resumed, true);
  assert.equal(explicit.sessionId, first.sessionId);
  assert.deepEqual(explicit.questions, first.questions);
  assert.equal(countRows('quiz_sessions_v2', key), 1);

  const progress = await request('GET', `/progress?token=${encodeURIComponent(t)}`);
  assert.equal(progress.status, 200, progress.text);
  assert.deepEqual(progress.json.progress, core.DEFAULT());
  assert.equal(progress.json.revision, 0);
  assert.equal(progress.json.userNickname, '匿名用户');
});

test('complete is atomic, revision conflicts write nothing, and replay is idempotent', { skip: SKIP }, async () => {
  const t = token('complete');
  const key = remember(t);
  const nickname = '合成测试昵称';
  const started = await start(t);
  exec(`UPDATE public.quiz_kv_v2 SET user_nickname=${qs(nickname)} WHERE user_key=${qs(key)}`);

  const answers = makeAnswers(started.questions, 15);
  const base = { sessionId: started.sessionId, revision: 0, answers };

  const conflict = await complete(t, { ...base, revision: 1 });
  assert.equal(conflict.status, 409, conflict.text);
  assert.deepEqual(conflict.json, { ok: false, error: 'revision_conflict', currentRevision: 0 });
  assert.equal(conflict.text.includes(t), false);

  let kv = kvRow(key);
  assert.deepEqual(kv.progress, core.DEFAULT());
  assert.equal(kv.revision, 0);
  let session = sessionRows(key)[0];
  assert.equal(session.status, 'issued');
  assert.equal(session.completed_at, null);
  assert.equal(session.answers, null);
  assert.equal(session.summary, null);

  const done = await complete(t, base);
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
  assert.equal(done.text.includes(t), false);
  assert.equal(done.text.includes(key), false);
  assert.equal(done.text.includes('quiz:progress:'), false);

  const gradedExpected = answers.map((a, i) => ({ ...a, correct: i < 15 }));
  session = sessionRows(key)[0];
  assert.equal(session.status, 'completed');
  assert.equal(session.user_key, key);
  assert.ok(session.completed_at);
  assert.deepEqual(session.answers, gradedExpected);
  assert.deepEqual(session.summary, { total: 20, correct: 15, percent: 75 });
  kv = kvRow(key);
  assert.equal(kv.revision, 1);
  assert.equal(kv.user_nickname, nickname);
  assert.deepEqual(kv.progress, expectedProgress(started.questions, 15));

  const completedAt = done.json.completedAt;
  const replay = await complete(t, base);
  assert.equal(replay.status, 200, replay.text);
  assert.equal(replay.json.idempotentReplay, true);
  assert.equal(replay.json.revision, 1);
  assert.equal(replay.json.previousRevision, 1);
  assert.equal(replay.json.completedAt, completedAt);
  assert.deepEqual(replay.json.summary, { total: 20, correct: 15, percent: 75 });
  assert.deepEqual(replay.json.progress, expectedProgress(started.questions, 15));
  assert.equal(replay.json.userNickname, nickname);

  const changedAnswers = makeAnswers(started.questions, 14);
  const changed = await complete(t, { sessionId: started.sessionId, revision: 1, answers: changedAnswers });
  assert.equal(changed.status, 409);
  assert.deepEqual(changed.json, { ok: false, error: 'session_already_completed' });
  assert.equal(changed.text.includes(t), false);

  kv = kvRow(key);
  assert.equal(kv.revision, 1);
  assert.deepEqual(kv.progress, expectedProgress(started.questions, 15));
  session = sessionRows(key)[0];
  assert.equal(session.status, 'completed');
  assert.equal(new Date(session.completed_at).toISOString(), completedAt);
  assert.deepEqual(session.summary, { total: 20, correct: 15, percent: 75 });
  assert.equal(countRows('quiz_sessions_v2', key), 1);

  const resumeCompleted = await request('POST', '/session/start', { body: { token: t, sessionId: started.sessionId } });
  assert.equal(resumeCompleted.status, 409);
  assert.deepEqual(resumeCompleted.json, { ok: false, error: 'session_already_completed' });

  const next = await start(t);
  assert.equal(next.resumed, false);
  assert.notEqual(next.sessionId, started.sessionId);
  assert.equal(next.revision, 1);
  assert.deepEqual(next.progress, expectedProgress(started.questions, 15));
  assert.equal(next.userNickname, nickname);
  assert.equal(countRows('quiz_sessions_v2', key), 2);
});

test('expired sessions transition to expired, reject completion, and are replaced by start', { skip: SKIP }, async () => {
  const t = token('expire-complete');
  const key = remember(t);
  const started = await start(t);
  const answers = makeAnswers(started.questions, 3);

  exec(`UPDATE public.quiz_sessions_v2 SET issued_at=now()-interval '8 days', expires_at=now()-interval '1 day' WHERE session_id=${qs(started.sessionId)}`);
  assert.equal(sessionRows(key)[0].status, 'issued');

  const expired = await complete(t, { sessionId: started.sessionId, revision: 0, answers });
  assert.equal(expired.status, 409, expired.text);
  assert.deepEqual(expired.json, { ok: false, error: 'session_expired' });
  let session = sessionRows(key)[0];
  assert.equal(session.status, 'expired');
  assert.equal(session.completed_at, null);
  assert.equal(session.answers, null);
  assert.equal(session.summary, null);
  let kv = kvRow(key);
  assert.deepEqual(kv.progress, core.DEFAULT());
  assert.equal(kv.revision, 0);

  const repeated = await complete(t, { sessionId: started.sessionId, revision: 0, answers });
  assert.equal(repeated.status, 409);
  assert.deepEqual(repeated.json, { ok: false, error: 'session_expired' });
  kv = kvRow(key);
  assert.equal(kv.revision, 0);

  const explicit = await request('POST', '/session/start', { body: { token: t, sessionId: started.sessionId } });
  assert.equal(explicit.status, 409);
  assert.deepEqual(explicit.json, { ok: false, error: 'session_expired' });

  const fresh = await start(t);
  assert.equal(fresh.resumed, false);
  assert.notEqual(fresh.sessionId, started.sessionId);
  assert.equal(fresh.revision, 0);
  const rows = sessionRows(key);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map(r => r.status).sort(), ['expired', 'issued']);
  assert.equal(rows.find(r => r.session_id === started.sessionId).status, 'expired');

  // start without sessionId must expire a still-issued stale row before creating a new one.
  const t2 = token('expire-start');
  const key2 = remember(t2);
  const stale = await start(t2);
  exec(`UPDATE public.quiz_sessions_v2 SET issued_at=now()-interval '8 days', expires_at=now()-interval '1 day' WHERE session_id=${qs(stale.sessionId)}`);
  const replacement = await start(t2);
  assert.equal(replacement.resumed, false);
  assert.notEqual(replacement.sessionId, stale.sessionId);
  const rows2 = sessionRows(key2);
  assert.equal(rows2.length, 2);
  assert.equal(rows2.find(r => r.session_id === stale.sessionId).status, 'expired');
  assert.equal(rows2.find(r => r.session_id === replacement.sessionId).status, 'issued');
  const oldComplete = await complete(t2, { sessionId: stale.sessionId, revision: 0, answers: makeAnswers(stale.questions, 2) });
  assert.equal(oldComplete.status, 409);
  assert.deepEqual(oldComplete.json, { ok: false, error: 'session_expired' });
  const newComplete = await complete(t2, { sessionId: replacement.sessionId, revision: 0, answers: makeAnswers(replacement.questions, 4) });
  assert.equal(newComplete.status, 200, newComplete.text);
  assert.equal(newComplete.json.summary.correct, 4);
  assert.equal(newComplete.json.revision, 1);

  // Explicit resume of a stale issued session must persist the expired transition.
  const t3 = token('expire-explicit');
  const key3 = remember(t3);
  const explicitStale = await start(t3);
  exec(`UPDATE public.quiz_sessions_v2 SET issued_at=now()-interval '8 days', expires_at=now()-interval '1 day' WHERE session_id=${qs(explicitStale.sessionId)}`);
  const explicitExpired = await request('POST', '/session/start', { body: { token: t3, sessionId: explicitStale.sessionId } });
  assert.equal(explicitExpired.status, 409);
  assert.deepEqual(explicitExpired.json, { ok: false, error: 'session_expired' });
  assert.equal(sessionRows(key3)[0].status, 'expired');
  const afterExplicit = await start(t3);
  assert.equal(afterExplicit.resumed, false);
  assert.notEqual(afterExplicit.sessionId, explicitStale.sessionId);
  const kv3 = kvRow(key3);
  assert.deepEqual(kv3.progress, core.DEFAULT());
  assert.equal(kv3.revision, 0);
});

test('bank version and ownership guards reject stale or foreign sessions', { skip: SKIP }, async () => {
  const t = token('bank');
  const key = remember(t);
  const started = await start(t);
  const answers = makeAnswers(started.questions, 5);
  exec(`UPDATE public.quiz_sessions_v2 SET bank_version='bank-old-version' WHERE session_id=${qs(started.sessionId)}`);

  const outdated = await complete(t, { sessionId: started.sessionId, revision: 0, answers });
  assert.equal(outdated.status, 409, outdated.text);
  assert.deepEqual(outdated.json, { ok: false, error: 'session_bank_outdated' });
  let kv = kvRow(key);
  assert.deepEqual(kv.progress, core.DEFAULT());
  assert.equal(kv.revision, 0);
  assert.equal(sessionRows(key)[0].status, 'issued');

  const explicit = await request('POST', '/session/start', { body: { token: t, sessionId: started.sessionId } });
  assert.equal(explicit.status, 409);
  assert.deepEqual(explicit.json, { ok: false, error: 'session_bank_outdated' });

  const replacement = await start(t);
  assert.equal(replacement.resumed, false);
  assert.notEqual(replacement.sessionId, started.sessionId);
  const rows = sessionRows(key);
  assert.equal(rows.find(r => r.session_id === started.sessionId).status, 'expired');
  assert.equal(rows.find(r => r.session_id === replacement.sessionId).status, 'issued');

  const owner = token('owner-a');
  const other = token('owner-b');
  remember(owner);
  const otherKey = remember(other);
  const owned = await start(owner);
  const ownedAnswers = makeAnswers(owned.questions, 6);
  const foreignStart = await request('POST', '/session/start', { body: { token: other, sessionId: owned.sessionId } });
  assert.equal(foreignStart.status, 404);
  assert.deepEqual(foreignStart.json, { ok: false, error: 'session_not_found' });
  assert.equal(foreignStart.text.includes(other), false);
  assert.equal(countRows('quiz_kv_v2', otherKey), 0);

  const foreignComplete = await complete(other, { sessionId: owned.sessionId, revision: 0, answers: ownedAnswers });
  assert.equal(foreignComplete.status, 404);
  assert.deepEqual(foreignComplete.json, { ok: false, error: 'session_not_found' });
  assert.equal(countRows('quiz_kv_v2', otherKey), 0);
  assert.equal(sessionRows(remember(owner))[0].status, 'issued');
});

test('concurrent completion applies exactly one progression and replays/conflicts safely', { skip: SKIP }, async () => {
  const t = token('concurrent-same');
  const key = remember(t);
  const started = await start(t);
  const answers = makeAnswers(started.questions, 20);
  const body = { sessionId: started.sessionId, revision: 0, answers };
  const results = await Promise.all(Array.from({ length: 4 }, () => complete(t, body)));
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

  let kv = kvRow(key);
  assert.equal(kv.revision, 1);
  assert.deepEqual(kv.progress, expectedProgress(started.questions, 20));
  const sessionRows1 = sessionRows(key);
  assert.equal(sessionRows1.length, 1);
  assert.equal(sessionRows1[0].status, 'completed');

  const t2 = token('concurrent-diff');
  const key2 = remember(t2);
  const started2 = await start(t2);
  const correct = makeAnswers(started2.questions, 20);
  const wrong = started2.questions.map(q => ({ qid: q.qid, selected: q.options.find(o => o !== q.answer) }));
  const pair = await Promise.all([
    complete(t2, { sessionId: started2.sessionId, revision: 0, answers: correct }),
    complete(t2, { sessionId: started2.sessionId, revision: 0, answers: wrong }),
  ]);
  const statuses = pair.map(r => r.status).sort((a, b) => a - b);
  assert.deepEqual(statuses, [200, 409]);
  const winner = pair.find(r => r.status === 200);
  const loser = pair.find(r => r.status === 409);
  assert.equal(winner.json.idempotentReplay, false);
  assert.equal(winner.json.revision, 1);
  assert.deepEqual(loser.json, { ok: false, error: 'session_already_completed' });
  const winnerProgress = winner.json.progress;
  kv = kvRow(key2);
  assert.equal(kv.revision, 1);
  assert.equal(kv.progress.sessions, 1);
  assert.equal(kv.progress.total, 20);
  assert.equal(kv.progress.correct, winnerProgress.correct);
  assert.deepEqual(kv.progress, winnerProgress);
  assert.equal(winnerProgress.correct === 20 || winnerProgress.correct === 0, true);
});

test('HTTP validation rejects bad paths, methods, media types, payloads and never echoes tokens', { skip: SKIP }, async () => {
  const t = token('http');
  const key = remember(t);

  for (const badSuffix of ['/', '/constructor', '/unknown']) {
    const r = await request('POST', badSuffix, { body: { token: t } });
    assert.equal(r.status, 404, badSuffix);
    assert.deepEqual(r.json, { ok: false, error: 'not_found' });
    assert.equal(r.text.includes(t), false);
  }
  for (const foreignPath of ['/session/start', '/quiz/v2/session/start', '/quiz-v2evil/session/start']) {
    const r = await fetchRaw(foreignPath, { method: 'POST', body: { token: t } });
    assert.equal(r.status, 404, foreignPath);
    assert.equal(r.text.includes(t), false);
  }
  assert.equal(countRows('quiz_kv_v2', key), 0);

  const badGet = await request('GET', '/session/start');
  assert.equal(badGet.status, 405);
  assert.deepEqual(badGet.json, { ok: false, error: 'method_not_allowed' });
  assert.equal(badGet.headers.get('allow'), 'POST');
  const badPost = await request('POST', '/progress', { body: {} });
  assert.equal(badPost.status, 405);
  assert.deepEqual(badPost.json, { ok: false, error: 'method_not_allowed' });
  assert.equal(badPost.headers.get('allow'), 'GET');
  const options = await request('OPTIONS', '/progress');
  assert.equal(options.status, 405);
  assert.equal(options.headers.get('access-control-allow-origin'), null);
  assert.equal(options.headers.get('access-control-allow-credentials'), null);
  const unknown = await request('GET', '/unknown');
  assert.equal(unknown.status, 404);
  assert.deepEqual(unknown.json, { ok: false, error: 'not_found' });

  const wrongType = await request('POST', '/session/start', { rawBody: JSON.stringify({ token: t }), headers: { 'content-type': 'text/plain' } });
  assert.equal(wrongType.status, 415);
  assert.deepEqual(wrongType.json, { ok: false, error: 'unsupported_media_type' });
  const malformed = await request('POST', '/session/start', { rawBody: '{', headers: { 'content-type': 'application/json' } });
  assert.equal(malformed.status, 400);
  assert.deepEqual(malformed.json, { ok: false, error: 'invalid_json' });
  const arrayBody = await request('POST', '/session/start', { rawBody: '[]', headers: { 'content-type': 'application/json' } });
  assert.equal(arrayBody.status, 400);
  assert.deepEqual(arrayBody.json, { ok: false, error: 'invalid_json' });
  const nonObject = await request('POST', '/session/start', { rawBody: '"x"', headers: { 'content-type': 'application/json' } });
  assert.equal(nonObject.status, 400);
  assert.deepEqual(nonObject.json, { ok: false, error: 'invalid_json' });
  const oversized = await request('POST', '/session/start', { rawBody: JSON.stringify({ token: t, pad: 'x'.repeat(70000) }), headers: { 'content-type': 'application/json' } });
  assert.equal(oversized.status, 413);
  assert.deepEqual(oversized.json, { ok: false, error: 'payload_too_large' });

  const extra = await request('POST', '/session/start', { body: { token: t, extra: 1 } });
  assert.equal(extra.status, 400);
  assert.deepEqual(extra.json, { ok: false, error: 'invalid_request' });
  const queryOnly = await request('POST', `/session/start?token=${encodeURIComponent(t)}`, { body: {} });
  assert.equal(queryOnly.status, 400);
  assert.deepEqual(queryOnly.json, { ok: false, error: 'invalid_request' });
  const shortToken = await request('POST', '/session/start', { body: { token: 'short' } });
  assert.equal(shortToken.status, 400);
  assert.deepEqual(shortToken.json, { ok: false, error: 'invalid_token' });
  const badId = await request('POST', '/session/start', { body: { token: t, sessionId: 'not-a-uuid' } });
  assert.equal(badId.status, 400);
  assert.deepEqual(badId.json, { ok: false, error: 'invalid_session_id' });
  const badTokenGet = await request('GET', '/progress?token=short');
  assert.equal(badTokenGet.status, 400);
  assert.deepEqual(badTokenGet.json, { ok: false, error: 'invalid_token' });
  const missingTokenGet = await request('GET', '/report');
  assert.equal(missingTokenGet.status, 400);
  assert.deepEqual(missingTokenGet.json, { ok: false, error: 'invalid_token' });

  const started = await start(t);
  const answers = makeAnswers(started.questions, 20);
  const badRevision = await complete(t, { sessionId: started.sessionId, revision: 1.5, answers });
  assert.equal(badRevision.status, 400);
  assert.deepEqual(badRevision.json, { ok: false, error: 'invalid_request' });
  const negativeRevision = await complete(t, { sessionId: started.sessionId, revision: -1, answers });
  assert.equal(negativeRevision.status, 400);
  assert.deepEqual(negativeRevision.json, { ok: false, error: 'invalid_request' });
  const shortAnswers = await complete(t, { sessionId: started.sessionId, revision: 0, answers: answers.slice(0, 19) });
  assert.equal(shortAnswers.status, 400);
  assert.deepEqual(shortAnswers.json, { ok: false, error: 'invalid_answers' });
  const reversed = await complete(t, { sessionId: started.sessionId, revision: 0, answers: [...answers].reverse() });
  assert.equal(reversed.status, 400);
  assert.deepEqual(reversed.json, { ok: false, error: 'invalid_answers' });
  const extraAnswerField = answers.map((a, i) => i === 0 ? { ...a, correct: true } : a);
  const extraFieldResult = await complete(t, { sessionId: started.sessionId, revision: 0, answers: extraAnswerField });
  assert.equal(extraFieldResult.status, 400);
  assert.deepEqual(extraFieldResult.json, { ok: false, error: 'invalid_answers' });
  const badOptionAnswers = answers.map((a, i) => i === 0 ? { ...a, selected: 'not-an-option' } : a);
  const badOption = await complete(t, { sessionId: started.sessionId, revision: 0, answers: badOptionAnswers });
  assert.equal(badOption.status, 400);
  assert.deepEqual(badOption.json, { ok: false, error: 'invalid_answer_option' });
  const nonStringAnswers = answers.map((a, i) => i === 0 ? { ...a, selected: 1 } : a);
  const nonString = await complete(t, { sessionId: started.sessionId, revision: 0, answers: nonStringAnswers });
  assert.equal(nonString.status, 400);
  assert.deepEqual(nonString.json, { ok: false, error: 'invalid_answer_option' });

  for (const r of [wrongType, malformed, arrayBody, nonObject, oversized, extra, queryOnly, shortToken, badId, badTokenGet, missingTokenGet, badRevision, negativeRevision, shortAnswers, reversed, extraFieldResult, badOption, nonString]) {
    assert.equal(r.text.includes(t), false);
    assert.equal(/password|stack|select |insert |update |postgres:\/\//i.test(r.text), false);
  }
  assert.equal(sessionRows(key)[0].status, 'issued');
  const kv = kvRow(key);
  assert.equal(kv.revision, 0);
  assert.deepEqual(kv.progress, core.DEFAULT());
});

test('V1 gateway routes remain intact and read-only V1 quiz endpoints still respond', { skip: SKIP }, async () => {
  const health = await fetchRaw('/quiz', { method: 'GET' });
  assert.equal(health.status, 200, health.text);
  assert.equal(health.json.ok, true);
  assert.equal(health.json.service, 'quiz-api');
  assert.equal(health.json.table, 'quiz_kv');
  const progress = await fetchRaw(`/quiz/progress?token=${encodeURIComponent(token('v1-smoke'))}`, { method: 'GET' });
  assert.equal(progress.status, 200, progress.text);
  assert.equal(progress.json.ok, true);
  assert.deepEqual(progress.json.progress, core.DEFAULT());
});
