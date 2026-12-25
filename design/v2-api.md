# V2 API Contract (Design-Only, Gate 1-PG)

Status: proposed contract for Gate 2 implementation. This document does not deploy or call any production write endpoint.

## 1. Scope, route, and isolation

- Environment: same existing CloudBase PostgreSQL environment `jealous-mockingbird-d5bne38576d9` (`ap-shanghai`).
- Function: new `quiz-api-v2` (V1 `quiz-api` is not reused or modified).
- Tables: `public.quiz_kv_v2` and `public.quiz_sessions_v2` only (see `design/v2-schema.sql`). V1 `public.quiz_kv` is never written or read by V2.
- Static site prefix: new `/v2-test/index.html` and `/v2-test/report.html`. V1 root site and `/nov29/` files are not modified.
- Gateway route proposal: `/quiz-v2` -> `quiz-api-v2`, with path transmission enabled. The function strips only an exact `/quiz-v2` or `/quiz-v2/*` prefix and rejects every other path. It must never forward to V1 `/quiz`, `/progress`, or `/session`.
- Base URL shape: `https://<existing-gateway-host>/quiz-v2`.
- Logical isolation only: V1 and V2 share the same environment/PostgreSQL instance. No real users until Gate 6 verification.

Endpoint summary:

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/quiz-v2/session/start` | Resume or issue one 20-question session. |
| `POST` | `/quiz-v2/session/complete` | Submit 20 answers once; atomically update progress + session. |
| `GET` | `/quiz-v2/progress` | Read current progress and nickname; read-only. |
| `GET` | `/quiz-v2/report` | Read 794-point report metadata + state in one request; read-only. |

No legacy GET write endpoint exists in V2. `POST /session/start` and `POST /session/complete` are the only V2 write endpoints.

## 2. Common conventions

### 2.1 Token handling and user key

- Token comes from the page URL as in V1: `?token=<opaque-token>`.
- Token validation is identical to V1: string matching `^[A-Za-z0-9_-]{8,128}$`.
- User key derivation is identical to V1:
  `user_key = "quiz:progress:" + sha256_hex_utf8(token)`.
  Raw token is never stored in the database, returned in responses, or written to logs.
- GET requests pass `token` in the query string. POST requests pass `token` in the JSON body, not in the URL query string.
- Never log request URLs containing `token`, request bodies, SQL parameters, or stack traces that include them.

### 2.2 HTTP and JSON

- Request POST bodies: `Content-Type: application/json`, UTF-8 JSON object, maximum 65,536 bytes.
- All responses: `Content-Type: application/json; charset=utf-8`, `Cache-Control: no-store, no-cache, must-revalidate`, `Pragma: no-cache`.
- Only documented fields are accepted. Unknown fields and malformed JSON are rejected.
- Errors use `{"ok":false,"error":"<code>","message":"<safe text>"}` plus optional safe fields such as `currentRevision`. Never include token, `user_key`, SQL text, database errors, or other users' data.
- Timestamps are UTC ISO-8601 strings returned from PostgreSQL `timestamptz`.
- `revision` is a non-negative integer owned by the server. After V2 writes, row `revision`, top-level `revision`, and `progress.rev` are equal and monotonic.

### 2.3 V1-compatible progress JSON

`quiz_kv_v2.progress` keeps the V1 shape exactly:

```json
{
  "v": 1,
  "rev": 0,
  "sessions": 0,
  "total": 0,
  "correct": 0,
  "last": [],
  "q": {}
}
```

- `last`: last completed session's 20 qids in issued order; maximum 20 entries.
- `q`: map `qid -> [correct, wrong, streak]`; absent qid means `[0,0,0]`.
- No per-question rows are added to PostgreSQL for progress.
- A future data copy from V1 maps `quiz_kv.kv_key -> quiz_kv_v2.user_key`, `kv_value -> progress`, and copies `revision`, `created_at`, `updated_at`, `user_nickname`. It is not performed in Gate 1-PG or Gate 2 unless separately approved.

### 2.4 Nickname semantics

- Nickname is never accepted in any V2 request body.
- Existing rows preserve `user_nickname` across all V2 updates (matching V1 `saveSession` behavior). Returned `userNickname` is always a string; a stored NULL is coerced to `""`.
- `GET /progress` for a missing row does not create one and returns `"userNickname": ""` (matching V1 missing-row behavior).
- `POST /session/start` creates a missing progress row with the schema default `'匿名用户'`, and returns the stored nickname. V2 does not provide a nickname-write API.

### 2.5 Bank version and answer exposure

- The server bundles the 794-question JSON bank in `quiz-api-v2`; the client never downloads the full bank.
- Proposed current `bankVersion`: `bank-7ac8ab3e742fea73`.
  - Computation from the audited `nov29/index.html` `QUESTIONS` array in source order: canonical UTF-8 JSON (object keys sorted, no whitespace, non-ASCII unescaped), SHA-256 = `7ac8ab3e742fea73c8c50023ff5101c48d35baab0fa1700dd303671487cb4389`; use `"bank-" + first 16 hex`.
  - Gate 2 must reproduce this hash from its bundled JSON; if it differs, stop and record the new value/version rather than silently mixing banks.
- `bankVersion` format in DB/API: `^[A-Za-z0-9._-]{1,64}$`.
- `POST /session/start` responds with only the session's 20 questions, including `answer` and `modern` because the frozen UX requires instant feedback for those 20 questions. This is intentional partial exposure of the delivered 20 answers, not strong anti-cheat.
- `GET /report` returns no answers, options, sentences, sources, or `modern` text.
- Answer correctness is always recomputed server-side from the bundled bank; a client never sends a `correct` boolean to be trusted.

### 2.6 Server-side question selection

`POST /session/start` selects 20 questions on the server by replicating V1 (`nov29/index.html`):

1. Weight for qid: `st = progress.q[qid] ?? [0,0,0]`; `w = min(6, 2^st[1])`; `w = max(0.5, w * 0.75^st[2])`; return `min(6, max(0.5, w))`.
2. Exclude qids in `progress.last`. If remaining pool has fewer than 20 questions, fall back to the full bank (V1 behavior).
3. Weighted random pick without replacement. Prefer candidates whose word count so far is `< 2`; if none remain under the cap, choose from all remaining candidates.
4. Store the selected qids in issued order in `quiz_sessions_v2.question_ids`.

The server validates the bank at startup (794 records, unique qids, valid qid regex, 4 unique options, answer in options). Gate 2 unit tests must compare selection behavior with the V1 algorithm using an injected deterministic RNG; production uses a random source.

## 3. `POST /quiz-v2/session/start`

Resumes or creates one issued session. This is the first of the two normal round requests; its response includes current progress so the page does not need a separate `GET /progress` call to start a normal round.

### Request

```json
{
  "token": "synthetic_token_0001",
  "sessionId": "11111111-1111-4111-8111-111111111111"
}
```

| Field | Required | Rules |
|---|---|---|
| `token` | yes | V1 token regex. |
| `sessionId` | no | Canonical UUID of a known issued session to resume. Omit for resume-or-create behavior. |

Semantics:

- **`sessionId` present:** lock the user's progress row first, then the session row; require `session_id = $1 AND user_key = $2`. Return that exact issued session if unexpired and `bank_version = current BANK_VERSION`. Errors:
  - unknown or owned by another user -> `404 session_not_found` (same error, no ownership disclosure);
  - already completed -> `409 session_already_completed`;
  - expired (or `expires_at <= now()`) -> mark `expired` if still issued and return `409 session_expired`;
  - old bank -> `409 session_bank_outdated`.
- **`sessionId` omitted:** in one transaction insert-or-lock the `quiz_kv_v2` row, expire stale `issued` rows (`expires_at <= now()`), and inspect the user's active `issued` row:
  - if an unexpired issued row exists with current `bank_version`: return it with `resumed: true` (so retries, reloads, and cross-device starts reuse the same issued 20 questions);
  - if an issued row has an older `bank_version`: mark it `expired`, then create a new session;
  - if none exists: generate a UUIDv4 with Node `crypto.randomUUID()`, choose 20 questions server-side, insert `issued` row with `expires_at = now() + interval '24 hours'`, and return `resumed: false`.

Concurrency: `quiz_kv_v2` row lock serializes starts for a user; the partial unique index `quiz_sessions_v2_one_issued_per_user_idx` is the database backstop.

### Response `200`

```json
{
  "ok": true,
  "sessionId": "11111111-1111-4111-8111-111111111111",
  "bankVersion": "bank-7ac8ab3e742fea73",
  "revision": 0,
  "resumed": false,
  "expiresAt": "2026-12-26T13:00:00.000Z",
  "userNickname": "匿名用户",
  "progress": {
    "v": 1,
    "rev": 0,
    "sessions": 0,
    "total": 0,
    "correct": 0,
    "last": [],
    "q": {}
  },
  "questions": [
    {
      "qid": "q_example_000000001",
      "word": "示例",
      "sentence": "示例句",
      "source": "示例出处",
      "options": ["示例选项甲", "示例选项乙", "示例选项丙", "示例选项丁"],
      "answer": "示例选项甲",
      "modern": "示例现代文"
    }
  ]
}
```

Example is synthetic and shows 1 of the 20 question objects; actual `questions` length is always exactly 20, in issued order. `options` are the 4 canonical bank options; the client may shuffle a copy for display and must send back the selected option text. `resumed` is `true` when an existing issued session is returned unchanged.

Possible errors: `invalid_json` (400), `invalid_request` (400), `unsupported_media_type` (415), `payload_too_large` (413), `invalid_token` (400), `invalid_session_id` (400), `session_not_found` (404), `session_expired` (409), `session_bank_outdated` (409), `session_already_completed` (409), `method_not_allowed` (405), `internal_error` (500).

## 4. `POST /quiz-v2/session/complete`

Submits all 20 answers for a session. This endpoint is the sole V2 path that updates progress counters and revision.

### Request

```json
{
  "token": "synthetic_token_0001",
  "sessionId": "11111111-1111-4111-8111-111111111111",
  "revision": 0,
  "answers": [
    { "qid": "q_example_000000001", "selected": "示例选项甲" }
  ]
}
```

| Field | Required | Rules |
|---|---|---|
| `token` | yes | V1 token regex. |
| `sessionId` | yes | Canonical UUID of the caller's issued session. |
| `revision` | yes | Non-negative integer; expected current progress revision observed from start. |
| `answers` | yes | Array of exactly 20 objects, in the same qid order as the session's `question_ids`; each has `qid` and `selected`. |

Example above shows 1 synthetic answer for brevity; a real request must contain all 20 answers in issued order.

Validation:

- If any qid is missing, extra, duplicated, out of issued order, or malformed -> `400 invalid_answers`.
- If `selected` is not a string or is not exactly one of that question's 4 `options` -> `400 invalid_answer_option`.
- Correctness is recomputed server-side as `selected === serverBank[qid].answer`.

### Response `200`

```json
{
  "ok": true,
  "sessionId": "11111111-1111-4111-8111-111111111111",
  "bankVersion": "bank-7ac8ab3e742fea73",
  "revision": 1,
  "previousRevision": 0,
  "idempotentReplay": false,
  "completedAt": "2026-12-25T13:10:00.000Z",
  "userNickname": "匿名用户",
  "summary": { "total": 20, "correct": 17, "percent": 85 },
  "progress": {
    "v": 1,
    "rev": 1,
    "sessions": 1,
    "total": 20,
    "correct": 17,
    "last": ["q_example_000000001"],
    "q": { "q_example_000000001": [1, 0, 1] }
  }
}
```

The example is synthetic and abbreviates `last`/`q`; actual completion writes all 20 issued qids to `last` and updates all 20 states in `q`. Normal completion sets `revision = previousRevision + 1`, `progress.rev = revision`, `idempotentReplay: false`, `completedAt` = current transaction time, and `summary.percent = summary.correct * 5`.

### Idempotent replay and errors

- Repeating the same completed `sessionId` with the same normalized answers returns HTTP 200 with the stored `completedAt` and stored `summary`, no database updates, `idempotentReplay: true`, `revision` = current progress revision, `previousRevision` = current progress revision, and current `progress`. A retry after a lost response therefore never double-counts.
- Repeating a completed `sessionId` with different answers returns `409 session_already_completed`; no writes.
- `404 session_not_found`: unknown session or session belongs to a different token-derived user key; no writes.
- `409 session_expired`: status `expired`, or still issued with `expires_at <= now()`; the latter is marked `expired` in the transaction, with no progress change.
- `409 session_bank_outdated`: `session.bank_version` differs from the current server `BANK_VERSION`; no progress change.
- `409 revision_conflict`: for an issued session, request `revision` differs from the locked progress row's `revision`; response includes `currentRevision`; no writes. Completed-session replay is handled before this check.
- `400 invalid_answers`, `400 invalid_answer_option`, `400 invalid_token`, `400 invalid_session_id`, `400 invalid_json`, `400 invalid_request`, `413 payload_too_large`, `415 unsupported_media_type`, `405 method_not_allowed`, `500 internal_error`: no progression writes.

## 5. Atomic completion and concurrency design

The MySQL-style read-modify-write used by V1 is forbidden in V2. `quiz-api-v2` uses one PostgreSQL transaction for completion, with this global lock order (also used by start): **`quiz_kv_v2` row first, then `quiz_sessions_v2` row**.

Transaction steps:

1. `BEGIN`.
2. `SELECT progress, revision, user_nickname FROM public.quiz_kv_v2 WHERE user_key = $user_key FOR UPDATE;`
3. `SELECT status, question_ids, bank_version, issued_at, expires_at, completed_at, answers, summary FROM public.quiz_sessions_v2 WHERE session_id = $session_id AND user_key = $user_key FOR UPDATE;`
4. If no session row -> rollback, `session_not_found`.
5. If `status = 'completed'`: compare normalized submitted answers to stored `answers`. Same -> no writes, return idempotent 200 with current progress/revision and stored summary/completed_at. Different -> rollback/read-only, `session_already_completed`.
6. If `status = 'expired'` or (`status = 'issued'` and `expires_at <= now()`): if still issued, `UPDATE ... SET status='expired'` (no progress write), commit, return `session_expired`.
7. Check `bank_version = current BANK_VERSION`; mismatch -> no writes, `session_bank_outdated`.
8. Check request `revision = locked revision`; mismatch -> no writes, `revision_conflict` with `currentRevision`.
9. Validate answers against `question_ids` and the server bank; recompute correctness; merge into `progress` with the exact V1 rules:
   - start from locked `progress` (normalize malformed/missing `q` only defensively; keep V1 keys);
   - for each answer in issued order, read old `[correct, wrong, streak]` or `[0,0,0]`; if correct add 1 to correct and streak, else add 1 to wrong and set streak to 0; set `q[qid]`;
   - `newRevision = locked.revision + 1`; set `progress.v = 1`, `progress.rev = newRevision`; increment `sessions` by 1, `total` by 20, `correct` by the server-computed session correct count; set `last = question_ids`.
10. `UPDATE public.quiz_kv_v2 SET progress = $newProgress, revision = $newRevision, updated_at = now() WHERE user_key = $user_key AND revision = $lockedRevision;` require affected rows = 1.
11. `UPDATE public.quiz_sessions_v2 SET status = 'completed', completed_at = now(), answers = $normalizedAnswers, summary = $summary WHERE session_id = $session_id AND user_key = $user_key AND status = 'issued';` require affected rows = 1.
12. `COMMIT`; if any step/rowcount fails, rollback and return `500 internal_error` without details.

Why double count is impossible:

- `session_id` is a UUID primary key (unique).
- The session row is locked and must be `issued` to enter the mutation path; the same transaction changes it to `completed`.
- Progress and session updates commit together; any failure rolls both back.
- A unique partial index permits at most one active `issued` session per user, and start/complete serialize on the progress row, so concurrent completions of the same session block and the later one observes `completed` (idempotent or conflict).
- No client-supplied `correct` value or revision alone can cause a counter update.

## 6. `GET /quiz-v2/progress`

Read-only; never creates or updates a row.

Request: `GET /quiz-v2/progress?token=<opaque-token>`

Response `200`:

```json
{
  "ok": true,
  "bankVersion": "bank-7ac8ab3e742fea73",
  "revision": 0,
  "userNickname": "",
  "progress": {
    "v": 1,
    "rev": 0,
    "sessions": 0,
    "total": 0,
    "correct": 0,
    "last": [],
    "q": {}
  }
}
```

- Missing row: default progress above, `revision: 0`, `userNickname: ""`, `bankVersion` = current server bank version.
- Existing row: returns stored progress, row revision, stored nickname. V2 writes ensure top-level `revision` equals `progress.rev`; on read the row `revision` is authoritative.
- Errors: `400 invalid_token`, `405 method_not_allowed`, `500 internal_error`. Only `GET` is allowed; query writes (e.g. legacy `/session`) do not exist on V2.

## 7. `GET /quiz-v2/report`

One request per report page view; read-only. Designed so `report.html` bundles no `QUESTIONS` array and no answers.

Request: `GET /quiz-v2/report?token=<opaque-token>`

Response `200`:

```json
{
  "ok": true,
  "bankVersion": "bank-7ac8ab3e742fea73",
  "revision": 0,
  "totalQuestions": 794,
  "userNickname": "匿名用户",
  "questions": [
    { "qid": "q_example_000000001", "word": "示例" }
  ],
  "progress": {
    "v": 1,
    "rev": 0,
    "sessions": 0,
    "total": 0,
    "correct": 0,
    "last": [],
    "q": {}
  }
}
```

- Actual `questions` has exactly **794** entries; the example is truncated for display. Each entry contains only `qid` and `word`; `answer`, `options`, `sentence`, `source`, and `modern` are intentionally omitted.
- `questions` order is the canonical server bank array order for `bankVersion` (the audited `nov29` source order for the initial version). `qid` is immutable and never reassigned; `word` is the display label from the current bank. If a qid is added/removed/relabelled or its content changes, `bankVersion` changes.
- Report state maps `progress.q[qid]` to the same V1 display states: `n = correct + wrong`; `n===0 -> unseen`; `w>0 && s===0 -> weak`; `w>0 && s<3 -> recover`; `s>=5 -> master`; `s>=3 -> basic`; otherwise `new`. Coverage/mastery/accuracy are computed client-side from `progress` and the 794 metadata entries exactly as V1.
- `progress.q` may contain historical qids not in the current metadata (for example after a bank update); report rendering ignores those points but keeps the JSON intact for compatibility.
- Unlike V1 `report.html`, V2 report detail can show word and learning-state statistics only, not sentence/source/answer, because those fields are not sent. If sentence display is later required, add an explicit approved metadata field/version rather than re-bundling answers.
- Errors: `400 invalid_token`, `405 method_not_allowed`, `500 internal_error`. Missing progress row returns default empty progress, still with all 794 metadata entries.

## 8. Resume and browser storage policy

Server persistence: `quiz_sessions_v2` persists `session_id`, `user_key`, `question_ids` in issued order, `bank_version`, `issued_at`, `expires_at`, and `status`. It does not persist partial answers before completion.

Client identity rule: the token stays in the page URL and in JavaScript memory only. The token must never be written to `localStorage`, `sessionStorage`, cookies, IndexedDB, or logs. Browser history/address-bar URL behavior remains the same privacy exposure as V1; V2 cannot remove it while the URL token continues.

Baseline V2 client cache (for exact same-tab resume):

- Use `sessionStorage` with keys scoped to the opaque session ID:
  - `wenyan.v2.round.<sessionId>` -> `{"bankVersion":"...","questionIndex":5,"answers":[{"qid":"...","selected":"..."}],"savedAt":<epochMs>}`
  - optionally one pointer key `wenyan.v2.currentSessionId` containing only the UUID.
- Store only current-round non-identity state: question index and selected option texts (no token, no user key, no nickname, no full bank, no long-term history). Update after each answer/index change; clear the entry and pointer after successful completion or on `session_expired`/`session_not_found`/terminal 4xx.
- On page load with a cached `sessionId`, call `POST /session/start` with `{token, sessionId}`. If the server returns the same issued session and `bankVersion` matches the cache, restore `questionIndex` and `answers` exactly; otherwise discard the cache and start from the server-issued session. If no cache exists, call `POST /session/start` with `{token}` only.

Behavior matrix (must be documented in UI/tests, not claimed beyond this):

| Scenario | Expected V2 behavior |
|---|---|
| Same-tab refresh | Exact answer position resumes from `sessionStorage` + server-issued session; no new session is created. |
| Same browser, new tab / duplicated tab | New tab has its own `sessionStorage` (or copied state depending on browser). Server still returns the same active issued session; if no copied cache it re-answers from Q1. Two tabs can submit the same session; only one completion applies, the other gets idempotent replay (same answers) or `session_already_completed` (different answers). |
| Browser restart | `sessionStorage` is normally cleared. With no cache, start returns the same active issued session (same 20 questions, if unexpired) but begins at Q1 and may re-answer unsynced questions. Exact position is not promised. |
| Cross-device resume | No shared cache. The same token URL calls start; server returns the same active issued session while unexpired, beginning at Q1; unsynced questions may be re-answered; completion counts once. |
| After completion | Cache cleared; next start creates a new 20-question session because no issued session remains. |
| Issued session older than 24 hours | Start expires it and creates a new session; complete returns `session_expired` if encountered before expiry cleanup. |

Durable exact resume across browser restart is **not** achieved by the baseline without persistent client storage. If the product later requires it, the minimal addition is a narrowly scoped `localStorage` entry keyed by the opaque session ID with the same fields and a TTL aligned to session expiry, plus cleanup on completion. The privacy tradeoff is that selected answers and position remain on the device after the browser closes (relevant on shared devices). That persistent option requires explicit approval; it is not silently enabled here. Incremental server-side answer persistence would add per-answer requests and change the frozen "one complete request" design, so it is also rejected for V2 baseline.

## 9. Error codes

| HTTP | `error` | Meaning |
|---:|---|---|
| 400 | `invalid_json` | Body is not valid JSON. |
| 400 | `invalid_request` | Wrong JSON shape/field type/unknown field. |
| 400 | `invalid_token` | Token missing or fails `^[A-Za-z0-9_-]{8,128}$`. |
| 400 | `invalid_session_id` | Session ID is not a canonical UUID. |
| 400 | `invalid_answers` | Answers not exactly 20 objects matching issued qid order/set, or malformed entry. |
| 400 | `invalid_answer_option` | `selected` missing, not a string, or not one of the question's options. |
| 404 | `not_found` | Unknown route/path. |
| 404 | `session_not_found` | Unknown session or session not owned by the token-derived key. |
| 405 | `method_not_allowed` | Unsupported method on a known route. |
| 409 | `session_expired` | Session is expired or past `expires_at`. |
| 409 | `session_already_completed` | Session already completed (start resume, or complete with different answers). |
| 409 | `session_bank_outdated` | Session bank version differs from deployed server bank version. |
| 409 | `revision_conflict` | Issued completion's expected revision differs from locked progress revision; includes `currentRevision`. |
| 413 | `payload_too_large` | Request body exceeds 64 KiB. |
| 415 | `unsupported_media_type` | POST body is not `application/json`. |
| 500 | `internal_error` | Unexpected failure; rollback performed; no internal details exposed. |

## 10. Compatibility and rollout guards

1. **Separate code and configuration:** `quiz-api-v2` has its own source/config, route `/quiz-v2`, static prefix `/v2-test/`, and environment variables for table names (for example `QUIZ_V2_TABLE=quiz_kv_v2`, `QUIZ_V2_SESSIONS_TABLE=quiz_sessions_v2`). It contains no reference to `quiz_kv`, `quiz-api`, `/quiz/session`, or the V1 source directory.
2. **Route separation:** add `/quiz-v2` route without changing existing `/quiz` route or CORS configuration in Gate 1-PG. Gate 2 deployment must verify `/quiz-v2/session/start` reaches `quiz-api-v2` and V1 `/quiz` behavior is untouched.
3. **Database isolation:** V2 SQL only touches `quiz_kv_v2` and `quiz_sessions_v2`. No V1 table, index, function, route, hosting file, env var, or CORS setting is modified.
4. **Answer boundary:** full bank stays in server bundle; `/session/start` returns only current 20; `/report` returns only qid/word metadata + progress state; no endpoint returns the full bank.
5. **No real users:** V2 remains under `/v2-test/` and is not given to students until Gate 6 verification. Gate 2 tests use synthetic tokens/data only and never call V1 `/session`.
6. **Final account move:** moving V2 to another CloudBase account remains a separate later gate; this contract keeps `user_key` derivation and progress JSON compatible for a future controlled copy.
