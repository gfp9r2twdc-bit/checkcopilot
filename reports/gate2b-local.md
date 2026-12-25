# Gate 2B Report — Local HTTP/PG Adapter Integration (No Cloud Deployment)

- **Delivery ID**: `gate2b-local-001`
- **Gate**: `Gate 2B` (version `0.3.0`)
- **Report time (UTC)**: `2026-12-25T15:17:04Z`
- **Repository branch / base commit**: `main` / `b5bee08e37c063c0cc6ca9f2868da972ccb706ba`
- **Node.js / npm**: `v24.19.0` / `11.17.0`
- **Local integration status**: **PASS** — all 18 tests pass against a fresh, disposable local PostgreSQL 19 database, including all required integration scenarios.
- **Target CloudBase direct-PG connectivity**: **BLOCKED / UNVERIFIED for Gate 2C** — no CloudBase access or probe was permitted in this gate; see section 7. This report does not claim production readiness.

## 1. Scope and safety boundary

This gate was local-only, per `task.md` and `manifest.json` (`production_changes_allowed=false`, `cloudbase_access_allowed=false`):

- No CloudBase API, AWS/CloudBase CLI, gateway, hosting, function, or production database calls were made. No SQL was run in CloudBase.
- No production schema was created or changed. `sql/v2-schema.sql` was executed only in a throwaway local PostgreSQL database created for tests.
- V1 source, routes, tables, frontend, and production data were not modified or called.
- `backend/questions.json` was preserved byte-for-byte from Gate 2A (794 questions, 794 unique qids, 150 words, digest unchanged).
- No real user tokens, user keys, nicknames, progress, or secrets were used; all test tokens/answers are synthetic and generated inside the test process.
- This gate was not deployed. Gate 2C has not started.

## 2. Delivery inputs and hashes

Archive: `Gate2B-delivery.zip` (6,932 bytes, SHA-256 `5d4fdbc9f777488a5da7e760c5231db82278feae71826ff4524b2df2b1ac0727`).

| Delivered file | Bytes | SHA-256 |
|---|---:|---|
| `manifest.json` | 307 | `b3e9c31090da1a4b940912698ee9372ba78eef1286015dbaa96c0ec2b5f9ff00` |
| `task.md` | 2,597 | `8bcf069bb3d75e032a253fbdd02964c8b83e4b355c8c97c1fc808b015537292f` |
| `backend/index.js` | 8,368 | `33be4c50164fcc54ac576880f066eaae6c155624ad4aa3f9608f33b328522964` |
| `backend/package.json` | 197 | `cdf9cf7745c55ba249e7b2e92a1fa096e8b95d94cc24889091a0c41fa21e6fc6` |
| `sql/v2-schema.sql` | 1,425 | `52415136524169fecd7a09210786bfeae29bfefc7d174d20ed3bd121887caabd` |
| `tests/http.test.js` | 562 | `19c755cb81be463d49c8c2b248a39e928ac91b7c52d730354fd433a709cdcc65` |

## 3. Committed integration files and final hashes

| File | Bytes | SHA-256 | State |
|---|---:|---|---|
| `backend/core.js` | 3,686 | `d6ae46e0007d63550da8a7af55e1cb3b3536c291ad3101f109dad6583db5aacd` | Updated V2 core |
| `backend/index.js` | 10,464 | `00a91e850c275b5278b998724d56f097db070d494b35ca9a1dedb32a09683c24` | Integrated and hardened V2 adapter |
| `backend/package.json` | 197 | `cdf9cf7745c55ba249e7b2e92a1fa096e8b95d94cc24889091a0c41fa21e6fc6` | Delivered V2, unchanged |
| `backend/questions.json` | 300,122 | `ae74720157a0fb38fcf9ce09829c81014b1e4653668c3983332567de3d90f3a0` | Preserved Gate 2A bank, unchanged |
| `sql/v2-schema.sql` | 1,425 | `52415136524169fecd7a09210786bfeae29bfefc7d174d20ed3bd121887caabd` | Delivered proposal, unchanged; not executed in CloudBase |
| `tests/http.test.js` | 562 | `19c755cb81be463d49c8c2b248a39e928ac91b7c52d730354fd433a709cdcc65` | Delivered V2, unchanged |
| `tests/selection.test.js` | 1,905 | `04f95cc343fdf467fdbf95db5b6af8764d7c0511613033db182875b1bd0da9d0` | Added core regression tests |
| `tests/http.integration.test.js` | 32,377 | `3054b9522b3b4c208cb6a839c3e917390a9c47f287d3d486736d6aea3fd375fb` | Added disposable-PG HTTP integration tests |
| `reports/gate2b-local.md` | — | — | This report |

