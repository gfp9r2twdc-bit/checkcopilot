# Gate 0.1 Backup Report

- **Delivery ID**: `gate0-1-backup-001`
- **Gate**: `Gate 0.1` (version `0.1.1`)
- **Repository branch / base HEAD**: `main` / `5d7dc11b88792afa42a844a9586c96f4c0f41f98`
- **Backup export time (UTC)**: `2026-12-25T12:55:44Z`
- **Overall status**: **PASS**

## 1. Production URL and deployment verification

Production URL (token intentionally omitted):

`https://nov29-jealous-mockingbird-d5bne38576d9.webapps.tcloudbase.com/`

Report page: `https://nov29-jealous-mockingbird-d5bne38576d9.webapps.tcloudbase.com/report.html`

Verification method: read-only HTTP GET on `2026-12-25T12:51:47Z`–`12:51:48Z`, computing SHA-256 of the response body and comparing it with the Gate 0 `nov29` deployment hashes. A 200 response alone was not treated as proof.

| Live resource | HTTP | Content-Length | SHA-256 (computed from live body) | Matches Gate 0 `nov29` | Last-Modified header |
|---|---:|---:|---|---|---|
| `/` (`index.html`) | 200 | 252,598 bytes | `6ce45328e3a859386f24a045819508c914fc577ec144d536266f9539e6a461ef` | **YES** — `nov29/index.html` | `Sun, 29 Nov 2026 09:50:08 GMT` |
| `/report.html` | 200 | 128,404 bytes | `9e555f79ef5b42765b1f40b451595416dce133c7381f5818c184d568822f22ef` | **YES** — `nov29/report.html` | `Sun, 29 Nov 2026 09:50:08 GMT` |

**Deployment verification status: VERIFIED.** Both live pages are byte-identical (SHA-256) to the Gate 0 `nov29` artifacts. Response metadata also shows Tencent COS upstream and `Last-Modified` matching the `nov29` deployment timestamp.

## 2. Local JSON backup

- **Backup status**: **COMPLETE**
- **Local backup file**: `C:\Users\jeffi\Documents\wenyan-gate0-backup\gate0-1-quiz-kv-20261225T125544Z\quiz_kv.json`
- **Local metadata file**: `C:\Users\jeffi\Documents\wenyan-gate0-backup\gate0-1-quiz-kv-20261225T125544Z\backup-metadata.json`
- **Format**: local, unencrypted UTF-8 JSON array (deliberate user-authorized exception to Gate 0 encryption); kept outside the Git checkout; not committed, pushed, or attached to any report.
- **Source**: read-only `SELECT` from `public.quiz_kv` in CloudBase environment `jealous-mockingbird-d5bne38576d9`.
- **Rows**: **4**
- **Columns**: `kv_key`, `kv_value`, `revision`, `created_at`, `updated_at`, `user_nickname` (all six)
- **Bytes**: **73,607**
- **SHA-256**: `ef91a59abd6cdfa6b012551c1011eb52bc08a012d0c190d39f684948c2aad5f6`
- **File protection**: new file created without overwriting; Windows ACL restricted to one identity (current user) with inheritance disabled.

### Snapshot and representation notes

- The export was produced by a single read-only statement using `jsonb_agg(jsonb_build_object(...) ORDER BY kv_key)`, providing statement-level snapshot consistency. No cross-statement transaction was used between the export and the subsequent fresh aggregate count.
- The fresh authorized aggregate count after export was **4**, matching the exported row count.
- JSONB objects are preserved semantically (PostgreSQL JSONB does not preserve original key order or whitespace). `revision` is preserved as a JSON number. `created_at`/`updated_at` are represented as ISO-8601 strings with timezone offset and microsecond precision as emitted by PostgreSQL, preserving the instant.
- Because V1 remains online, later writes after the export time are outside this backup.

## 3. Verification and dry-run restore test

All verification was performed locally in memory without printing raw records.

| Check | Result |
|---|---|
| Backup JSON parses as an array | PASS |
| Exported row count vs fresh `public.quiz_kv` aggregate count | 4 vs 4 — PASS |
| Required columns exact on every row | 4/4 — PASS |
| `kv_key` non-empty | 4/4 — PASS |
| `kv_key` unique | 4/4 — PASS |
| `kv_key` format `^quiz:progress:[0-9a-f]{64}$` | 4/4 — PASS |
| `kv_value` valid progress JSON structure | 4/4 — PASS |
| `revision` numeric | 4/4 — PASS |
| `created_at` / `updated_at` parseable timestamps | 4/4, 4/4 — PASS |
| `user_nickname` string type | 4/4 — PASS |
| Bytes / SHA-256 re-read from local file | 73,607 bytes / `ef91a59abd6cdfa6b012551c1011eb52bc08a012d0c190d39f684948c2aad5f6` — MATCH |

**Dry-run scratch import**: PASS — all 4 rows were inserted into an isolated in-memory SQLite table with the six columns; row count and field/JSON round-trip matched for 4/4 rows. No CloudBase write was performed.

**True database restore test**: **NOT_VERIFIED** — deferred as allowed by the Gate 0.1 task; only the local in-memory dry-run was performed.

## 4. Safety compliance

- Production access was read-only ONLY: HTTP GET of the two live pages and SELECT queries against `public.quiz_kv`.
- `/session` was never called. No SQL writes, function deployments, hosting changes, route/CORS/environment/permission changes were made.
- No raw rows—including token hashes, nicknames, or progress contents—were printed to terminal output, sent to the model, or included in this report. The local script captured CLI output in memory and wrote the JSON directly to a restrictive file outside the repository; the script contains no credentials.
- No existing backup files were overwritten; no destructive commands or force pushes were used.

## 5. Gate 0 status

**Gate 0 is now PASS** under the Gate 0.1 acceptance criteria:

- Production deployment identity is established by exact SHA-256 match with `nov29/index.html` and `nov29/report.html`.
- All 4 current `public.quiz_kv` rows are backed up locally with all six fields.
- JSON integrity and SHA-256 were verified, and the backup remains local outside Git.
- True database restore is marked **NOT_VERIFIED** (deferred, not required for Gate 0.1 PASS).

Gate 1 has not been started.

## 6. Exact file modified by this task

Only this report was added to the repository:

- `reports/gate0-1-backup.md`

The JSON backup, metadata, and export script remain outside the repository and were not committed.
