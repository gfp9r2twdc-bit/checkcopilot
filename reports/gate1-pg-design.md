# Gate 1-PG Design Report — V2 Architecture and SQL/API Contract

- **Delivery ID**: `gate1-pg-design-001`
- **Gate**: `Gate 1-PG` (version `1.0.0`)
- **Report time (UTC)**: `2026-12-25T14:10:40Z`
- **Repository branch / base commit**: `main` / `fe90df0971e60a87b51eb82d7803172d4c495179`
- **Target environment (existing, PostgreSQL)**: `jealous-mockingbird-d5bne38576d9` (`ap-shanghai`)
- **Overall status**: **PASS** (design-only)

## 1. Scope and safety compliance

This gate was **read-only and design-only**:

- No SQL was executed; no tables, indexes, constraints, migrations, or data were created or modified.
- No CloudBase function, route, gateway, CORS, hosting file, environment variable, or production data was changed or deployed.
- No V1 endpoint was called for writes; in particular `/quiz/session` was never called.
- Only existing audited local source, Gate 0 reports, and PostgreSQL schema metadata were reviewed. No real tokens, keys, nicknames, progress content, or raw user rows were printed, logged, or committed.
- Only the three required files are added:
  - `design/v2-schema.sql`
  - `design/v2-api.md`
  - `reports/gate1-pg-design.md`
- No production source copy or backup is committed.

Deliverables are a PostgreSQL migration proposal (not run), the exact V2 HTTP JSON contract, and this design/review report. Gate 2 was not started.

## 2. Reviewed sources and hashes

Reviewed from the verified local Gate 0 encrypted source backup (`C:\Users\jeffi\Documents\wenyan-gate0-backup\20261225T122303Z\gate0-source-backup.zip.enc`, archive SHA-256 `168a4c2204078a6d446c9b193242cdb6738a3baadff7191f30b349745b3f4eb2`; decrypted only in temporary storage for read-only analysis). Paths below are entries inside that backup/manifest.

| Reviewed path | Bytes | SHA-256 |
|---|---:|---|
| `source/functions/quiz-api/index.js` | 14,863 | `95008ed1c7425b676198e65f7e08784244f39ca90e13017bd32f4d92d0e63803` |
| `source/hosting/nov29/index.html` | 252,598 | `6ce45328e3a859386f24a045819508c914fc577ec144d536266f9539e6a461ef` |
| `source/hosting/nov29/report.html` | 128,404 | `9e555f79ef5b42765b1f40b451595416dce133c7381f5818c184d568822f22ef` |
| `metadata/db_columns.json` | 748 | `269dca85905e4052a0367c62b58b2f520f0e9776def98342d1712cd43ba30b29f` |
| `metadata/db_constraints.json` | 366 | `4742b7dc7634b1f90bda61309446894c07d7ffbd7e1d0dc92675c391fb4646fb` |
| `metadata/db_indexes.json` | 385 | `48be90c279329a124f37bf5c7332e5f6c37f3de748243d979176de5893e092c5` |
| `metadata/db_row_count.json` | 264 | `7ef71fb31c8cf4664f8b25a21f21dd0249779aae80060c32788548153a270db0` |
| `metadata/db_tables.json` | 456 | `c05fdd5343983ce4e6dc1f5a105a86b415ad967c730df64472038730f1e82e28` |
| `reports/gate0-inventory.json` (repo) | 28,580 | `2ff401a3fa5c71d3635ef53fdb9cddf99cc920ef6de375ac0ebd35b79bc0cb3d` |

Task inputs: `readme.txt` (233 bytes, SHA-256 `4073059f25375afe5753d81c20741bd50ad5721d1ec09a677867241c6a6ddc38`), `Gate1-PG-delivery.zip` (2,747 bytes, SHA-256 `f01fecfc0cf80fc4f9274abc667e78db3618e8f633ce2ee7fd8afa17caf06b4d`), extracted `task.md` (SHA-256 `6b86eb593d511a16470c38fdf424693ec2156e8349772ec732dbac67d3ae5347`) and `manifest.json` (`delivery_id=gate1-pg-design-001`).

## 3. Confirmed V1 facts vs assumptions

### 3.1 Verified from V1 source and metadata

**API (`quiz-api/index.js`, hash above):**