Existing `tests/core.test.js` and `tests/bank.test.js` were preserved unchanged. `backend/node_modules/` and the generated `backend/package-lock.json` were not committed. No raw V1 source, backups, decrypted archives, temp harnesses, task archives, or disposable database files were committed.

## 4. Findings and V2 fixes made during review

| Area | Finding / fix |
|---|---|
| RNG boundary (`core.js`) | Changed the exact V1-parity boundary from `if (roll < 0)` to `if (roll <= 0)`. Deterministic regression tests cover `0.05 * 20` landing on `q_0`, `0.25 * 20` landing on `q_4`, and just-below/just-above values. |
| Short bank / pool (`core.js`) | `pick` now throws `bank_pool_too_small` for a non-array bank, a bank shorter than 20, or an exhausted pool instead of looping forever. |
| Malformed progress (`core.js`) | `pick` tolerates a malformed non-array `progress.last` as an empty exclusion list; existing defensive `weight` handling for negative/non-numeric state values is preserved and tested. |
| Idempotent replay (`index.js`) | Replaced JSON-string comparison of graded answers against PostgreSQL JSONB (`s.answers`) with field-wise comparison of `qid` and `selected` after strict answer-shape validation. This avoids false `409 session_already_completed` responses caused by JSONB key-order differences while still rejecting changed answers. |
| Expiration (`index.js`) | Expiration is evaluated with database time via `expires_at <= now()` (not the Node clock). Both `complete` and explicit-session-ID `start` persist the `issued -> expired` transition before returning `409 session_expired`; non-explicit `start` expires stale issued sessions before selecting or creating one. |
| Routing / method handling (`index.js`) | Route lookup uses `Object.hasOwn` (prototype names such as `constructor` return `404 not_found`). Known routes with the wrong method return `405 method_not_allowed` plus `Allow`, not `404`. Only paths with prefix `/quiz-v2/` are considered. |
| Request validation (`index.js`) | JSON bodies require `application/json`, are capped at 65,536 bytes by both declared and streamed length, and reject non-object/array JSON. Unknown fields, missing fields, invalid token, invalid UUID, fractional/negative revision, wrong answer count/order and invalid options return safe codes. |
| Safe errors (`index.js`) | Error responses expose only `{ok:false,error}` (plus `currentRevision` for revision conflicts). Tokens, user keys, SQL, connection strings and stack traces are not returned. Internal errors log only the error name. |
| Connection cleanup (`index.js`) | Transactions always release clients; rollback failure marks the client for destroy instead of leaking it. Added an idle pool error listener and exported `close()` for graceful shutdown/tests. Integration tests assert zero `idle in transaction` sessions after errors and concurrency. |
| SQL injection (`index.js`) | All SQL values are passed as parameters; no user input is interpolated into SQL. |
| CORS / credentials / headers (`index.js`) | No `Access-Control-Allow-Origin` or `Access-Control-Allow-Credentials` headers are emitted and no cookies are set. Responses send JSON UTF-8 with `Cache-Control: no-store, no-cache, must-revalidate`, `Pragma: no-cache`, and `X-Content-Type-Options: nosniff`. |
| `/report` exposure (`index.js`) | `GET /quiz-v2/report` returns only `qid`, `word`, `sentence`, `source` per question plus progress/report metadata. `answer`, `options`, and `modern` are excluded; this is asserted against all 794 questions and raw response text. |
| Ownership / bank version (`index.js`) | Session queries scope by both hashed `user_key` and `session_id`; foreign sessions return `404 session_not_found` without creating a user row. Stale `bank_version` returns `409 session_bank_outdated` and blocks completion; a new session replaces the stale issued session. |
| Schema / TTL (`sql/v2-schema.sql`) | Confirmed schema proposal uses 7-day default TTL and adapter explicitly inserts `now() + interval '7 days'`. Local integration measured `expires_at - issued_at = 604800` seconds. No schema change was required or made. |

