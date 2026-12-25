# Gate 2A Report — Local Backend Core Handoff

- **Delivery ID**: `gate2a-core-001`
- **Gate**: `Gate 2A` (version `0.2.0`)
- **Report time (UTC)**: `2026-12-25T14:44:15Z`
- **Repository branch / base commit**: `main` / `8b2a68b9bf7bd74bc6108f3f433ed71476e7ed02`
- **Node.js version**: `v24.19.0`
- **Overall status**: **PASS** — validated original bank with matching digest, local tests pass, V1 selection comparison completed with documented normal-path parity and boundary/malformed differences.

## 1. Scope and safety boundary

This gate was local-only:

- No CloudBase APIs, gateway, functions, hosting, or database calls were made; no tables created, no SQL run, no deployment.
- V1 source and live environment were not modified.
- `backend/core.js`, `backend/package.json`, and `tests/core.test.js` are byte-identical to the supplied delivery (hashes below).
- The original 794-question array was extracted from the already-audited local encrypted V1 backup; no question content was edited or invented. The raw V1 HTML and backups were not committed.
- No secrets, tokens, user data, or real user progress are included.
- No CloudBase HTTP adapter implementation is claimed in Gate 2A.

## 2. Delivery sources and hashes

Package files from `Gate2A-delivery.zip` (5,055 bytes, SHA-256 `8f657e35b5ec154f8c91d9609a42a93b790fe3077d157ee25592f5df9c3f3f41`; manifest `delivery_id=gate2a-core-001`, `production_changes_allowed=false`, `cloudbase_access_allowed=false`):

| File | Bytes | SHA-256 |
|---|---:|---|
| `backend/core.js` | 3,493 | `3d62c2128ab03d3a0950e96fefbc1bbaf84c59836a60eb595a3350e3af6661ce` |
| `backend/package.json` | 142 | `f5d9731a954fd2f8452a15fe4aa9f62414b8e1ce5e7d9e9208641a7d68e6a676` |
| `tests/core.test.js` | 1,030 | `5af637ddaafe358c0be7d90be4e5064124c96df4f8b3aabaf824cf387add6302` |
| `docs/task.md` | 2,837 | `780adcf427c64827027116ea44a06a256b001afdd954b0a557d4aecb02df6718` |
| `readme.txt` | 291 | `b25b9c944c84d68a0aed25dd854df57c607fd8ae4e02aa232b0505e98ff9c3a2` |

Original local V1 source used for extraction (from encrypted backup `C:\Users\jeffi\Documents\wenyan-gate0-backup\20261225T122303Z\gate0-source-backup.zip.enc`, decrypted only to temporary storage outside the repo; backup ZIP SHA-256 matched manifest `6728ff7c72923c662335d0538542efd8816ae496e0e827567a5d437bdd2841a3`):

- `source/hosting/nov29/index.html` — 252,598 bytes — SHA-256 `6ce45328e3a859386f24a045819508c914fc577ec144d536266f9539e6a461ef`.

## 3. Local tests

Commands run from repository root with Node `v24.19.0`:

### `node --test tests/core.test.js` (exit 0)

```text
✔ bank and selection
✔ grade and merge
✔ reject malformed
ℹ tests 3
ℹ suites 0
ℹ pass 3
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
```

### `node --test tests/bank.test.js tests/core.test.js` (exit 0)

`tests/bank.test.js` was added as a V2 regression test against the extracted real bank (validate bank + Gate 1 digest, selection exclusion/fallback/uniqueness/word cap).

```text
✔ actual 794-question bank validates and matches Gate 1 digest
✔ actual bank selection respects exclusion, fallback, uniqueness, and word cap
✔ bank and selection
✔ grade and merge
✔ reject malformed
ℹ tests 5
ℹ suites 0
ℹ pass 5
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
```

## 4. Question-bank extraction and validation

Extraction method (temporary harness outside repo; raw HTML not committed):