- V1 strips `/quiz` and `/quiz/*`; `GET /quiz/progress?token=...` reads progress, while `GET /quiz/session?token=...&rev=...&r=qid:0/1,...` is a **GET write endpoint**.
- Token validation: string length 8–128 matching `^[A-Za-z0-9_-]{8,128}$`. User key: `quiz:progress:` + SHA-256 hex of raw token; raw token is not stored.
- Missing progress returns default `{v:1,rev:0,sessions:0,total:0,correct:0,last:[],q:{}}`, revision `0`, nickname `""`.
- Result parsing requires exactly 20 comma-separated `qid:0/1` pairs, qid regex `^[A-Za-z0-9_-]{1,64}$`, results 0 or 1, and no duplicate qid. `rev` is only echoed as `previousRevision`; it is **not** used for concurrency control.
- `saveSession` performs read-modify-write with no transaction/lock/CAS: per qid, state `[correct,wrong,streak]`; correct increments correct+streak, wrong increments wrong and resets streak to 0. It increments `sessions` by 1, `total` by 20, `correct` by session correct, sets `last` to received qids, increments revision, and upserts (`on_conflict=kv_key`, merge duplicates). Source comment explicitly accepts lost updates from simultaneous devices.
- Repeated `/session` calls are not idempotent and increment counters again. Nickname is never accepted in a request; existing `user_nickname` is preserved.
- Configuration read from environment variables only; no dependency in function `package.json`; error 500 body includes `err.message` (not copied into V2 contract).

**Database metadata (`db_*.json`, hashes above):**

- `public.quiz_kv` columns: `kv_key text NOT NULL`, `kv_value jsonb DEFAULT '{}'::jsonb`, `revision bigint DEFAULT 0`, `created_at timestamptz DEFAULT now()`, `updated_at timestamptz DEFAULT now()`, `user_nickname text DEFAULT '匿名用户'`.
- Primary key/unique btree index: `quiz_kv_pkey` on `kv_key`. Row count: 4 (aggregate only; no raw values inspected in this gate). Other user tables: `quiz_kv_copy` 2 rows, `wechat_jobs` 13, `wechat_state` 1; `quiz_kv_copy` lacks `user_nickname` and is not used by `quiz-api`.

**Frontend (`nov29/index.html`, `nov29/report.html`, hashes above):**

- `nov29/index.html` embeds 794 questions with fields `qid`, `word`, `sentence`, `source`, `answer`, `options` (4), `modern`; all 794 qids unique, answer in options, qid format valid. `report.html` embeds the same 794 qids with `qid`, `word`, `sentence`, `source`, `answer` (answers are exposed in V1 report).
- `questionWeight(q)`: `min(6, 2^wrong)`, `max(0.5, w*0.75^streak)`, clamped to `[0.5,6]`; missing state `[0,0,0]` gives weight 1. `pickQuestions` excludes `progress.last` (20 qids), falls back to full bank if pool < 20, picks weighted without replacement, prefers `word` count < 2 and falls back to all remaining when no candidate is under the cap.
- Normal round: page loads `GET /progress`, picks 20 locally, gives instant feedback from client-embedded answer/options/modern, then calls `GET /session` with `r=` results. There is no `localStorage`/`sessionStorage` usage in V1 pages; identity token stays in URL.
- `report.html` depends only on `GET /progress`; it uses `progress.sessions`, `total`, `correct`, `q[qid] = [correct,wrong,streak]`, and nickname. State thresholds: `n=0 -> unseen`; `w>0 && s===0 -> weak`; `w>0 && s<3 -> recover`; `s>=5 -> master`; `s>=3 -> basic`; else `new`. Map is 794 points in question array order; metrics are coverage, mastery (basic+master), and accuracy.

**Canonical bank digest computed from the audited `nov29` bank:** canonical UTF-8 JSON (sorted keys, no whitespace, non-ASCII unescaped) SHA-256 is `7ac8ab3e742fea73c8c50023ff5101c48d35baab0fa1700dd303671487cb4389`; proposed `bankVersion = "bank-7ac8ab3e742fea73"` (length 21, fits schema regex). Gate 2 must reproduce it from the bundled JSON or record an explicit new version.

### 3.2 Assumptions / not verified in this gate

