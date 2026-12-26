'use strict';
// Offline Gate 3 tests for the V2 test page and browser adapter.
// Uses only synthetic tokens, an in-memory backend and an in-memory localStorage.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const PAGE_PATH = path.join(ROOT, 'frontend', 'v2-test', 'index.html');
const CLIENT_PATH = path.join(ROOT, 'frontend', 'v2-test', 'v2-client.js');
const PAGE = fs.readFileSync(PAGE_PATH, 'utf8');
const CLIENT = fs.readFileSync(CLIENT_PATH, 'utf8');
const BANK_VERSION = 'bank-7ac8ab3e742fea73';
const CACHE_KEY = 'wenyan.v2.pending';
const TOKEN_A = 'synthetic-gate3-page-a';
const TOKEN_B = 'synthetic-gate3-page-b';
const REAL_API = 'https://jealous-mockingbird-d5bne38576d9-1515092565.ap-shanghai.app.tcloudbase.com/quiz-v2';

function eq(actual, expected, message) {
  assert.deepEqual(JSON.parse(JSON.stringify(actual)), JSON.parse(JSON.stringify(expected)), message);
}

function ok(status, body) { return { status, body }; }
function err(status, code, extra) { return { status, body: Object.assign({ ok: false, error: code }, extra || {}) }; }

function makeQuestions(issueNo) {
  const options = ['甲选项', '乙选项', '丙选项', '丁选项'];
  return Array.from({ length: 20 }, (_, i) => ({
    qid: `q-${issueNo}-${i + 1}`,
    word: `词${i + 1}`,
    sentence: `第${i + 1}题原句`,
    source: `测试来源${i + 1}`,
    options: options.slice(),
    answer: options[i % 4],
    modern: `第${i + 1}题译文`
  }));
}

function cloneAnswers(answers) {
  return answers.map(a => ({ qid: a.qid, selected: a.selected }));
}

