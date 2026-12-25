# Gate 0 Audit Report

- **Delivery ID**: `gate0-audit-001`
- **Gate**: `Gate 0`
- **UTC audit time**: `2026-12-25T12:29:36Z`
- **Repository**: `https://github.com/gfp9r2twdc-bit/checkcopilot`
- **Branch / HEAD**: `main` / `c6e1e40e3b16c776f8b512a36b1fd40628d08dde`
- **CloudBase environment**: `jealous-mockingbird-d5bne38576d9` (region `ap-shanghai`)
- **Overall status**: **PARTIAL**

## 1. Executive status

**PARTIAL** — The deployed V1 quiz source was located and audited read-only, the question bank and adaptive algorithm were validated, the `/progress` and `/session` contracts were traced from actual code, and an encrypted local source backup was created and verified. The database schema and aggregate row counts were verified through authorized read-only SQL. The database backup is **PENDING/BLOCKED** because no safe encrypted PostgreSQL export path was available and exporting raw user records is prohibited by the task rules. No CloudBase production configuration, code, data, routes, CORS, or permissions were modified.

What was actually inspected:
- CloudBase hosting file list (20 files), hosting configuration, routes, CORS list, and function list.
- Downloaded and audited the latest V1 frontend candidate `nov29/index.html` + `nov29/report.html`, plus prior/variant pages for comparison.
- Downloaded and audited the deployed `quiz-api` function source (`index.js`, `package.json`, config files).
- Read-only SQL metadata and aggregate queries against PostgreSQL `public.quiz_kv` and related tables.
- Read-only `GET /quiz` health check and `OPTIONS /quiz/progress` preflight probe. **`/session` was never called.**

What was not inspected:
- No production user records, raw tokens, progress records, or environment variable values were read, exported, logged, or included.
- `wechat_gateway` was downloaded but not deeply audited (no quiz references found; out of V1 quiz scope).
- No database restore was performed (no database backup exists yet).

## 2. Architecture (plain prose)

The V1 system is a static quiz frontend hosted on CloudBase static hosting, backed by a single HTTP cloud function and a PostgreSQL key-value table. A student opens `index.html` with a URL `token`; the browser validates the token format locally and calls `GET /quiz/progress?token=...` to load progress. The frontend embeds the full 794-question bank and selects 20 questions locally using a weighted random algorithm. After the student answers 20 questions, the frontend calls `GET /quiz/session?token=...&rev=...&r=qid:0/1,...`; despite using GET, this endpoint writes and merges the session into the database. The `quiz-api` function hashes the URL token with SHA-256 and stores progress under `quiz:progress:<sha256>` in `public.quiz_kv` via the CloudBase PostgreSQL REST API. `report.html` reads the same progress through `GET /quiz/progress` and renders a learning map. The gateway routes `/quiz` to `quiz-api`; separate routes `/healthz`, `/wechat`, and `/worker` point to `wechat_gateway`, which is outside the V1 quiz flow.

## 3. Source inventory

Repository state: branch `main`, HEAD `c6e1e40e3b16c776f8b512a36b1fd40628d08dde`, working tree clean before report creation.

CloudBase identifiers: environment `jealous-mockingbird-d5bne38576d9`, default gateway domain `jealous-mockingbird-d5bne38576d9-1515092565.ap-shanghai.app.tcloudbase.com`, CDN domain `jealous-mockingbird-d5bne38576d9-1515092565.tcloudbaseapp.com`, hosting bucket `61a2-static-jealous-mockingbird-d5bne38576d9-1515092565`, hosting status `online`, index document `index.html`. Root hosting URL `/` returns HTTP 404; `/nov29/index.html`, `/nov29/report.html`, `/build-1129/index.html`, and `/build-1129/report.html` return HTTP 200.

### Audited source artifacts (SHA-256)