- `nov29/index.html` and `nov29/report.html` are treated as the authoritative latest V1 build based on the Gate 0 deployment audit; this was not re-litigated against CloudBase in this gate.
- The V2 server bank will be built from the audited 794-question `nov29` data; any content change requires a new `bankVersion` and Gate 2 verification.
- Exact PostgreSQL server version was not queried; the proposed SQL avoids `gen_random_uuid()` extension dependence by having Node generate UUIDv4 values.
- No real progress-data copy is designed as executed work here; future mapping from `quiz_kv` is documented only as a compatibility path. The stale `quiz_kv_copy` table remains unreconciled and must not be silently merged.
- CORS/gateway behavior from Gate 0 remains as audited (not re-tested); Gate 2 must verify the new `/quiz-v2` route and `/v2-test/` hosting prefix without changing existing V1 routes/CORS.

## 4. Design decisions and deliverable summary

### 4.1 `design/v2-schema.sql` (proposal, not run)

- `public.quiz_kv_v2`: `user_key text PRIMARY KEY` (same `quiz:progress:<sha256>` derivation as V1, validated by regex), V1-compatible `progress jsonb` with the exact V1 default JSON, mirrored `revision bigint NOT NULL`, timestamps, and nullable `user_nickname` default `'匿名用户'`. No extra progress indexes beyond the PK; tiny workload (4 V1 users at audit time, expected small growth).
- `public.quiz_sessions_v2`: `session_id uuid PRIMARY KEY` (generated by `crypto.randomUUID()` in the function), `user_key` with FK to `quiz_kv_v2(user_key) ON UPDATE RESTRICT ON DELETE RESTRICT`, `status` in `issued/completed/expired`, `question_ids text[]` constrained to 20 non-null entries, `bank_version`, `issued_at`, `expires_at` (24h default), `completed_at`, optional `answers jsonb` array and `summary jsonb` object with state-shape constraints. No per-question rows.
- FK safety is confirmed for the additive V2 design: V1 has no session rows to migrate; every future V2 session is created only after the progress row exists/locks in the same transaction; future progress import order is parent first; progress rows are not deleted. The one extra index is the partial unique index `quiz_sessions_v2_one_issued_per_user_idx` on `(user_key) WHERE status='issued'` as a backstop for one active issued session per user.
- Atomic completion protocol is documented in SQL comments and API contract: `SELECT ... FOR UPDATE` on `quiz_kv_v2` then `quiz_sessions_v2` (fixed lock order), unique `session_id`, completed-state check before any counter change, server-recomputed correctness, conditional progress update with expected revision, conditional session update `WHERE status='issued'`, both committed in one transaction. Repeated identical completion is idempotent with no counter changes; changed-answer replay is rejected.
- Session lifecycle: issued sessions are reusable/resumable while unexpired and on the current bank version; stale issued sessions become `expired` before a new one is created; completed sessions never expire back into issued.

### 4.2 `design/v2-api.md` (contracts)

- New route `/quiz-v2` -> `quiz-api-v2`; endpoints `POST /quiz-v2/session/start`, `POST /quiz-v2/session/complete`, `GET /quiz-v2/progress`, `GET /quiz-v2/report`. New static prefix `/v2-test/`. No legacy GET write endpoint.
- Start returns `sessionId`, `bankVersion`, `revision`, `resumed`, `expiresAt`, `userNickname`, current `progress`, and only the current 20 question records (including `answer` and `modern` for the frozen instant-feedback UX). `resumed`/retry behavior reuses the same issued session; cross-device start receives that same session. Server-side selection replicates the verified V1 weight/exclusion/word-cap algorithm.
- Complete takes `token`, `sessionId`, expected `revision`, and exactly 20 `answers` in issued order as `{qid, selected}`. Server validates qid order/set and selected option, ignores any client correctness claim, recomputes correctness from the bundled bank, and returns `sessionId`, `bankVersion`, revision transition, `idempotentReplay`, `completedAt`, `summary`, nickname, and updated full progress.
- `GET /progress` is read-only and returns V1-compatible progress/revision/nickname; missing rows are not created.
- `GET /report` returns in one request all 794 `{qid, word}` metadata entries plus the user's progress/revision/nickname, and deliberately excludes answers, options, sentences, sources, and modern text. `report.html` therefore needs no embedded question array/answers and can still render the 794-point graph and V1 state thresholds/counts client-side. Stable qid/word metadata strategy and bank-version rules are documented.
- Error codes are explicit and safe (`invalid_token`, `invalid_session_id`, `invalid_answers`, `invalid_answer_option`, `session_not_found`, `session_expired`, `session_already_completed`, `session_bank_outdated`, `revision_conflict`, etc.) with no database internals or token/user-key leakage.