class FakeBackend {
  constructor() {
    this.users = new Map();
    this.requests = [];
    this.faults = [];
    this.issueCount = 0;
    this.applyCount = 0;
  }
  consumeFault() { return this.faults.shift() || null; }
  nextCompleteFault(fault) { this.faults.push(fault); }
  handle(pathname, body) {
    if (pathname === '/session/start') return this.start(body);
    if (pathname === '/session/complete') return this.complete(body);
    return err(404, 'not_found');
  }
  sessionBody(user, session, resumed) {
    return {
      ok: true,
      sessionId: session.sessionId,
      bankVersion: session.bankVersion,
      revision: user.revision,
      resumed,
      expiresAt: new Date(session.expiresAt).toISOString(),
      userNickname: user.nickname,
      progress: { v: 1, rev: user.revision, sessions: 0, total: 0, correct: 0, last: [], q: {} },
      questions: session.questions
    };
  }
  ensureUser(token) {
    let user = this.users.get(token);
    if (!user) {
      user = { revision: 0, nickname: '合成测试同学', sessions: new Map(), current: null, token };
      this.users.set(token, user);
    }
    return user;
  }
  start(body) {
    const now = Date.now();
    let user = this.users.get(body.token);
    if (body.sessionId) {
      const session = user && user.sessions.get(body.sessionId);
      if (!session) return err(404, 'session_not_found');
      if (session.status === 'completed') return err(409, 'session_already_completed');
      if (session.status === 'expired' || session.expiresAt <= now) {
        if (session.status === 'issued') session.status = 'expired';
        return err(409, 'session_expired');
      }
      if (session.bankVersion !== BANK_VERSION) return err(409, 'session_bank_outdated');
      return ok(200, this.sessionBody(user, session, true));
    }
    user = this.ensureUser(body.token);
    if (user.current) {
      const current = user.sessions.get(user.current);
      if (current && current.status === 'issued') {
        if (current.expiresAt <= now) current.status = 'expired';
        else if (current.bankVersion !== BANK_VERSION) current.status = 'expired';
        else return ok(200, this.sessionBody(user, current, true));
      }
    }
    const session = {
      sessionId: crypto.randomUUID(),
      bankVersion: BANK_VERSION,
      status: 'issued',
      expiresAt: now + 7 * 24 * 60 * 60 * 1000,
      questions: makeQuestions(++this.issueCount),
      answers: null,
      summary: null,
      completedAt: null
    };
    user.sessions.set(session.sessionId, session);
    user.current = session.sessionId;
    return ok(200, this.sessionBody(user, session, false));
  }
  complete(body) {
    const user = this.users.get(body.token);
    if (!user) return err(404, 'session_not_found');
    const session = user.sessions.get(body.sessionId);
    if (!session) return err(404, 'session_not_found');
    if (session.status === 'completed') {
      const same = JSON.stringify(session.answers) === JSON.stringify(cloneAnswers(body.answers || []));
      if (!same) return err(409, 'session_already_completed');
      return ok(200, {
        ok: true,
        sessionId: session.sessionId,
        bankVersion: session.bankVersion,
        revision: user.revision,
        previousRevision: user.revision,
        idempotentReplay: true,
        completedAt: session.completedAt,
        userNickname: user.nickname,
        summary: session.summary,
        progress: { v: 1, rev: user.revision, sessions: 1, total: 20, correct: session.summary.correct, last: [], q: {} }
      });
    }
    if (session.status === 'expired' || session.expiresAt <= Date.now()) {
      if (session.status === 'issued') session.status = 'expired';
      return err(409, 'session_expired');
    }
    if (session.bankVersion !== BANK_VERSION) return err(409, 'session_bank_outdated');
    if (!Array.isArray(body.answers) || body.answers.length !== 20) return err(400, 'invalid_answers');
    for (let i = 0; i < 20; i++) {
      const a = body.answers[i];
      if (!a || Object.keys(a).sort().join(',') !== 'qid,selected') return err(400, 'invalid_answers');
      if (a.qid !== session.questions[i].qid) return err(400, 'invalid_answers');
      if (!session.questions[i].options.includes(a.selected)) return err(400, 'invalid_answer_option');
    }
    if (body.revision !== user.revision) return err(409, 'revision_conflict', { currentRevision: user.revision });
    let correct = 0;
    body.answers.forEach((a, i) => { if (a.selected === session.questions[i].answer) correct++; });
    user.revision += 1;
    session.status = 'completed';
    session.answers = cloneAnswers(body.answers);
    session.summary = { total: 20, correct, percent: correct * 5 };
    session.completedAt = new Date().toISOString();
    this.applyCount++;
    return ok(200, {
      ok: true,
      sessionId: session.sessionId,
      bankVersion: session.bankVersion,
      revision: user.revision,
      previousRevision: body.revision,
      idempotentReplay: false,
      completedAt: session.completedAt,
      userNickname: user.nickname,
      summary: session.summary,
      progress: { v: 1, rev: user.revision, sessions: 1, total: 20, correct, last: session.questions.map(q => q.qid), q: {} }
    });
  }
  bumpRevision(token) { this.ensureUser(token).revision += 1; }
  expireSession(token, sessionId) { this.users.get(token).sessions.get(sessionId).status = 'expired'; }
  markBankOutdated(token, sessionId) { this.users.get(token).sessions.get(sessionId).bankVersion = 'bank-old-version'; }
  markCompleted(token, sessionId, answers) {
    const user = this.users.get(token);
    const session = user.sessions.get(sessionId);
    session.status = 'completed';
    session.answers = cloneAnswers(answers);
    session.summary = { total: 20, correct: 0, percent: 0 };
    session.completedAt = new Date().toISOString();
  }
}

function createStorage() {
  const map = new Map();
  return {
    map,
    api: {
      getItem(key) { return map.has(key) ? map.get(key) : null; },
      setItem(key, value) { map.set(key, String(value)); },
      removeItem(key) { map.delete(key); }
    },
    get(key) { return map.has(key) ? map.get(key) : null; },
    set(key, value) { map.set(key, value); },
    dump() { return JSON.stringify(Object.fromEntries(map.entries())); }
  };
}

function rawResponse(status, text) {
  return { ok: status >= 200 && status < 300, status, text: async () => text };
}