| Artifact | Size | SHA-256 | Verification status |
|---|---:|---|---|
| `nov29/index.html` | 252,598 | `6ce45328e3a859386f24a045819508c914fc577ec144d536266f9539e6a461ef` | VERIFIED_FROM_DEPLOYMENT — latest V1 frontend candidate |
| `nov29/report.html` | 128,404 | `9e555f79ef5b42765b1f40b451595416dce133c7381f5818c184d568822f22ef` | VERIFIED_FROM_DEPLOYMENT — latest report candidate |
| `build-1129/index.html` | 252,434 | `95fb512141f2f8cfc0de33e6546af34fd59172def757dba23777da35e22871d2` | VERIFIED_FROM_DEPLOYMENT — previous build |
| `build-1129/report.html` | 128,237 | `f36cd2a5579776070d9c0180ce93bb9877e1285cbf67f598afbdda4a683865cb` | VERIFIED_FROM_DEPLOYMENT — previous report build |
| `quiz3/index.html` | 251,976 | `4e929ece075b22c2ecd836fc64fce761baf76e85abd027530712518665def6a9` | VERIFIED_FROM_DEPLOYMENT — older API-backed build |
| `text1/index.html` | 225,919 | `c79ea42a1400aa038b38f42cab0a9e44017358fadb1420119118b0d0174b51be` | VERIFIED_FROM_DEPLOYMENT — older, no `/quiz` API |
| `text4/index.html` | 226,456 | `cb79cec7d9e1b9b80ec459f78fce9f503d3fa01703a42883f79ec77f18328025` | VERIFIED_FROM_DEPLOYMENT — older, no `/quiz` API |
| `text2/index.html` | 64,619 | `b5aadfbb3aad98a6bbcf43f679c7898acfe88eb58a406d9ad6a51766022edf78` | VERIFIED_FROM_DEPLOYMENT — CloudBase sign-in page |
| `cloud-admin/index.html` | 2,754 | `ecf2f58529c914ca30405120a097293f02a749de823319cea50ab6e398bc7a17` | VERIFIED_FROM_DEPLOYMENT — CloudBase console shell |
| `rep-t1/Rep.html` | 103,504 | `fd1d83ca88728bab411524da6c4e260920528c2a2cbfb595dab1724775a5e8e9` | VERIFIED_FROM_DEPLOYMENT — report variant |
| `rep-t1/Report_1129.html` | 102,993 | `03fd08a947dc7179060e4b0d1b8be0ad6615faf0239a0a4f40c77097d624557e` | VERIFIED_FROM_DEPLOYMENT — report variant |
| `report-1129/Report_1129.html` | 102,993 | `03fd08a947dc7179060e4b0d1b8be0ad6615faf0239a0a4f40c77097d624557e` | VERIFIED_FROM_DEPLOYMENT — identical to `rep-t1/Report_1129.html` |
| `quiz-api/index.js` | 14,863 | `95008ed1c7425b676198e65f7e08784244f39ca90e13017bd32f4d92d0e63803` | VERIFIED_FROM_DEPLOYMENT |
| `quiz-api/package.json` | 293 | `165f38d2fbc811af92c05c8c584ca3e31627b99fdb09e6eb1b5a6312581aa621` | VERIFIED_FROM_DEPLOYMENT |
| `quiz-api/cloudbaserc.json` | 259 | `2a8a5245f58724b67d94612ba769e5a0a17482d51e0f0c63da1f91f516f78cf6` | VERIFIED_FROM_DEPLOYMENT |

The full 41-entry SHA-256 manifest (including all downloaded function files and sanitized metadata) is stored at `C:\Users\jeffi\Documents\wenyan-gate0-backup\20261225T122303Z\manifest-sha256.txt` and mirrored in `reports/gate0-inventory.json`.

### Deployed functions

| Function | ID | Runtime | Type | Status | Timeout | Memory | Port | Env var names (values redacted) |
|---|---|---|---|---:|---:|---:|---:|---|
| `quiz-api` | `lam-pm08satn` | Nodejs20.19 | HTTP | Active | 10 s | 256 MB | 9000 | `CLOUDBASE_APIKEY`, `CLOUDBASE_APIKEY_ID`, `QUIZ_SCHEMA`, `QUIZ_TABLE`, `TCB_ENV_ID` |
| `wechat_gateway` | `lam-72vm9gff` | Nodejs20.19 | Event | Active | — | — | — | Not inspected (out of V1 quiz scope) |

