# Gate 1 Report — Isolated CloudBase V2 Environment

- **Delivery ID**: `gate1-docdb-001`
- **Gate**: `Gate 1` (version `1.0.0`)
- **Report time (UTC)**: `2026-12-25T13:09:43Z`
- **Repository branch / base commit**: `main` / `0c61bbb5f2c061b011ad9da18a82d07fa980ce25`
- **Overall status**: **BLOCKED**
- **New environment ID**: **NONE — not created**
- **Production environment**: `jealous-mockingbird-d5bne38576d9`, `ap-shanghai` — unchanged

> Execution stopped at preflight as required by `readme.txt` ("遇到额外收费或环境类型不符时停止执行") and the Gate 1 task rules. No new CloudBase environment was created, no payment was initiated, and production was not modified.

## 1. Preflight findings

### Existing environment inventory (read-only)

`tcb env list --json` and `tcb env list --all --json` returned only one environment; Cloud API `DescribeEnvs` returned `Total = 1`.

| Environment | Alias | Region | Status | Package | Mode evidence | Billing evidence |
|---|---|---|---|---|---|---|
| `jealous-mockingbird-d5bne38576d9` | `jealous-mockingbird` | `ap-shanghai` | `NORMAL` | `baas_personal` (个人版) | `PostgreSQL` field present (1 instance), `Meta` includes `postgresql=enable` and `postgre_sql=enable` → **PG mode (V1)** | `PayMode=PREPAYMENT`, `EnvCharged=yes`, `IsAlwaysFree=false`, `FreeQuota=""`, `ExpireTime=2027-01-08 23:59:59`, `IsAutoRenew=true`, `EnableOverrun=true` |

No isolated test environment and no traditional-mode environment exist in the authorized account. V1 is in PG mode and must not be modified or reused as the V2 test environment.

### Traditional-mode creation path and CLI mismatch

- Official database docs distinguish:
  - `database` = native document database used by **traditional mode** (云数据库环境).
  - `database_v2` = PG Document on PostgreSQL, used by **PG mode**.
  - Creating an environment without selecting PostgreSQL results in traditional mode.
- Official Cloud API `CreateEnv` docs (`https://cloud.tencent.com/document/product/876/128592`) list `Resources` values: `flexdb`, `storage`, `function`, `postgresql`. Example 1 uses `["flexdb", "storage", "function"]` (no `postgresql`), which is the traditional-mode-shaped request.
- **CLI 3.9.5 cannot create traditional mode.** `tcb env create --help` states its command creates a PG (PostgreSQL) mode environment and cannot switch database type. The bundled CLI source confirms:
  - `CREATE_ENV_RESOURCES = ['storage', 'function', 'postgresql']`.
  - Its `env create` implementation always sends that resource list to `CreateEnv`.
- Therefore the CLI's supported creation path is a **mode mismatch** for Gate 1. A traditional-mode environment would require direct Cloud API `CreateEnv` with `flexdb` (no `postgresql`) or the CloudBase console creation flow.

### Billing and unexpected-cost check

- `DescribeBillingInfo` shows the account's only environment is an existing paid prepaid `baas_personal` plan; it is not a free/always-free environment (`IsAlwaysFree=false`, `EnvCharged=yes`).
- `DescribeBaasPackageList` with `Source=qcloud`, `TargetAction=new` returned 10 new-purchase packages (including `baas_personal`, `starter`, `startup`, `commercial`, `baas_team`, and enterprise packages), with no free package. `Source=miniapp` returned `baas_personal` and `baas_team`.
- Official pricing docs (`https://cloud.tencent.com/document/product/876/127357`) list:
  - Personal plan `baas_personal`: list price **¥39.9/month** (promotional ¥19.9/month continuous monthly); 40,000 points/month.
  - Free experience plan: ¥0, 3,000 points/month, described as a **one-time redemption code created via the console purchase page**, with restrictions that differ from API purchase; it is not a `CreateEnv` API free tier and was not authorized or confirmed for this account.
- Official `CreateEnv` API docs explicitly state: **"本接口用于购买云开发环境。该接口会自动下单并支付，会在腾讯云账户中扣除余额（余额不足会下单失败）。"** It also supports `AutoVoucher=true` and `Period` (default 1 month).
- **Conclusion**: creating a separate traditional-mode environment through the available authorized API path would automatically order and charge a new paid plan. This exceeds the task's allowance for "no unexpected paid subscription/upgrade" and triggers the README stop condition. No `CreateEnv` call was made.