## 5. Local test commands and results

### Install (`backend/`)

`npm install --no-audit --no-fund` -> exit `0` (first run added 14 packages; final rerun reported "up to date"). `npm ls pg --depth=0` -> `pg@8.23.1`.

### Root unit/default test command (`node --test tests/*.test.js`)

Run from repository root without disposable-DB environment variables -> exit `0`:

```text
tests 18
pass 10
fail 0
skipped 8
```

The 8 skipped tests are the integration suite; they skip unless `V2_TEST_DATABASE_URL` and `V2_TEST_DISPOSABLE=1` are explicitly set. This run alone is not counted as acceptance.

### Root integration test command against disposable local PostgreSQL

A throwaway PostgreSQL `19.0` instance from `embedded-postgres@19.0.0-beta.20` / `@embedded-postgres/windows-x64` was started on `127.0.0.1:55432` outside the repository, with a fresh `v2_test` database. `sql/v2-schema.sql` was applied only to that disposable database; `V2_TEST_DATABASE_URL` pointed to it and `V2_TEST_DISPOSABLE=1` was set. Then, from repository root:

`node --test tests/*.test.js` -> exit `0`:

```text
tests 18
suites 0
pass 18
fail 0
cancelled 0
skipped 0
todo 0
duration_ms 1443.6501
```

Passing test names:

1. `actual 794-question bank validates and matches Gate 1 digest`
2. `actual bank selection respects exclusion, fallback, uniqueness, and word cap`
3. `bank and selection`
4. `grade and merge`
5. `reject malformed`
6. `GET progress/report are read-only and report exposes only approved metadata`
7. `start issues one seven-day session, resumes it on retry/explicit id, and never writes progress`
8. `complete is atomic, revision conflicts write nothing, and replay is idempotent`
9. `expired sessions transition to expired, reject completion, and are replaced by start`
10. `bank version and ownership guards reject stale or foreign sessions`
11. `concurrent completion applies exactly one progression and replays/conflicts safely`
12. `HTTP validation rejects bad paths, methods, media types, payloads and never echoes tokens`
13. `no handler transaction is left idle after errors and concurrent requests`
14. `selection boundary uses V1 inclusive rule after patch`
15. `progress merge never mutates input`
16. `selection uses the V1 inclusive RNG cumulative boundary`
17. `selection rejects a bank pool shorter than 20 instead of hanging`
18. `malformed progress remains defensively tolerated`

The disposable database was stopped and its data directory removed after the run.

## 6. Acceptance coverage evidence