`quiz-api` package.json declares no third-party dependencies; it uses Node built-in `node:http` and `node:crypto`. Its config file still contains template values (`YOUR_ENV_ID`, function name `http-nodejs-helloworld`, runtime `Nodejs18.15`), which do not match the deployed function name/runtime; deployment metadata is authoritative.

### Routes and CORS

Gateway domain routes: `/healthz` → `wechat_gateway` (SCF), `/quiz` → `quiz-api` (WEB_SCF, `$DEFAULT`), `/wechat` → `wechat_gateway`, `/worker` → `wechat_gateway`. All routes are enabled, `EnableSafeDomain=true`, `EnableAuth=false`, `EnablePathTransmission=true`.

CORS configured domains are only CloudBase/system domains (`weda.cloud.tencent.com`, `tcb.cloud.tencent.com`, their `.cn` variants, `*.preview.cloudbase.net`, `*.webapps.tcloudbase.com`, `docs.cloudbase.net`, `tcb.tencentcloud.com`). Read-only probes with the hosting origin returned no `Access-Control-Allow-Origin` header; `OPTIONS /quiz/progress` returned HTTP 404 JSON `not_found` from the function. CORS is therefore **not verified as enabled** for the quiz frontend origin.

## 4. Question bank validation, algorithm, and interface contract

### Question bank validation (`nov29/index.html`)

- Total questions: **794**
- Unique `qid`: **794**; duplicate `qid`: **0**
- Unique words: **150**; questions per word min **1**, max **40**
- Options per question: **4** for all 794; all option sets unique
- `answer` present in `options`: **794/794**
- `qid` format valid (`^[A-Za-z0-9_-]{1,64}$`): **794/794**
- Missing required fields (`qid`, `word`, `sentence`, `source`, `answer`, `options`, `modern`): **0**
- `report.html` embeds 794 questions with 794 unique `qid`s, but only fields `qid`, `word`, `sentence`, `source`, `answer` (no `options`/`modern`).

### Adaptive selection behavior

- `TOTAL = 20` questions per session.
- Weight: `w = min(6, 2^wrong)`; then `w = max(0.5, w * 0.75^streak)`; final clamp to `[0.5, 6]`. Initial state `[0,0,0]` gives weight `1`.
- Previous-round exclusion: `progress.last` (last 20 qids) is excluded from the pool; if `pool.length < 20`, fallback to the full `QUESTIONS` array.
- Per-word cap: at most **2** questions per word while eligible questions remain; if no eligible question remains under the cap, fallback to all remaining questions.
- Selection is weighted random without replacement.
- Answer exposure: the full `QUESTIONS` array in `index.html` includes `answer` and `options`; the client computes correctness as `chosen === q.answer`; `modern` may also contain the answer. `report.html` embeds the answer for all 794 questions. Answers are fully exposed client-side.

### API contract (`quiz-api`)