## 2. Actual versions and API/CLI operations used

| Tool / SDK | Version / status | Used in Gate 1 |
|---|---|---|
| CloudBase CLI | `3.9.5` | Yes — read-only help/source inspection and Cloud API calls below |
| Node.js | `v24.19.0` | Environment version recorded; no Node application executed |
| `@cloudbase/node-sdk` | Not installed or invoked | **No** — blocked before environment/CRUD/transaction stage |

Cloud API operations executed (all read-only):

1. `tcb env list --json`
2. `tcb env list --all --json`
3. `tcb api tcb DescribeEnvs --json` — returned only V1, confirming PG mode and `Total=1`.
4. `tcb api tcb DescribeBillingInfo --json` — returned billing status for V1 only; no credentials or secrets printed.
5. `tcb api tcb DescribeBaasPackageList` with `{"Source":"qcloud","TargetAction":"new","PackageTypeList":["default"]}` and `{"Source":"miniapp","TargetAction":"new","PackageTypeList":["default"]}` — listed available purchase packages; no environment created.

No create, modify, deploy, permission, database, hosting, route, CORS, environment-variable, or billing mutation calls were executed.

## 3. Documentation checked before execution

- Database overview: `https://docs.cloudbase.net/database/introduce` — confirms `database` (traditional native document DB) vs `database_v2` (PG Document) and environment mode mapping.
- Environment overview: `https://docs.cloudbase.net/quick-start/env-overview` — defines PG vs traditional mode and how to distinguish them via `DescribeEnvs` (`PostgreSQL` field non-empty = PG).
- Traditional mode overview: `https://docs.cloudbase.net/quick-start/classic-overview` — traditional mode has native document DB with security-rule-based permissions; PG mode differs.
- Environment creation: `https://docs.cloudbase.net/quick-start/create-env` — creation options (WeChat DevTools, console, `CreateEnv` Cloud API).
- Transaction docs: `https://docs.cloudbase.net/database/transaction` — transactions are server-side `node-sdk` only (`startTransaction`, `commit`, `rollback`, `runTransaction`); snapshot isolation, document locking/write conflict behavior, 10-second limit, `doc`-only operations.
- Permissions docs: `https://docs.cloudbase.net/database/data-permission` — four basic collection permission presets plus security rules; sensitive collections can use "无权限" for server-side-only operations.
- Node.js quick start: `https://docs.cloudbase.net/quick-start/frameworks/nodejs` — `@cloudbase/node-sdk` initialization and `cloudbase.database()` usage.
- Pricing: `https://cloud.tencent.com/document/product/876/127357` — free experience vs personal/standard/enterprise prices and quotas.
- CreateEnv API: `https://cloud.tencent.com/document/product/876/128592` — auto-order/pay warning and `Resources` parameter.
- DescribeEnvs API: `https://cloud.tencent.com/document/product/876/34820`.
- DescribeBaasPackageList API: `https://cloud.tencent.com/document/product/876/78167`.
- DescribeBillingInfo API: `https://cloud.tencent.com/document/product/876/94390`.

The transaction page URL in the task used `.html` and returned 404; the canonical page without `.html` was read.

## 4. Collections, permissions, synthetic CRUD, and transaction tests

| Item | Status | Evidence / reason |
|---|---|---|
| New isolated traditional-mode environment | **BLOCKED** | Not created; CLI forces PG mode and API creation would auto-pay a new subscription |
| Confirm new env mode/region/isolation | **NOT_EXECUTED** | No new environment exists |
| Create `questions_v2`, `users_v2`, `sessions_v2` | **NOT_EXECUTED** | No isolated environment; collections not created |
| Collection permissions / client denial of answer keys and progress | **NOT_EXECUTED** | No environment or rules configured |
| Synthetic CRUD (create/read/update/query) | **NOT_EXECUTED** | Requires isolated environment and server-side credentials |
| Atomic progress + session completion transaction | **NOT_EXECUTED / NOT_VERIFIED** | `@cloudbase/node-sdk` transaction not tested |
| Repeated `sessionId` idempotency (no double count) | **NOT_EXECUTED / NOT_VERIFIED** | No environment and no transaction test |
| Conflicting concurrent update / write-conflict error code | **NOT_EXECUTED / NOT_VERIFIED** | No environment and no concurrent test |
| Real user data / complete question bank migration | **NOT_PERFORMED** | Out of Gate 1 scope; none migrated |
| Production environment unchanged | **PASS** | Only read-only list/describe operations; `DescribeEnvs` still returns `Total=1` (V1 only) and no mutation API was called |