1. Decrypted the existing verified local Gate 0 backup into temporary storage and extracted only `source/hosting/nov29/index.html`; verified its SHA-256 matches the Gate 0 audited hash `6ce45328...`.
2. Located the unique marker `const QUESTIONS = [` (exactly 1 occurrence).
3. Extracted the array with a bracket-balancing scanner respecting JSON strings and escapes; stopped at the matching `]` followed by `;`; parsed it with `JSON.parse`/Python strict JSON parser (no edits, no defaults, no substitutions).
4. Asserted 794 objects, 794 unique `qid`s, and preserved field order/types; wrote `backend/questions.json` as UTF-8 pretty JSON with trailing newline; re-read and verified deep equality with the original array.
5. Output artifact: `backend/questions.json`, 300,122 bytes, SHA-256 `ae74720157a0fb38fcf9ce09829c81014b1e4653668c3983332567de3d90f3a0`.

Validation result using `backend/core.js` (`validateBank`, `bankDigest`):

- `validateBank(bank)` -> `true` (throws no `bank_count` / `invalid_bank_entry`).
- Count: **794**; unique `qid`: **794**; unique `word`: **150**.
- Every question has 4 unique options; every answer is present in its options.
- Actual canonical `bankDigest`: `7ac8ab3e742fea73c8c50023ff5101c48d35baab0fa1700dd303671487cb4389`.
- Matches Gate 1 proposed digest `7ac8ab3e742fea73c8c50023ff5101c48d35baab0fa1700dd303671487cb4389` -> **MATCH**; proposed `bankVersion` remains `bank-7ac8ab3e742fea73`. No mismatch stop condition triggered.

## 5. V1 selection parity comparison

The exact V1 functions `questionWeight`, `weightedPick`, and `pickQuestions` were extracted from the local `nov29/index.html` backup into a temporary isolated Node harness (not committed). `core.pick` was compared against V1 using identical deterministic RNG sequences and the actual 794-question bank.

### Normal-path results

| Check | Result |
|---|---|
| Deterministic scenario-seed runs (40 seeds × default / populated synthetic progress / exclude 20 / fallback leaves 14 / fallback leaves 0) | **200 cases, 0 mismatches** |
| Fallback-to-full-bank cases (`pool < 20`; actual bank pool sizes 14 and 0) | **80 cases, 0 mismatches** |
| Duplicate qid / excluded-last overlaps in valid cases | **0** |
| Word-cap violations in valid cases (selected word count > 2) | **0** |
| Valid non-negative weight combinations (`wrong`/`streak` 0..20) | **100 cases, 0 mismatches** |

Normal-path parity is verified for valid V1 progress JSON and the actual validated bank, including fallback when `progress.last` removes enough questions to drop the pool below 20.

### Documented differences (not hidden)

1. **Exact RNG cumulative boundary (real difference).**
   - V1 `weightedPick`: after `r -= weight`, picks when `r <= 0`.
   - `core.pick`: picks when `roll < 0` (strict).
   - Deterministic probe with 20 equal-weight, distinct-word synthetic questions:
     - RNG value `0.05`: V1 first `q_0`, core first `q_1`.
     - `0.25`: V1 `q_4`, core `q_5`.
     - `0.5`: V1 `q_9`, core `q_10`.
     - `0.75`: V1 `q_14`, core `q_15`.
   - These are exact cumulative-sum boundaries (the roll lands exactly on a weight boundary). Normal deterministic sequences above matched because no boundary landing occurred. Gate 2B should decide whether `core.js` must change `< 0` to `<= 0` to match V1 byte-for-behavior at exact boundaries; this gate did not silently alter the supplied core.
2. **RNG input range clamping.**
   - `core.pick` clamps RNG output to `[0, 0.9999999999999999]`; V1 uses `Math.random() * total` without clamping.
   - Probes at `0`, `1`, `1.1`, `-0.5`, `NaN`, `Infinity` produced the same first/full selection between V1 and core on the synthetic equal-weight bank, but the clamp remains a semantic difference for custom/unusual RNG sources.
3. **Malformed weight/state inputs.**
   - `core.weight` clamps negative `wrong`/`streak` to 0 and reads non-array states directly; V1 requires `Array.isArray` (otherwise `[0,0,0]`) and does not clamp negatives.
   - Example: state `[0,-1,0]` -> V1 weight `0.5`, core `1`; non-array state `{1:3,2:2}` -> V1 `1`, core `3.375`.
   - Valid V1 stored states are non-negative numeric arrays; all tested valid combinations matched.