- Base URL: `https://jealous-mockingbird-d5bne38576d9-1515092565.ap-shanghai.app.tcloudbase.com/quiz`. The function strips `/quiz` and `/quiz/*` prefixes before routing.
- `GET /` — health check; returns `{ok, service, envConfigured, apiKeyConfigured, table, timestamp}`. Observed HTTP 200 with `envConfigured=true`, `apiKeyConfigured=true`, `table=quiz_kv`.
- `GET /progress?token=...` — read-only. Token must match `^[A-Za-z0-9_-]{8,128}$`. Key is `quiz:progress:<sha256(token)>`. Queries `quiz_kv` by `kv_key` and returns `{ok, revision, user_nickname, progress}`. New users get `{v:1, rev:0, sessions:0, total:0, correct:0, last:[], q:{}}`, revision `0`, nickname `''`.
- `GET /session?token=...&rev=...&r=qid:0/1,...` — **write endpoint despite GET**. Validates token; parses `r` as comma-separated `qid:result`; requires exactly 20 results, qid regex `^[A-Za-z0-9_-]{1,64}$`, result `0` or `1`, and no duplicate qid within the request. Merges each result into `progress.q[qid] = [correct, wrong, streak]` (correct increments correct/streak; wrong increments wrong and resets streak to 0), increments `sessions`, `total += results.length`, `correct += sessionCorrect`, sets `last` to the 20 qids, increments `revision`, and upserts `quiz_kv` with `on_conflict=kv_key` and `Prefer: resolution=merge-duplicates,return=minimal`. Returns `{ok, revision, previousRevision, received, user_nickname, progress}`.
- Revision behavior: `rev` is parsed and echoed as `previousRevision` only; it is **not used for concurrency control**.
- Concurrency: read-modify-write without transaction, lock, or optimistic concurrency; last-write-wins. Source comment explicitly says V1 ignores the low-probability overwrite from two devices submitting simultaneously.
- Duplicate submission: duplicate qid within one request is rejected, but repeated identical session requests are not idempotent and increment counters again.
- Nickname handling: the API never accepts nickname writes; `saveSession` preserves existing `user_nickname`; DB default is `匿名用户`; frontend displays `user_nickname` from `/progress`.
- CORS: no CORS headers in function code; gateway probes returned no ACAO header; `OPTIONS /quiz/progress` returned 404 JSON from the function.
- Retry behavior: frontend shows a warning and a manual `重新同步` button on failure; no automatic retry.
- `report.html` dependencies: only `GET /quiz/progress?token=...&t=...`; uses `progress.sessions`, `progress.total`, `progress.q[qid]` arrays `[correct, wrong, streak]`, and `user_nickname`. State thresholds: unseen (`n=0`), weak (`w>0 && s=0`), recovering (`w>0 && s<3`), master (`s>=5`), basic (`s>=3`), new otherwise.

## 5. Database schema, row-count evidence, backup status, restore verification

PostgreSQL schema `public` contains `quiz_kv`, `quiz_kv_copy`, `wechat_jobs`, `wechat_state`, plus PostGIS system tables (`geography_columns`, `geometry_columns`, `spatial_ref_sys`).

`public.quiz_kv` (verified read-only):
- Columns: `kv_key text NOT NULL`, `kv_value jsonb DEFAULT '{}'::jsonb`, `revision bigint DEFAULT 0`, `created_at timestamptz DEFAULT now()`, `updated_at timestamptz DEFAULT now()`, `user_nickname text DEFAULT '匿名用户'::text`.
- Primary key: `quiz_kv_pkey` on `kv_key`; unique btree index on `kv_key`.
- Row count: **4** (authorized aggregate `SELECT count(*)`). All 4 keys match `^quiz:progress:[0-9a-f]{64}$`; all 4 rows have a non-empty nickname.
- Size: table 24 kB, total relation 688 kB.

Other tables (aggregate metadata only):
- `quiz_kv_copy`: 2 rows; same columns except no `user_nickname`; not referenced by `quiz-api` source.
- `wechat_jobs`: 13 rows; `wechat_state`: 1 row; out of V1 quiz scope.

Backup status:
- **Source backup: VERIFIED.** Encrypted archive at `C:\Users\jeffi\Documents\wenyan-gate0-backup\20261225T122303Z\gate0-source-backup.zip.enc`, size **538,848 bytes**, SHA-256 `168a4c2204078a6d446c9b193242cdb6738a3baadff7191f30b349745b3f4eb2`. Key file `gate0-source-backup.key.dpapi` protected with Windows DPAPI CurrentUser; decrypt roundtrip hash matched the original ZIP hash. Recovery limitation: requires the same Windows user profile/DPAPI context; no password recovery if the profile or key file is lost; archive contains source and sanitized metadata only, no database dump.
- **Database backup: PENDING/BLOCKED.** No `pg_dump`/`psql` or safe encrypted export path is available; `tcb db execute` only provides a SQL query API. Exporting raw `quiz_kv` rows would expose user progress/nickname/token hashes, which the task prohibits. No writes were attempted.
- **Restore verification: NOT_VERIFIED.** No database backup exists to restore; no isolated test database restore was performed.