No claim is made that transaction behavior or permissions passed. The absence of a new environment means the Gate 1 acceptance criteria cannot be met.

## 5. Risks and unresolved limits

- **Cost blocker**: a new environment via `CreateEnv` automatically purchases a paid plan (personal plan list ¥39.9/month; promotional pricing may vary). Explicit user approval/budget is required before any creation.
- **No free API path verified**: the free experience plan is documented as a console redemption-code flow, not a `CreateEnv` package; eligibility for this account was not confirmed and must be confirmed via console before relying on it.
- **CLI mode gap**: CloudBase CLI 3.9.5 `env create` only supports PG mode (`storage`, `function`, `postgresql`) and cannot satisfy the traditional-mode requirement; do not use it as-is.
- **Traditional-mode behavior untested**: native document DB limits, document-size limits, index behavior, permission/security-rule enforcement, and server-side transaction conflict codes remain unverified for V2.
- **Credential boundary**: Gate 1 requires server-side credentials for synthetic CRUD/transaction tests; none were exposed or hardcoded. Node SDK credentials should come from existing authorized local login or function runtime only.
- **V1 production**: remains in PG mode and must not be touched; V2 must use a separate environment.

## 6. Exact next steps for Gate 2 (after unblocking)

1. **Obtain explicit user approval** for creating a new paid traditional-mode environment in `ap-shanghai` (confirm package `baas_personal`/budget, 1-month period, manual renewal unless explicitly requested; no silent payment). Alternatively, if the user wants the free experience path, have the user create/authorize a traditional-mode free environment via the console and provide its environment ID.
2. Create the new environment **without PostgreSQL**:
   - Console: choose traditional mode / document DB, not PostgreSQL/PG mode.
   - Or, only after cost approval, direct Cloud API `CreateEnv` with `Resources: ["flexdb", "storage", "function"]` (no `postgresql`), distinct alias such as `wenyan-v2-test`, and no auto-renew unless approved.
3. Verify via `DescribeEnvs` that the new environment has **no `PostgreSQL` field/instances** and is distinct from `jealous-mockingbird-d5bne38576d9`; record actual EnvId, region, package, billing status, and creation evidence.
4. Configure server-side-only access for `questions_v2`, `users_v2`, `sessions_v2` (no public read/write; especially no client access to `answer`). Prefer "无权限" basic permission or restrictive security rules, and verify unauthenticated client access is denied.
5. Install/use the currently supported `@cloudbase/node-sdk` in a repo-external/local test script with authorized credentials only; run synthetic CRUD, repeated-`sessionId` idempotency, and true concurrent-conflict tests inside server-side transactions. Record SDK version and exact error codes; mark anything not demonstrated as `NOT_VERIFIED`.
6. Do not import real users or question-bank data, do not deploy public V2 app, and do not start Gate 2 until this Gate 1 blocker is resolved.

## 7. Gate 1 acceptance checklist

| Criterion | Status | Evidence |
|---|---|---|
| Independent new traditional-mode native document DB environment exists | **BLOCKED** | No environment created; cost approval and mode-compatible creation path needed |
| New environment confirmed traditional mode and separate from production | **NOT_EXECUTED** | No new environment |
| Billing/creation evidence captured without secrets | **PASS** | Read-only `DescribeBillingInfo`, `DescribeBaasPackageList`, `CreateEnv` docs; only account/env summary recorded |
| Permissions and basic CRUD pass | **NOT_EXECUTED** | Blocked before environment creation |
| Server-side atomic/idempotent/concurrent behavior demonstrated or clearly marked blocker | **NOT_VERIFIED / BLOCKED** | No Node SDK transaction test; no unsafe read-modify-write substitute attempted |
| Production unchanged | **PASS** | Read-only calls only; `DescribeEnvs` total remains 1 (V1) |
| Overall Gate 1 | **BLOCKED** | Stop condition triggered by extra-charge risk and CLI PG-mode mismatch |

## 8. Committed files

Only this report is committed by this task:

- `reports/gate1-report.md`

No environment was created, no paid order was placed, no secrets or raw user data were printed or committed, and no Gate 2 work was started.