### 4.3 Resume, storage, and answer exposure

- Server persists issued session question IDs/order so the same issued 20-question session can be resumed; partial answers are not persisted server-side and no per-answer request is added.
- Baseline client uses `sessionStorage` keyed by opaque `sessionId` for only `{bankVersion, questionIndex, answers, savedAt}` (no token, no nickname, no long-term progress) plus an optional UUID pointer; cache is removed on completion/terminal errors. This gives **exact resume on same-tab refresh**.
- **Browser restart:** `sessionStorage` is normally cleared; the page calls start again, receives the same unexpired issued session, and restarts at Q1 (unsynced answers may be re-answered). Exact position is not promised.
- **Cross-device:** no cache; same token calls start, receives the same unexpired issued session, starts at Q1 and may re-answer unsynced questions; server completion still counts once.
- Durable exact resume across browser restart would require persistent client storage (minimal `localStorage` entry keyed by opaque sessionId with TTL/cleanup), with the privacy tradeoff of selected answers persisting on a shared device. It is explicitly not enabled by default and requires approval.
- Partial answer exposure is acknowledged: the current 20 answers/options/modern are sent to the client for instant feedback; the full 794-question bank is not sent and `/report` exposes no answers. This is not strong anti-cheat.

### 4.4 Isolation and rollout guards

- V2 uses distinct function (`quiz-api-v2`), tables (`quiz_kv_v2`, `quiz_sessions_v2`), static path (`/v2-test/`), and route prefix (`/quiz-v2`). V1 `quiz-api`, `quiz_kv`, `/quiz`, `/nov29/`, root site, gateway, CORS, and env vars are untouched in this gate.
- V2 code/config must not reference V1 `quiz_kv` or V1 write routes; V2 SQL in this design only targets the two new tables. Shared environment means **logical isolation only**, not infrastructure isolation.
- No real users until Gate 6 verification; synthetic tokens/data only in Gate 2 tests; final move to another CloudBase account remains a separate later gate.

## 5. Open risks and tradeoffs

1. **Partial answer exposure by design:** instant feedback requires sending the current 20 answers/options/modern to the browser; students can inspect them and this is not strong anti-cheat. The API limits exposure to 20 questions per start and omits answers from `/report`.
2. **Report detail regression:** V2 `/report` intentionally returns only qid/word metadata + progress state, so report detail cannot show V1's sentence/source/answer without a future explicit contract change. This is the cost of not bundling answers/bank in `report.html`.
3. **Resume limits:** exact position only on same-tab refresh with `sessionStorage`; browser restart/cross-device restart from Q1; two tabs may race the same session (server enforces one completion; other tab gets replay or `session_already_completed`).
4. **Token in URL/history:** URL token behavior continues from V1; tokens are never stored by V2 JS in browser storage or server DB, but browser address/history exposure remains an inherited privacy limitation.
5. **Same-environment blast radius:** V1/V2 share environment and DB credentials; logical isolation relies on separate code/config/tables and tests. Gate 2 must scan V2 source for any V1 table/endpoint references and verify V1 remains unchanged.
6. **Bank update semantics:** changing bank content changes `bankVersion`; open old-bank sessions return `session_bank_outdated` and must restart; progress qids are not migrated or pruned automatically. Gate 2 must verify the bundled canonical hash rather than assuming the proposed value.
7. **Nickname nuance:** V1 missing-row read returns `""`, while DB default is `'匿名用户'`; V2 preserves both behaviors (GET missing returns `""`; start-created row stores/returns default `'匿名用户'`) and has no nickname write API.
8. **Schema/session limits:** 24-hour issued-session TTL is a design choice to prevent abandoned sessions blocking new rounds; confirm it in Gate 2. JSONB shape is validated by app code instead of exhaustive SQL constraints to maintain V1 compatibility; duplicate qid rejection is app-level because PostgreSQL row CHECK cannot use subqueries.
9. **Unresolved V1 data anomaly:** `quiz_kv_copy` (2 rows) exists without nickname; do not merge it silently during any future migration. No real migration was tested in this gate.
10. **Operational prerequisites:** CORS/route behavior and exact PostgreSQL version were not re-tested here; Gate 2 deployment must verify `/quiz-v2` routing, JSON parsing/body limit, error redaction, and V1 non-regression.