## 6. Risks for V2

- **Data consistency:** `quiz_kv_copy` (2 rows, no `user_nickname`) exists alongside `quiz_kv` (4 rows); migration must choose the authoritative table and reconcile stale copies.
- **Session idempotency:** `/session` is a GET write endpoint with no session id/idempotency key; retries after a lost response can double-count sessions/total/correct.
- **Concurrent updates:** read-modify-write without transaction or optimistic locking; `rev` is ignored; simultaneous devices can overwrite each other.
- **Cross-account migration:** token mapping is `quiz:progress:<sha256(token)>`; moving accounts must preserve key derivation and `user_nickname`; no raw tokens are stored.
- **Answer exposure:** all 794 answers and options are embedded in `index.html` and answers are embedded in `report.html`; client-side scoring can be inspected/tampered.
- **Document size limits:** `index.html` is ~252 KB with the full 794-question bank inline; `report.html` is ~128 KB; future bank growth increases page size and load time.
- **CORS:** gateway probes did not return `Access-Control-Allow-Origin` for the hosting origin; cross-origin frontend calls may fail unless gateway CORS is configured/verified.
- **Database backup:** no safe encrypted PostgreSQL export path was available; raw user records must not be exported without an approved encrypted workflow.
- **Production version ambiguity:** root hosting returns 404; `nov29` is inferred as latest V1 from deployment timestamp and feature superset, while `build-1129` and older variants remain deployed and accessible.
- **Error handling:** `quiz-api` 500 responses include `err.message`, which may expose internal database error details.

## 7. Missing artifacts/access and next actions

- Obtain explicit confirmation that `nov29/index.html` + `nov29/report.html` are the production V1 pages (or provide the canonical production URL).
- Provide an authorized encrypted PostgreSQL export path (e.g., `pg_dump` with encrypted storage) or explicitly accept a documented safe alternative; then verify backup integrity and restore into an isolated test database.
- Verify gateway CORS configuration for the actual frontend origin, or document that same-origin/proxy access is used.
- Decide whether `quiz_kv_copy` and `wechat_*` tables are in scope for V2 migration; archive or exclude them explicitly.
- Review answer-exposure and client-side scoring design before V2; consider server-side answer validation if tamper resistance is required.
- Audit `wechat_gateway` separately if it is part of V2 scope (downloaded but not deeply audited in Gate 0).

## 8. Gate 0 acceptance checklist

| Item | Status | Evidence |
|---|---|---|
| Repository branch/HEAD and working tree recorded | PASS | `main` @ `c6e1e40e3b16c776f8b512a36b1fd40628d08dde`; clean working tree |
| Actual production code identified | PASS_WITH_CAVEAT | `nov29/index.html` + `nov29/report.html` inferred latest V1 from deployment timestamps and `user_nickname` feature; root 404; no explicit production pointer |
| Source audit complete | PASS | Question bank stats, adaptive algorithm, `/progress` and `/session` contracts, nickname/revision/concurrency/CORS/retry behavior, `report.html` dependencies audited |
| Source backup verified | PASS | Encrypted archive 538,848 bytes SHA-256 `168a4c22...`; DPAPI key; decrypt roundtrip hash match; manifest 41 entries |
| Database schema and aggregate row count verified | PASS | `public.quiz_kv` 6 columns, PK `kv_key`, 4 rows; aggregate key format 4/4 valid; `quiz_kv_copy` 2 rows; `wechat_jobs` 13; `wechat_state` 1 |
| Authorized database backup verified | BLOCKED | No safe encrypted export path; raw user records prohibited; backup PENDING_BLOCKED |
| Restore verification | NOT_VERIFIED | No database backup to restore; no isolated test database restore performed |
| Gate 0 overall | PARTIAL | Source audit and source backup complete; database backup pending/blocked; production version inferred |

## 9. Exact files modified by this task

Only these two report files were added to the repository:

- `reports/gate0-audit.md`
- `reports/gate0-inventory.json`

No backups, exported data, question-bank copies, or secret-bearing files were committed. No CloudBase production changes were made.