function makeFetch(backend, token) {
  return async function fetch(url, init) {
    assert.equal(init.method, 'POST');
    assert.equal(init.cache, 'no-store');
    assert.ok(url.startsWith(REAL_API + '/'));
    const pathname = url.slice(REAL_API.length);
    const body = JSON.parse(init.body);
    assert.equal(body.token, token);
    backend.requests.push({ method: init.method, path: pathname, body });
    if (pathname === '/session/complete') {
      const fault = backend.consumeFault();
      if (fault === 'network') throw new TypeError('synthetic network failure');
      if (fault === 'http443') return rawResponse(443, '<html><body>443</body></html>');
      if (fault === 'invalid_json') return rawResponse(200, '{"ok":true');
      if (fault === 'timeout') {
        return await new Promise((resolve, reject) => {
          const signal = init.signal;
          const abort = () => reject(Object.assign(new Error('synthetic timeout'), { name: 'AbortError' }));
          if (!signal) { reject(new Error('missing abort signal')); return; }
          if (signal.aborted) abort();
          else signal.addEventListener('abort', abort, { once: true });
        });
      }
      if (fault === 'process_then_network') {
        backend.handle(pathname, body);
        throw new TypeError('synthetic response loss');
      }
    }
    const res = backend.handle(pathname, body);
    return rawResponse(res.status, JSON.stringify(res.body));
  };
}

function makeEnv(backend, storage, token, options) {
  const opts = options || {};
  const href = `https://v2-test-jealous-mockingbird-d5bne38576d9.webapps.tcloudbase.com/?token=${encodeURIComponent(token)}`;
  const sandbox = {
    window: {},
    location: { href },
    localStorage: storage.api,
    fetch: makeFetch(backend, token),
    AbortController,
    URL,
    URLSearchParams,
    setTimeout: opts.timeoutAfterMs !== undefined
      ? (fn) => setTimeout(fn, opts.timeoutAfterMs)
      : (fn, ms) => setTimeout(fn, ms),
    clearTimeout
  };
  vm.createContext(sandbox);
  vm.runInContext(CLIENT, sandbox, { filename: 'v2-client.js' });
  return { WenyanV2: sandbox.window.WenyanV2, sandbox };
}

function allAnswers(session, correctCount) {
  return session.questions.map((q, i) => ({
    qid: q.qid,
    selected: i < correctCount ? q.answer : q.options.find(o => o !== q.answer)
  }));
}

function assertNoTokenInStorage(storage, tokens) {
  const dumped = storage.dump();
  for (const token of tokens) {
    assert.equal(dumped.includes(token), false, 'token must not be stored');
    assert.equal(Object.keys(storage.map).some(k => k.includes(token)), false, 'token must not be a storage key');
  }
  assert.equal(dumped.includes('userNickname'), false);
  assert.equal(dumped.includes('token'), false);
}

async function seedAnswered(backend, storage, token, count) {
  const env = makeEnv(backend, storage, token);
  const state = await env.WenyanV2.start();
  const answers = [];
  for (let i = 0; i < count; i++) {
    answers.push({ qid: state.session.questions[i].qid, selected: state.session.questions[i].options[(i + 1) % 4] });
    assert.equal(env.WenyanV2.save(state.session, answers, i + 1), true);
  }
  return { env, state, answers };
}