| Gate 2B acceptance / review item | Result | Evidence in local integration run |
|---|---|---|
| Start and resume | **PASS** | Start issues one UUID session with 20 unique bank questions, 7-day TTL, and revision 0; repeated start without ID and explicit-ID start both resume the same session without extra rows or progress writes. |
| Completion | **PASS** | Completing 15/20 writes graded answers and summary `{total:20,correct:15,percent:75}`, advances revision `0 -> 1`, updates progress and marks session `completed` atomically. |
| Duplicate completion (response-loss replay) | **PASS** | Same answers replayed (including after completion) return `200` with `idempotentReplay:true`, same `completedAt`, revision 1, and unchanged progress/rows. |
| Changed replay | **PASS** | Different answers for a completed session return `409 session_already_completed`; no progress, completion time, or summary changes. |
| Revision conflict | **PASS** | Completing with stale/wrong revision returns `409 revision_conflict` with `currentRevision:0`; session remains `issued`, progress/revision unchanged. Frontend must preserve pending answers on this response. |
| Concurrent completion | **PASS** | Four concurrent identical completions produce exactly one fresh write (`idempotentReplay:false`) and three replays (`idempotentReplay:true`), one progression, same timestamp. Two concurrent different-answer completions produce one `200` and one `409 session_already_completed`, with exactly one progression. |
| Expiration | **PASS** | Forced past-expiry sessions return `409 session_expired` on complete (status persisted as `expired`, no write), repeated complete, explicit-ID start, and are replaced on new start; stale non-explicit start also marks old session expired before creating a fresh one. |
| Bank version / ownership | **PASS** | Stale `bank_version` returns `409 session_bank_outdated` and does not complete; replacement start expires stale session. Foreign user/session combos return `404 session_not_found` with no user row created. |
| `/report` filtering | **PASS** | Returns all 794 questions with keys exactly `qid,word,sentence,source`; raw response contains none of `answer`, `options`, or `modern`; no token/key echoed. |
| Protocol/security | **PASS** | Bad prefixes, unknown/prototype paths, wrong methods, OPTIONS, wrong media type, malformed/non-object JSON, >64 KiB payload, extra/missing fields, bad token/UUID/revision/answers/options all rejected with safe statuses and no token/SQL/stack leakage; no CORS or credentials headers; no idle-in-transaction connections left. |
| Core RNG boundary, short-bank guard, malformed progress | **PASS** | Deterministic boundary tests at `0.0499`, `0.05`, `0.0501`, `0.25`; 19-question and null banks throw `bank_pool_too_small`; malformed `last`/state tolerated. |

## 7. Target CloudBase direct-PG connectivity (Gate 2C prerequisite)

The adapter uses a direct `pg` `Pool` via `V2_DATABASE_URL` (and optional strict TLS via `V2_PG_SSL=true`). Per Gate 2B instructions, this connection method must be confirmed against the target CloudBase environment before any deployment.

- Platform documentation reviewed (external docs only; no CloudBase API calls) describes direct `pg` connections from cloud functions, but availability depends on the database instance/network shape (for example, `SHARED` instances use SDK/gateway access, while `DEDICATED` instances provide a TCP host) plus VPC/network/SSL/CA and role permissions.
- The target environment `jealous-mockingbird-d5bne38576d9` was **not probed or verified** because `cloudbase_access_allowed=false`. Its instance type, direct TCP host, SSL/CA requirements, network reachability from the cloud function runtime, and least-privilege DB role remain unconfirmed.
- Therefore **Gate 2C deployment connectivity is BLOCKED / UNVERIFIED**, not failed. This local PASS does not establish production readiness.
- If direct `pg` connectivity is unavailable in the target runtime, Gate 2C should use a **server-side RPC** approach (for example, a CloudBase function/RPC endpoint that performs the same transactional progress update and session transition server-side). Do **not** replace it with unsafe REST read-modify-write from the client or function; preserve row locking, atomic progress/session update, revision conflict and idempotent replay semantics.
- Before Gate 2C, confirm the CloudBase connection method and credentials/role, certificate handling (strict TLS is enabled by `V2_PG_SSL=true`; custom CA may require runtime trust configuration), and that `sql/v2-schema.sql` is applied by an approved migration procedure only.

The audited V1 `quiz-api`/`wechat_gateway` backup was inspected locally only to confirm it uses CloudBase HTTP/PostgREST endpoints rather than direct `pg`; no V1 source was modified or committed and no V1 endpoint was called.

## 8. Schema and status transition notes

`sql/v2-schema.sql` (unchanged proposal, not applied to CloudBase) defines:

- `public.quiz_kv_v2`: hashed user key primary key (`quiz:progress:<64 hex>` check), JSONB progress (revision mirrored in `revision`), timestamps, nickname.
- `public.quiz_sessions_v2`: UUID primary key, FK to user, status in `issued|completed|expired`, 20 non-null question IDs, bank version, `issued_at`, `expires_at` default `now() + interval '7 days'`, completion fields, consistency check between status and completion fields, and a partial unique index enforcing at most one `issued` session per user.

Adapter status rules verified by integration tests:

- `issued -> completed`: only via `complete`, atomically with progress update and revision advance under row locks.
- `issued -> expired`: persisted when `expires_at <= now()` on `complete` or `start`; subsequent completion/replay of that session returns `session_expired`.
- `completed`: never transitions back; identical replay returns stored summary/progress metadata, changed replay returns `session_already_completed`.
- `expired`: never completes; new `start` creates a replacement session.
- Revision conflict and bank-version errors leave `issued` state and progress unchanged (no partial write). Transaction lock order is `quiz_kv_v2` then `quiz_sessions_v2` in both `start` and `complete`.

## 9. Browser storage policy confirmation for frontend gate

The frontend gate must implement this exact policy (not yet implemented in this gate):

- `localStorage` may contain only the opaque **session ID**, current question **index**, **selected answers**, **bank version**, and **expiry**.
- Never store the token, nickname, user key, or any derived user key in `localStorage`.
- Clear stored session state on completion, expiry, or user switch.
- On `409 revision_conflict`, preserve the user's pending answers client-side and offer a manual retry rather than discarding them; on `409 session_expired` / `409 session_bank_outdated`, clear/restart per the session policy; on duplicate completion replay, accept idempotent success metadata.

## 10. Gate 2B acceptance checklist

| Requirement | Status | Evidence |
|---|---|---|
| V2 files integrated; bank preserved; V1 untouched | **PASS** | V2 adapter/schema/tests integrated; `backend/questions.json` hash unchanged; no V1 changes |
| `core.js` inclusive RNG boundary, deterministic test, defensive malformed progress, short-bank guard | **PASS** | Code diff + `tests/selection.test.js` + delivery tests pass |
| `npm install` in `backend` and root `node --test tests/*.test.js` run | **PASS** | npm exit 0, `pg@8.23.1`; unit run 10 pass / 8 skipped; disposable-PG run 18 pass / 0 skipped |
| Protocol/security review and fixes | **PASS** | Findings in section 4; HTTP/security integration tests pass |
| Disposable local PostgreSQL integration for all required scenarios | **PASS** | Section 6 matrix: start/resume, completion, duplicate completion, changed replay, expiration, revision conflict, concurrent completion all pass |
| Seven-day TTL, status transitions, replay, revision conflict, safe errors, cleanup, parameterized SQL, CORS/credentials | **PASS** | Verified in code review and integration tests; no CORS/credentials headers; 0 idle-in-transaction |
| `/report` only `qid,word,sentence,source` + progress metadata | **PASS** | 794 questions checked key-by-key and raw text; forbidden fields absent |
| Target CloudBase direct-PG connection method confirmed or blocked | **BLOCKED / UNVERIFIED for Gate 2C** | No CloudBase access permitted; documented in section 7 with server-side RPC fallback |
| Frontend storage policy confirmed | **PASS** | Section 9 records exact policy; frontend implementation deferred |
| Report written; only V2 source/schema/tests/report committed; no secrets/user data | **PASS** | This report; commit scope in section 3/11; temp cleanup performed |
| No CloudBase schema creation, deployment, V1 API calls, migration, or Gate 2C start | **PASS** | No CloudBase calls or writes; disposable DB only |

**Gate 2B local result: PASS** (local integration against disposable PostgreSQL only; no production readiness claim). Gate 2C deployment remains blocked on explicit approval and verification of target CloudBase direct-PG/RPC connectivity.

## 11. Commit scope and next gate

Committed V2 artifacts only: `backend/core.js`, `backend/index.js`, `backend/package.json`, `sql/v2-schema.sql`, `tests/http.test.js`, `tests/selection.test.js`, `tests/http.integration.test.js`, `reports/gate2b-local.md`. Existing Gate 2A artifacts (`backend/questions.json`, `tests/core.test.js`, `tests/bank.test.js`, prior reports) remain intact.

Not committed: `backend/node_modules/`, generated `backend/package-lock.json`, decrypted V1 backup, delivery archive/task docs, disposable PostgreSQL binaries/data, logs, or any secrets/user data. Temporary decrypted and disposable-DB artifacts were removed after verification.

Gate 2C (separate approval required) must first resolve target CloudBase connectivity (direct `pg` TCP/TLS vs server-side RPC), apply the schema through an approved migration, integrate gateway/routes, and only then consider frontend storage/conflict handling. V1 stays unchanged and real users remain blocked until later gates.
