/* Wenyan V2 browser adapter. No token is persisted. No V1 API calls. */
(function (root) {
  'use strict';

  const KEY = 'wenyan.v2.pending';
  const API = 'https://jealous-mockingbird-d5bne38576d9-1515092565.ap-shanghai.app.tcloudbase.com/quiz-v2';
  const MAX_AGE = 7 * 24 * 60 * 60 * 1000;
  const TIMEOUT_MS = 15000;
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const BANK_RE = /^bank-[0-9a-f]{16}$/;
  const TERMINAL_START = ['session_not_found', 'session_expired', 'session_bank_outdated', 'session_already_completed'];
  const TERMINAL_COMPLETE = ['session_expired', 'session_bank_outdated', 'session_not_found'];

  function apiError(code, extra) {
    return Object.assign(new Error(code), { code }, extra || {});
  }

  function getToken() {
    const t = new URL(location.href).searchParams.get('token');
    if (!t || !/^[A-Za-z0-9_-]{8,128}$/.test(t)) throw apiError('invalid_token');
    return t;
  }

  function clear() {
    try { localStorage.removeItem(KEY); } catch (_) {}
  }

  function validStoredAnswers(answers) {
    if (!Array.isArray(answers) || answers.length > 20) return false;
    for (const a of answers) {
      if (!a || typeof a !== 'object' || Array.isArray(a)) return false;
      if (Object.keys(a).length !== 2 || typeof a.qid !== 'string' || typeof a.selected !== 'string') return false;
    }
    return true;
  }

  function validCache(x) {
    if (!x || typeof x !== 'object' || Array.isArray(x)) return false;
    if (typeof x.sessionId !== 'string' || !UUID_RE.test(x.sessionId)) return false;
    if (typeof x.bankVersion !== 'string' || !BANK_RE.test(x.bankVersion)) return false;
    if (!Number.isInteger(x.questionIndex) || x.questionIndex < 0 || x.questionIndex > 20) return false;
    if (!validStoredAnswers(x.answers) || x.answers.length !== x.questionIndex) return false;
    if (!Number.isFinite(x.expiresAtMs) || !Number.isFinite(x.savedAt)) return false;
    if (Date.now() > x.expiresAtMs || Date.now() - x.savedAt > MAX_AGE) return false;
    return true;
  }

  function load() {
    try {
      const raw = localStorage.getItem(KEY);
      if (!raw) return null;
      let x;
      try { x = JSON.parse(raw); } catch (_) { clear(); return null; }
      if (!validCache(x)) { clear(); return null; }
      return {
        sessionId: x.sessionId,
        bankVersion: x.bankVersion,
        questionIndex: x.questionIndex,
        answers: x.answers.map(a => ({ qid: a.qid, selected: a.selected })),
        expiresAtMs: x.expiresAtMs,
        savedAt: x.savedAt
      };
    } catch (_) {
      clear();
      return null;
    }
  }

  function save(session, answers, index) {
    if (!validSession(session)) return false;
    if (!validStoredAnswers(answers) || !answersMatchSession(session, answers)) return false;
    if (!Number.isInteger(index) || index < 0 || index > 20 || answers.length !== index) return false;
    const expiresAtMs = Date.parse(session.expiresAt);
    if (!Number.isFinite(expiresAtMs) || Date.now() > expiresAtMs) return false;
    const obj = {
      sessionId: session.sessionId,
      bankVersion: session.bankVersion,
      questionIndex: index,
      answers: answers.map(a => ({ qid: a.qid, selected: a.selected })),
      expiresAtMs,
      savedAt: Date.now()
    };
    try {
      localStorage.setItem(KEY, JSON.stringify(obj));
      return true;
    } catch (_) {
      return false;
    }
  }

  function answersMatchSession(session, answers) {
    if (!validSession(session) || !validStoredAnswers(answers)) return false;
    if (answers.length > session.questions.length) return false;
    for (let i = 0; i < answers.length; i++) {
      const a = answers[i];
      const q = session.questions[i];
      if (!q || a.qid !== q.qid) return false;
      if (!q.options.includes(a.selected)) return false;
    }
    return true;
  }

  function validateCachedAnswers(cached, session) {
    if (!cached || !session) return null;
    if (session.resumed !== true) return null;
    if (cached.sessionId !== session.sessionId || cached.bankVersion !== session.bankVersion) return null;
    if (!Array.isArray(session.questions) || session.questions.length !== 20) return null;
    if (!Array.isArray(cached.answers) || cached.answers.length !== cached.questionIndex) return null;
    if (!Number.isInteger(cached.questionIndex) || cached.questionIndex < 0 || cached.questionIndex > 20) return null;
    if (!answersMatchSession(session, cached.answers)) return null;
    return {
      answers: cached.answers.map(a => ({ qid: a.qid, selected: a.selected })),
      questionIndex: cached.questionIndex
    };
  }

  function validSession(session) {
    if (!session || typeof session !== 'object' || Array.isArray(session)) return false;
    if (typeof session.sessionId !== 'string' || !UUID_RE.test(session.sessionId)) return false;
    if (typeof session.bankVersion !== 'string' || !BANK_RE.test(session.bankVersion)) return false;
    if (typeof session.revision !== 'number' || !Number.isSafeInteger(session.revision) || session.revision < 0) return false;
    if (typeof session.expiresAt !== 'string' || !Number.isFinite(Date.parse(session.expiresAt))) return false;
    if (session.userNickname !== undefined && typeof session.userNickname !== 'string') return false;
    if (!Array.isArray(session.questions) || session.questions.length !== 20) return false;
    const ids = new Set();
    for (const q of session.questions) {
      if (!q || typeof q !== 'object' || Array.isArray(q)) return false;
      if (typeof q.qid !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(q.qid) || ids.has(q.qid)) return false;
      ids.add(q.qid);
      if (typeof q.word !== 'string' || typeof q.sentence !== 'string' || typeof q.source !== 'string' || typeof q.modern !== 'string') return false;
      if (!Array.isArray(q.options) || q.options.length !== 4) return false;
      if (!q.options.every(o => typeof o === 'string') || new Set(q.options).size !== 4) return false;
      if (typeof q.answer !== 'string' || !q.options.includes(q.answer)) return false;
    }
    return true;
  }

  function validCompleteResult(result, session) {
    if (!result || typeof result !== 'object' || Array.isArray(result) || result.ok !== true) return false;
    if (result.sessionId !== session.sessionId || result.bankVersion !== session.bankVersion) return false;
    if (typeof result.idempotentReplay !== 'boolean') return false;
    if (typeof result.revision !== 'number' || !Number.isSafeInteger(result.revision) || result.revision < 0) return false;
    const summary = result.summary;
    if (!summary || typeof summary !== 'object' || Array.isArray(summary)) return false;
    if (summary.total !== 20 || !Number.isInteger(summary.correct) || summary.correct < 0 || summary.correct > 20) return false;
    if (summary.percent !== summary.correct * 5) return false;
    return true;
  }

  async function post(path, data) {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), TIMEOUT_MS) : null;
    let r;
    try {
      r = await fetch(API + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
        cache: 'no-store',
        signal: ctrl ? ctrl.signal : undefined
      });
    } catch (e) {
      if (timer) clearTimeout(timer);
      throw apiError('network_error', { timeout: !!(e && e.name === 'AbortError') });
    }
    let text;
    try {
      text = await r.text();
    } catch (_) {
      if (timer) clearTimeout(timer);
      throw apiError('invalid_server_response', { status: r.status });
    }
    if (timer) clearTimeout(timer);
    let j;
    try {
      j = text ? JSON.parse(text) : null;
    } catch (_) {
      throw apiError('invalid_server_response', { status: r.status });
    }
    if (!r.ok || !j || j.ok !== true) {
      const code = (j && typeof j.error === 'string' && j.error) || 'server_error';
      const extra = { status: r.status };
      if (code === 'revision_conflict' && j && Number.isSafeInteger(Number(j.currentRevision))) {
        extra.currentRevision = Number(j.currentRevision);
      }
      throw apiError(code, extra);
    }
    return j;
  }

  async function start() {
    const token = getToken();
    const cached = load();
    let session;
    try {
      const payload = cached ? { token, sessionId: cached.sessionId } : { token };
      session = await post('/session/start', payload);
    } catch (e) {
      if (cached && TERMINAL_START.includes(e.code)) {
        clear();
        session = await post('/session/start', { token });
      } else {
        throw e;
      }
    }
    if (!validSession(session)) throw apiError('invalid_server_response');
    const valid = validateCachedAnswers(cached, session);
    if (valid) {
      return {
        session,
        answers: valid.answers,
        questionIndex: valid.questionIndex,
        restored: valid.answers.length > 0
      };
    }
    if (cached) clear();
    return { session, answers: [], questionIndex: 0, restored: false };
  }

  async function complete(session, answers, revision) {
    const token = getToken();
    if (!validSession(session)) throw apiError('invalid_request');
    if (!validStoredAnswers(answers) || answers.length !== 20 || !answersMatchSession(session, answers)) throw apiError('invalid_answers');
    if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) throw apiError('invalid_request');
    const cleanAnswers = answers.map(a => ({ qid: a.qid, selected: a.selected }));
    let result;
    try {
      result = await post('/session/complete', {
        token,
        sessionId: session.sessionId,
        revision,
        answers: cleanAnswers
      });
    } catch (e) {
      if (TERMINAL_COMPLETE.includes(e.code)) clear();
      throw e;
    }
    if (!validCompleteResult(result, session)) throw apiError('invalid_server_response', { status: 200 });
    clear();
    return result;
  }

  root.WenyanV2 = { start, complete, save, load, clear, getToken, apiBase: API };
})(window);