test('V2 page preserves V1 UI and contains no embedded bank, local picker, V1 API or inline network writes', () => {
  assert.match(PAGE, /^<!DOCTYPE html>\n<html lang="zh-CN">/);
  for (const id of ['quizView', 'resultView', 'qNum', 'bar', 'userNickname', 'scoreText', 'sent', 'source', 'opts', 'verdict', 'score', 'detail', 'review', 'reviewList', 'syncStatus', 'againBtn', 'reportLink']) {
    assert.ok(PAGE.includes(`id="${id}"`), `missing #${id}`);
  }
  for (const marker of ['--paper:#f5efe0', 'font-family:"KaiTi"', '.opts{display:grid; grid-template-columns:1fr 1fr;', '@media(max-width:560px)', '出师大捷']) {
    assert.ok(PAGE.includes(marker), `missing V1 marker: ${marker}`);
  }
  assert.ok(PAGE.includes('const sndRight = ()=>beep([523,659,784]'));
  assert.ok(PAGE.includes('function shuffle(a)'));
  assert.ok(PAGE.includes('shuffle([...q.options])'));
  assert.ok(PAGE.includes('const TOTAL = 20;'));
  for (const forbidden of ['const QUESTIONS', 'pickQuestions', 'weightedPick', 'questionWeight', '/progress?token', "API_BASE", "fetch('", 'fetch("']) {
    assert.equal(PAGE.includes(forbidden), false, `unexpected V1/local data flow: ${forbidden}`);
  }
  const inline = PAGE.match(/<script>\n([\s\S]*?)\n<\/script>/)[1];
  new vm.Script(inline, { filename: 'v2-test-inline.js' });
  new vm.Script(CLIENT, { filename: 'v2-client.js' });
  assert.ok(PAGE.includes('<script src="v2-client.js"></script>'));
  assert.ok(inline.includes('await WenyanV2.start();'));
  assert.ok(inline.includes('WenyanV2.save(session, answers, idx+1);'));
  assert.ok(inline.includes('WenyanV2.complete(session, answers, revision);'));
  assert.ok(inline.includes("reportLink.href='report.html?token='+encodeURIComponent(WenyanV2.getToken());"));
  assert.equal(/\bfetch\s*\(/.test(inline), false);
  assert.equal(/localStorage|sessionStorage|indexedDB|document\.cookie/.test(inline), false);
  assert.equal(/console\.(log|info|warn|error)\([^)]*token/i.test(PAGE + CLIENT), false);
  assert.equal(PAGE.includes(TOKEN_A), false);
});

test('adapter exposes the deployed /quiz-v2 base and rejects invalid tokens before network', async () => {
  assert.ok(CLIENT.includes(REAL_API));
  assert.equal(CLIENT.includes('/quiz-v2/session'), false);
  assert.equal(/\bfetch\s*\(/.test(CLIENT), true);
  const backend = new FakeBackend();
  const storage = createStorage();
  const env = makeEnv(backend, storage, 'short');
  await assert.rejects(env.WenyanV2.start(), e => e.code === 'invalid_token');
  assert.equal(backend.requests.length, 0);
  assert.equal(storage.map.size, 0);
});

test('start issues once, each save is local-only with nextIndex, and same-device reload resumes exact position', async () => {
  const backend = new FakeBackend();
  const storage = createStorage();
  const env = makeEnv(backend, storage, TOKEN_A);
  const state = await env.WenyanV2.start();
  assert.equal(backend.requests.length, 1);
  eq(backend.requests[0].method, 'POST');
  assert.equal(backend.requests[0].path, '/session/start');
  eq(Object.keys(backend.requests[0].body).sort(), ['token']);
  assert.equal(state.questionIndex, 0);
  eq(state.answers, []);
  assert.equal(state.restored, false);
  assert.equal(state.session.questions.length, 20);

  const answers = [];
  for (let i = 0; i < 5; i++) {
    answers.push({ qid: state.session.questions[i].qid, selected: state.session.questions[i].options[(i + 1) % 4] });
    assert.equal(env.WenyanV2.save(state.session, answers, i + 1), true);
  }
  assert.equal(backend.requests.length, 1, 'saving answers must not issue network requests');
  const raw = storage.get(CACHE_KEY);
  const cache = JSON.parse(raw);
  eq(Object.keys(cache).sort(), ['answers', 'bankVersion', 'expiresAtMs', 'questionIndex', 'savedAt', 'sessionId']);
  assert.equal(cache.questionIndex, 5);
  eq(cache.answers, answers);
  assertNoTokenInStorage(storage, [TOKEN_A]);

  const reload = makeEnv(backend, storage, TOKEN_A);
  const resumed = await reload.WenyanV2.start();
  assert.equal(backend.requests.length, 2);
  assert.equal(backend.requests[1].path, '/session/start');
  assert.equal(backend.requests[1].body.sessionId, state.session.sessionId);
  assert.equal(resumed.questionIndex, 5);
  eq(resumed.answers, answers);
  assert.equal(resumed.restored, true);
  assert.equal(resumed.session.sessionId, state.session.sessionId);
  eq(resumed.session.questions.map(q => q.qid), state.session.questions.map(q => q.qid));
  assertNoTokenInStorage(storage, [TOKEN_A]);
});

test('save and complete reject answers whose qid order or option text does not match the issued session', async () => {
  const backend = new FakeBackend();
  const storage = createStorage();
  const env = makeEnv(backend, storage, TOKEN_A);
  const state = await env.WenyanV2.start();
  const q = state.session.questions[0];
  assert.equal(env.WenyanV2.save(state.session, [{ qid: state.session.questions[1].qid, selected: q.options[0] }], 1), false);
  assert.equal(env.WenyanV2.save(state.session, [{ qid: q.qid, selected: 'not-an-option' }], 1), false);
  assert.equal(storage.get(CACHE_KEY), null);

  const answers = allAnswers(state.session, 10);
  const swapped = cloneAnswers(answers);
  [swapped[0], swapped[1]] = [swapped[1], swapped[0]];
  const before = backend.requests.length;
  await assert.rejects(env.WenyanV2.complete(state.session, swapped, 0), e => e.code === 'invalid_answers');
  assert.equal(backend.requests.length, before);
  assert.equal(storage.get(CACHE_KEY), null);
});

test('invalid cached qid, option, order, index or bankVersion is cleared before any cached answer is shown', async () => {
  const mutations = [
    ['qid mismatch', c => { c.answers[0].qid = 'q-other-1'; }],
    ['invalid option', c => { c.answers[0].selected = 'not-an-option'; }],
    ['wrong order', c => { const a = c.answers[0]; c.answers[0] = c.answers[1]; c.answers[1] = a; }],
    ['length mismatch', c => { c.questionIndex = 2; }],
    ['bank version mismatch', c => { c.bankVersion = 'bank-0000000000000000'; }]
  ];
  for (const [label, mutate] of mutations) {
    const backend = new FakeBackend();
    const storage = createStorage();
    const { state } = await seedAnswered(backend, storage, TOKEN_A, 3);
    const cache = JSON.parse(storage.get(CACHE_KEY));
    mutate(cache);
    storage.set(CACHE_KEY, JSON.stringify(cache));
    const env = makeEnv(backend, storage, TOKEN_A);
    const resumed = await env.WenyanV2.start();
    assert.equal(resumed.restored, false, label);
    eq(resumed.answers, [], label);
    assert.equal(resumed.questionIndex, 0, label);
    assert.equal(resumed.session.sessionId, state.session.sessionId, label);
    assert.equal(storage.get(CACHE_KEY), null, label);
    assert.equal(backend.requests.some(r => r.path === '/session/complete'), false, label);
  }
});

test('expired local cache is discarded and reissued state never shows old answers', async () => {
  const backend = new FakeBackend();
  const storage = createStorage();
  const { state } = await seedAnswered(backend, storage, TOKEN_A, 2);
  const cache = JSON.parse(storage.get(CACHE_KEY));
  cache.expiresAtMs = Date.now() - 1000;
  storage.set(CACHE_KEY, JSON.stringify(cache));
  const env = makeEnv(backend, storage, TOKEN_A);
  const resumed = await env.WenyanV2.start();
  assert.equal(resumed.restored, false);
  eq(resumed.answers, []);
  assert.equal(resumed.questionIndex, 0);
  assert.equal(resumed.session.sessionId, state.session.sessionId);
  assert.equal(storage.get(CACHE_KEY), null);
  eq(backend.requests[0].body, { token: TOKEN_A }, 'expired cache must not even be sent');
});

test('different token cannot see the first user cache; ownership check fails, old cache is cleared and fresh session starts', async () => {
  const backend = new FakeBackend();
  const storage = createStorage();
  const seeded = await seedAnswered(backend, storage, TOKEN_A, 4);
  const oldSessionId = seeded.state.session.sessionId;
  const oldAnswers = seeded.answers;

  const envB = makeEnv(backend, storage, TOKEN_B);
  const stateB = await envB.WenyanV2.start();
  assert.notEqual(stateB.session.sessionId, oldSessionId);
  eq(stateB.answers, []);
  assert.equal(stateB.questionIndex, 0);
  assert.equal(stateB.restored, false);
  assert.equal(storage.get(CACHE_KEY), null);
  const tokenBRequests = backend.requests.slice(1);
  assert.equal(tokenBRequests.length, 2, 'foreign explicit session must fail, then fresh start succeeds');
  eq(tokenBRequests[0].body, { token: TOKEN_B, sessionId: oldSessionId });
  eq(tokenBRequests[1].body, { token: TOKEN_B });
  const afterB = storage.dump();
  assert.equal(afterB.includes(JSON.stringify(oldAnswers).slice(1, -1)), false);
  assert.equal(afterB.includes(oldSessionId), false);
  assertNoTokenInStorage(storage, [TOKEN_A, TOKEN_B]);

  const answerB = [{ qid: stateB.session.questions[0].qid, selected: stateB.session.questions[0].options[0] }];
  assert.equal(envB.WenyanV2.save(stateB.session, answerB, 1), true);
  assertNoTokenInStorage(storage, [TOKEN_A, TOKEN_B]);
  assert.equal(storage.dump().includes(oldSessionId), false);

  const envA = makeEnv(backend, storage, TOKEN_A);
  const backToA = await envA.WenyanV2.start();
  eq(backToA.answers, []);
  assert.equal(backToA.questionIndex, 0);
  assert.equal(backToA.restored, false);
  assert.equal(storage.get(CACHE_KEY), null);
  assert.equal(storage.dump().includes(stateB.session.sessionId), false);
});

test('terminal cached session states clear cache and obtain a new session without old answers', async () => {
  const cases = [
    ['session_expired', 'expired'],
    ['session_bank_outdated', 'bank'],
    ['session_already_completed', 'completed']
  ];
  for (const [expectedCode, kind] of cases) {
    const backend = new FakeBackend();
    const storage = createStorage();
    const seeded = await seedAnswered(backend, storage, TOKEN_A, 3);
    const sessionId = seeded.state.session.sessionId;
    if (kind === 'expired') backend.expireSession(TOKEN_A, sessionId);
    if (kind === 'bank') backend.markBankOutdated(TOKEN_A, sessionId);
    if (kind === 'completed') backend.markCompleted(TOKEN_A, sessionId, allAnswers(seeded.state.session, 20));
    const env = makeEnv(backend, storage, TOKEN_A);
    const state = await env.WenyanV2.start();
    const resetRequests = backend.requests.slice(1);
    assert.equal(resetRequests.length, 2, expectedCode);
    assert.equal(resetRequests[0].body.sessionId, sessionId, expectedCode);
    eq(resetRequests[1].body, { token: TOKEN_A }, expectedCode);
    assert.notEqual(state.session.sessionId, sessionId, expectedCode);
    eq(state.answers, [], expectedCode);
    assert.equal(state.questionIndex, 0, expectedCode);
    assert.equal(storage.get(CACHE_KEY), null, expectedCode);
    const savedBackend = backend;
    // Confirm the server classified the old session exactly as expected.
    const old = savedBackend.users.get(TOKEN_A).sessions.get(sessionId);
    if (kind === 'bank') assert.equal(old.bankVersion, 'bank-old-version');
    if (kind === 'expired') assert.equal(old.status, 'expired');
    if (kind === 'completed') assert.equal(old.status, 'completed');
  }
});

test('twenty saves plus complete uses only POST, clears cache on confirmed success, and reports idempotent replay as success', async () => {
  const backend = new FakeBackend();
  const storage = createStorage();
  const env = makeEnv(backend, storage, TOKEN_A);
  const state = await env.WenyanV2.start();
  const answers = allAnswers(state.session, 15);
  for (let i = 0; i < 20; i++) {
    assert.equal(env.WenyanV2.save(state.session, answers.slice(0, i + 1), i + 1), true);
  }
  assert.equal(backend.requests.length, 1);
  const cache = JSON.parse(storage.get(CACHE_KEY));
  assert.equal(cache.questionIndex, 20);
  assert.equal(cache.answers.length, 20);

  const result = await env.WenyanV2.complete(state.session, answers, state.session.revision);
  assert.equal(result.ok, true);
  assert.equal(result.idempotentReplay, false);
  eq(result.summary, { total: 20, correct: 15, percent: 75 });
  assert.equal(result.revision, 1);
  assert.equal(storage.get(CACHE_KEY), null);
  assert.equal(backend.requests.length, 2);
  assert.equal(backend.requests.every(r => r.method === 'POST'), true);
  assert.equal(backend.requests.some(r => r.path === '/progress' || r.path === '/report'), false);
  assert.equal(backend.requests[1].path, '/session/complete');
  eq(Object.keys(backend.requests[1].body).sort(), ['answers', 'revision', 'sessionId', 'token']);
  assert.equal(backend.requests[1].body.revision, 0);
  assert.equal(backend.requests[1].body.sessionId, state.session.sessionId);
  eq(backend.requests[1].body.answers, answers);
  assert.equal(backend.applyCount, 1);
  assertNoTokenInStorage(storage, [TOKEN_A]);
});

test('lost completion response preserves all 20 answers and retry is idempotent, applies once, then clears cache', async () => {
  const backend = new FakeBackend();
  const storage = createStorage();
  const env = makeEnv(backend, storage, TOKEN_A);
  const state = await env.WenyanV2.start();
  const answers = allAnswers(state.session, 12);
  for (let i = 0; i < 20; i++) {
    assert.equal(env.WenyanV2.save(state.session, answers.slice(0, i + 1), i + 1), true);
  }
  backend.nextCompleteFault('process_then_network');
  await assert.rejects(env.WenyanV2.complete(state.session, answers, 0), e => e.code === 'network_error');
  assert.equal(backend.applyCount, 1);
  const preserved = JSON.parse(storage.get(CACHE_KEY));
  assert.equal(preserved.questionIndex, 20);
  eq(preserved.answers, answers);

  const replay = await env.WenyanV2.complete(state.session, answers, 0);
  assert.equal(replay.ok, true);
  assert.equal(replay.idempotentReplay, true);
  assert.equal(replay.revision, 1);
  eq(replay.summary, { total: 20, correct: 12, percent: 60 });
  assert.equal(backend.applyCount, 1, 'server progression must be applied exactly once');
  assert.equal(backend.users.get(TOKEN_A).revision, 1);
  assert.equal(storage.get(CACHE_KEY), null);
  assertNoTokenInStorage(storage, [TOKEN_A]);
});

test('network, HTTP 443, invalid JSON, timeout and revision_conflict errors preserve answers; manual retry succeeds', async () => {
  const faults = [
    ['network', 'network_error', 60, null],
    ['http443', 'invalid_server_response', 60, 443],
    ['invalid_json', 'invalid_server_response', 60, 200],
    ['timeout', 'network_error', 1, null]
  ];
  for (const [fault, expectedCode, timeoutAfterMs, expectedStatus] of faults) {
    const backend = new FakeBackend();
    const storage = createStorage();
    const env = makeEnv(backend, storage, TOKEN_A, { timeoutAfterMs });
    const state = await env.WenyanV2.start();
    const answers = allAnswers(state.session, 8);
    for (let i = 0; i < 20; i++) {
      assert.equal(env.WenyanV2.save(state.session, answers.slice(0, i + 1), i + 1), true);
    }
    backend.nextCompleteFault(fault);
    await assert.rejects(env.WenyanV2.complete(state.session, answers, 0), e => {
      assert.equal(e.code, expectedCode, fault);
      if (expectedStatus !== null) assert.equal(e.status, expectedStatus, fault);
      if (fault === 'timeout') assert.equal(e.timeout, true);
      return true;
    });
    const preserved = JSON.parse(storage.get(CACHE_KEY));
    assert.equal(preserved.questionIndex, 20, fault);
    eq(preserved.answers, answers, fault);
    assert.equal(backend.applyCount, 0, fault);

    const retried = await env.WenyanV2.complete(state.session, answers, 0);
    assert.equal(retried.ok, true, fault);
    assert.equal(retried.idempotentReplay, false, fault);
    assert.equal(retried.revision, 1, fault);
    assert.equal(backend.applyCount, 1, fault);
    assert.equal(storage.get(CACHE_KEY), null, fault);
    assert.equal(backend.requests.every(r => r.method === 'POST'), true, fault);
  }

  // revision_conflict: another writer moved the user revision; retry with the server-provided currentRevision.
  const backend = new FakeBackend();
  const storage = createStorage();
  const env = makeEnv(backend, storage, TOKEN_A);
  const state = await env.WenyanV2.start();
  const answers = allAnswers(state.session, 9);
  for (let i = 0; i < 20; i++) {
    assert.equal(env.WenyanV2.save(state.session, answers.slice(0, i + 1), i + 1), true);
  }
  backend.bumpRevision(TOKEN_A);
  let conflict;
  await assert.rejects(env.WenyanV2.complete(state.session, answers, 0), e => {
    conflict = e;
    return e.code === 'revision_conflict';
  });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.currentRevision, 1);
  const preserved = JSON.parse(storage.get(CACHE_KEY));
  assert.equal(preserved.questionIndex, 20);
  eq(preserved.answers, answers);
  assert.equal(backend.applyCount, 0);

  const retried = await env.WenyanV2.complete(state.session, answers, conflict.currentRevision);
  assert.equal(retried.ok, true);
  assert.equal(retried.idempotentReplay, false);
  assert.equal(retried.previousRevision, 1);
  assert.equal(retried.revision, 2);
  assert.equal(backend.applyCount, 1);
  assert.equal(storage.get(CACHE_KEY), null);
});

test('expired session during completion clears cache and never reports success', async () => {
  const backend = new FakeBackend();
  const storage = createStorage();
  const env = makeEnv(backend, storage, TOKEN_A);
  const state = await env.WenyanV2.start();
  const answers = allAnswers(state.session, 20);
  for (let i = 0; i < 20; i++) {
    assert.equal(env.WenyanV2.save(state.session, answers.slice(0, i + 1), i + 1), true);
  }
  backend.expireSession(TOKEN_A, state.session.sessionId);
  await assert.rejects(env.WenyanV2.complete(state.session, answers, 0), e => e.code === 'session_expired');
  assert.equal(storage.get(CACHE_KEY), null);
  assert.equal(backend.applyCount, 0);
});

test('complete rejects malformed server success payload and preserves cache for safe retry', async () => {
  const backend = new FakeBackend();
  const storage = createStorage();
  const env = makeEnv(backend, storage, TOKEN_A);
  const state = await env.WenyanV2.start();
  const answers = allAnswers(state.session, 5);
  for (let i = 0; i < 20; i++) {
    assert.equal(env.WenyanV2.save(state.session, answers.slice(0, i + 1), i + 1), true);
  }
  const originalHandle = backend.handle.bind(backend);
  backend.handle = function patched(pathname, body) {
    if (pathname === '/session/complete') {
      const res = originalHandle(pathname, body);
      if (res.status === 200) return ok(200, { ok: true, sessionId: res.body.sessionId });
      return res;
    }
    return originalHandle(pathname, body);
  };
  await assert.rejects(env.WenyanV2.complete(state.session, answers, 0), e => e.code === 'invalid_server_response');
  const preserved = JSON.parse(storage.get(CACHE_KEY));
  assert.equal(preserved.questionIndex, 20);
  eq(preserved.answers, answers);
  assert.equal(backend.applyCount, 1);
  // Server already applied it; the next retry receives a complete idempotentReplay payload and clears cache.
  backend.handle = originalHandle;
  const replay = await env.WenyanV2.complete(state.session, answers, 0);
  assert.equal(replay.idempotentReplay, true);
  assert.equal(storage.get(CACHE_KEY), null);
});