4. **`progress.last` string coercion.**
   - V1 builds a `Set` from `(progress.last || []).map(String)`; core uses strict `includes(q.qid)`.
   - Normal V1 data stores strings, so behavior matches. On malformed numeric `last: [1]` with a synthetic 40-question bank using numeric-string qids, V1 excludes qid `"1"` (first pick `"2"`), core does not (first pick `"1"`).
5. **Loop guard on invalid short banks.**
   - V1 `pickQuestions` loops while `picked.length < 20 && remaining.length`; core loops while `out.length < 20` without the remaining guard. With the validated 794-question bank this cannot trigger during the 20 picks; no difference observed in valid/fallback cases. Core is not validated for undersized/malformed banks.

**Conclusion:** normal-path selection parity is verified by deterministic tests, but the differences above must be tracked and explicitly resolved or accepted in Gate 2B. No claim of byte-for-byte identical behavior at all RNG/input boundaries is made.

## 6. Committed files

Only V2 local artifacts and this report are committed:

- `backend/core.js` (unchanged from delivery)
- `backend/package.json` (unchanged from delivery)
- `backend/questions.json` (extracted original 794-question bank, validated)
- `tests/core.test.js` (unchanged from delivery)
- `tests/bank.test.js` (added actual-bank validation/regression tests)
- `reports/gate2a-core.md` (this report)

Not committed: raw V1 HTML, backups, decrypted temp files, parity harness temp script, task archive, or task docs copy. No V1 source was modified.

## 7. Next steps (Gate 2B requires separate approval)

1. **Reconcile Gate 1-PG design with Gate 2A fixed decisions before implementation:** session TTL is **7 days** (not 24 hours); browser `localStorage` may store only opaque session ID, current question index, selected answers, bank version, and expiry (never token/nickname/user key) with clearing on completion/expiry/user switch, targeting exact same-device resume across browser restart; `revision_conflict` must preserve pending answers and offer manual retry; `/report` metadata must include `qid`, `word`, `sentence`, `source` and exclude `answer`, `options`, `modern`.
2. Decide on parity differences with Copilot/owner: align exact RNG boundary (`<=` vs `<`) and/or malformed-state handling in `backend/core.js`, or explicitly accept and cover them with tests.
3. Gate 2B may implement the CloudBase HTTP adapter, function/config isolation, route `/quiz-v2`, static `/v2-test/`, and database migration only after separate approval; no SQL, deployment, or production write calls are authorized in Gate 2A.
4. Keep V1 `quiz-api`, `quiz_kv`, and live frontend unchanged; test any later V2 integration with synthetic data only and keep real users blocked until Gate 6.

## 8. Gate 2A acceptance checklist

| Requirement | Status | Evidence |
|---|---|---|
| Latest repo pulled; archive extracted outside repo; backend/tests/docs inspected | **PASS** | Base commit `8b2a68b...`; files copied/read from extracted archive |
| `node --test tests/core.test.js` run from repo root and reported | **PASS** | 3 tests, 3 pass, 0 fail, Node v24.19.0 |
| Original `QUESTIONS` extracted without editing from audited local V1 backup | **PASS** | 794 objects, deep-equality roundtrip verified; `backend/questions.json` SHA-256 recorded |
| Bank validated with `core.validateBank`, digest matches Gate 1 | **PASS** | `validateBank=true`; digest `7ac8ab3e...` matches |
| 794 unique qids, 4 options each, answer in options | **PASS** | Verified in Node validation and `tests/bank.test.js` |
| V1 weight/pick/pickQuestions inspected and compared with deterministic RNG harness | **PASS** | 200 scenario-seed cases + 80 fallback cases + 100 weight cases; differences documented |
| Report prepared with test outputs, digest, extraction method, differences, next steps | **PASS** | `reports/gate2a-core.md` |
| Only allowed V2 files committed; no secrets/user data/backups; no DB/deploy/production changes | **PASS** | Commit scope below; no CloudBase calls |
| Gate 2B not started automatically | **PASS** | No SQL executed, no function/route/gateway/hosting changes |

**Gate 2A result: PASS** (local core handoff + bank validation + parity checks; boundary/malformed differences documented for Gate 2B).