## 6. Gate 2 coding prerequisites

1. Review and approve `design/v2-schema.sql`; only then create the two tables/indexes in a controlled migration step (do not run from this design commit). Confirm no V1 objects are altered.
2. Bundle the audited 794-question JSON inside `quiz-api-v2`; compute and assert `bankVersion` from canonical JSON (`bank-7ac8ab3e742fea73` or an explicitly recorded new value if source differs). Validate bank invariants at startup.
3. Implement `quiz-api-v2` with separate config/table names, strict `/quiz-v2` prefix stripping, JSON body limit, token hashing identical to V1, server-side V1-parity selection with injectable RNG for tests, and no V1 code/table references.
4. Implement start transaction (resume-or-create with row lock + partial unique index backstop), complete transaction (fixed lock order, `FOR UPDATE`, completed check/idempotency, server-side correctness, merged progress, conditional updates), read-only progress/report, and safe error mapping.
5. Add `/v2-test/index.html` and `/v2-test/report.html`: no embedded 794-question bank/answers; URL token only; `sessionStorage` baseline keyed by session ID; report uses one `/quiz-v2/report` request and V1 state thresholds; no token in storage.
6. Unit tests: selection weight/exclusion/word cap parity, answer validation/correctness, progress merge math, error mapping, no token leakage, report metadata contains qid/word only, bank hash check.
7. Integration tests with synthetic tokens/data only on an approved test path: repeated start returns same issued session; repeated identical complete is idempotent and does not double-count; changed-answer replay rejected; concurrent complete requests yield exactly one counter update; expired/old-bank/conflict cases; GET progress missing-row no write; V1 unchanged and no V1 `/session` call.
8. Verify gateway route `/quiz-v2` and static `/v2-test/` do not alter `/quiz`, CORS, root hosting, or V1 function. Keep V2 gated to `/v2-test/`; no real users before Gate 6.
9. Leave `design/v2-schema.sql` as proposal only in this commit; do not auto-start Gate 2 or any real-data migration.

## 7. Gate 1-PG acceptance checklist

| Acceptance item | Status | Evidence |
|---|---|---|
| Actual V1 API, progress JSON, nickname, token hashing, question fields, weighting/exclusions verified vs assumed | **PASS** | Source/metadata reviewed above; assumptions separated in section 3.2 |
| Implementable V2 SQL migration proposal (not run) with V1-compatible `quiz_kv_v2` and `quiz_sessions_v2` | **PASS** | `design/v2-schema.sql` |
| Unique user key, UUID/unique session ID, constraints/indexes sized for tiny workload | **PASS** | Section 4.1; SQL PK/check/partial unique index/FK justification |
| Atomic completion avoids double count via row lock, unique ID, completed-state check, single transaction | **PASS** | SQL comments + API section 5; includes idempotency and concurrency design |
| Exact JSON request/response contracts for all four endpoints with revision/error codes | **PASS** | `design/v2-api.md` |
| Only current 20 questions exposed at start; no full bank; correctness recomputed server-side | **PASS** | API sections 2.5, 3, 4 |
| Resume policy distinguishes refresh/browser restart/cross-device; no token in browser storage; tradeoff stated | **PASS** | API section 8 |
| Report obtains 794-point state without bundling answers; stable qid/word metadata strategy; one request | **PASS** | API section 7 |
| Separate function/table/static/route and no accidental V1 writes; no real users before Gate 6 | **PASS** | API section 10; SQL additive only |
| Only three specified files committed; no production source/backups; no resources created or costs incurred | **PASS** | Commit scope limited to `design/v2-schema.sql`, `design/v2-api.md`, `reports/gate1-pg-design.md`; no CloudBase API mutation/call in this gate |

**Gate 1-PG result: PASS (design-only).** Gate 2 is not started.
