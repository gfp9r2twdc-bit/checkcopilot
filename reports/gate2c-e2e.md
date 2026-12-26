# Gate 2C 报告 — CloudBase PostgreSQL RPC 端到端交付

- **交付编号**：`gate2c-e2e-001`
- **Gate**：`Gate 2C`（V2 API 版本 `0.4.0`）
- **报告时间（UTC）**：`2026-12-26T02:43:30Z`
- **仓库分支 / 基线提交**：`main` / `5641710815917cfdb4df32a52385bcf94f6ce87f`
- **CloudBase 环境 / 地域**：`jealous-mockingbird-d5bne38576d9` / `ap-shanghai`
- **PostgreSQL 实例**：`postgres-pv20vs5o`（PostgreSQL 17.11，`TenantType=SHARED`）
- **最终连接方式**：**CloudBase PostgREST 服务端 RPC**（`/v1/rdb/rest/rpc/<name>`，`service_role` 权限）
- **V2 HTTP 函数**：`quiz-api-v2`（`lam-ffjdm5tb`，HTTP 类型，`Nodejs20.19`）
- **V2 网关路由**：`/quiz-v2` → `WEB_SCF quiz-api-v2`
- **总体结果**：**PASS** — 连接方式确认、V2 表创建、独立函数部署、HTTP 路由配置、模拟用户端到端测试、报告与 GitHub 推送要求均已满足。

## 1. 范围与安全边界

- 仅修改、创建和部署 **V2** 资源；V1 函数 `quiz-api`、`wechat_gateway`，V1 路由 `/healthz`、`/quiz`、`/wechat`、`/worker`，以及 V1 表 `quiz_kv`、`wechat_jobs`、`wechat_state` 均未修改或写入。
- 所有端到端测试均使用进程内生成的**合成 token**（`synthetic-gate2c-*`）、合成昵称和合成回答；未读取或写入任何真实用户进度/昵称/token。
- 仅对 V1 `/quiz` 和执行只读查询的 `/quiz/progress?token=<合成 token>` 做了非回归冒烟；未调用 V1 `/session` 或任何 V1 写接口。
- 未将 API key、JWT、V1 源码/备份、解密产物、`node_modules`、`package-lock.json` 或临时测试文件提交到仓库；临时密钥和部署暂存目录已在提交前删除。
- 794 题题库 `backend/questions.json` 保持 Gate 2A 原样（794 个唯一 `qid`、150 个单词、摘要不变）；7 天会话 TTL、`/report` 字段白名单（仅 `qid,word,sentence,source`）及 Gate 2A/2B 行为决策均保留。

## 2. CloudBase PostgreSQL 连接方式确认

### 2.1 直接 `pg` 连接不兼容

通过 CloudBase 控制面/CLI 读取实例信息确认：

- `TenantType=SHARED`，`DocumentExt=true`，`VpcConfig` 为空；未提供可直接供外部或函数使用的直连主机/凭据组合。
- 实例信息中的服务端地址为 `30.251.13.28:50827`，观测到 `ssl=off`，PostgreSQL 版本 `17.11`（服务端版本）。
- 本机对该地址/端口的 TCP 探测超时，且当前环境不存在可用的直连凭据/网络路径。
- 因此 Gate 2B 的 `pg` 直连适配器在本环境**不可用**。

### 2.2 采用的替代方案：服务端原子 RPC

- 采用 CloudBase PostgreSQL 的 PostgREST 接口：
  - 基础地址：`https://jealous-mockingbird-d5bne38576d9.api.tcloudbasegateway.com/v1/rdb/rest`
  - 调用方式：`POST /rpc/<function_name>`，`Authorization: Bearer <V2_API_KEY>`，JSON 参数与 SQL 参数名一致。
- 创建专用 V2 API key `quiz-v2-gate2c`，其 PostgREST JWT 角色映射为 `service_role`；密钥仅写入 `quiz-api-v2` 云函数环境变量，未写入源码或仓库，临时本地副本已删除。
- 连通与鉴权验证结果：
  - 带 V2 key 调用 RPC 返回 `jwt_role=service_role`、`current_user=service_role`（临时诊断函数验证后已删除）。
  - 无凭据调用 RPC → HTTP `401`（`MISSING_CREDENTIALS`）。
  - 伪造 Bearer token 调用 RPC → HTTP `401`。
  - 通过 `cloudbase db execute` 管理通道直接调用 RPC 时，因无 PostgREST JWT claims 返回 `42501 forbidden`，说明 RPC 内部角色校验生效。
  - 直接通过 REST 访问 V2 表 → HTTP `403 permission denied`；V2 表已启用 RLS 并撤销 `PUBLIC`/`anon`/`authenticated`/`service_role` 的表权限。
- 服务端 RPC 方案具备原子事务能力：每个 RPC 函数在 PostgreSQL 单条语句事务内执行，使用 `FOR UPDATE` 行锁、固定加锁顺序和条件更新/CAS，不依赖客户端或函数侧读改写。

## 3. 新建 V2 资源与 V1 隔离

### 3.1 V2 PostgreSQL 对象

已应用到目标 CloudBase PostgreSQL 的 V2 对象：

| 对象 | 说明 |
|---|---|
| `public.quiz_kv_v2` | V2 用户进度/修订号/昵称表；`user_key` 为主键并带 `quiz:progress:<64位hex>` 正则约束；默认进度 JSON 与 V1 兼容。 |
| `public.quiz_sessions_v2` | V2 会话题次表；`session_id uuid` 主键，`status` 仅允许 `issued/completed/expired`，`question_ids` 固定 20 个非空元素，含状态一致性约束。 |
| `quiz_sessions_v2_one_issued_per_user_idx` | 部分唯一索引（`WHERE status='issued'`），从数据库层保证每用户同时最多一个已发放会话。 |
| 3 个 `quiz_v2_*` RPC 函数 | `SECURITY DEFINER`、`SET search_path = public, pg_temp`，带 `service_role` 声明校验与最小授权。 |

- `quiz_sessions_v2.expires_at` 默认 `now() + interval '7 days'`；实测 `expires_at - issued_at = 604800` 秒。
- V2 表启用 RLS 且未创建任何放行策略；`PUBLIC`、`anon`、`authenticated`、`service_role` 的表级权限全部撤销，仅通过 RPC 访问。
- V1 表未执行任何 DDL/DML；测试结束后聚合行数仍为 `quiz_kv=4`、`wechat_jobs=13`、`wechat_state=1`（仅聚合计数，未查看真实内容）。

### 3.2 独立 V2 云函数

- 名称：`quiz-api-v2`
- 函数 ID：`lam-ffjdm5tb`
- 类型：HTTP（`WEB_SCF`）
- 运行时：`Nodejs20.19`
- 状态：`Active`
- 超时：`20s`，内存：`256MB`
- 依赖安装：`InstallDependency=FALSE`（无第三方依赖，仅 Node 内置 `fetch`/`http`）
- 环境变量名：`V2_API_KEY`、`V2_ENV_ID=jealous-mockingbird-d5bne38576d9`、`V2_RPC_TIMEOUT_MS=8000`（值未记录在仓库或报告中）
- 代码入口：`backend/index.js`，CloudBase HTTP bootstrap 为 `backend/scf_bootstrap`
- 已移除 `pg` 依赖，`backend/package.json` 版本升至 `0.4.0`

### 3.3 `/quiz-v2` HTTP 路由

- CLI 直接执行 `routes add` 时被系统内部默认域名校验拒绝：`[VerifyHTTPServiceRoute] ... system internal domain ... manual creation or modification is not supported`。
- 改用 CloudBase 声明式网关部署（`cloudbase deploy --only gateway`）仅声明新增路由：
  - `path: /quiz-v2`
  - `target: function:quiz-api-v2`
  - `enablePathTransmission: true`
  - `enableAuth: false`
- 部署前 `--dry-run` 计划仅包含 `create /quiz-v2`；实际执行返回 `ok:true`，域名 `jealous-mockingbird-d5bne38576d9-1515092565.ap-shanghai.app.tcloudbase.com`。
- 部署后路由列表确认：

| 路由 | 类型 | 目标函数 | 状态 |
|---|---|---|---|
| `/healthz` | SCF | `wechat_gateway` | 原有，未变 |
| `/quiz` | WEB_SCF | `quiz-api` | 原有，未变 |
| `/wechat` | SCF | `wechat_gateway` | 原有，未变 |
| `/worker` | SCF | `wechat_gateway` | 原有，未变 |
| `/quiz-v2` | WEB_SCF | `quiz-api-v2` | 新增 |

### 3.4 V2 RPC 函数契约

| RPC | 参数 | 作用 |
|---|---|---|
| `quiz_v2_progress(p_user_key)` | `text` | 只读返回进度/修订号/昵称；用户不存在时返回默认值且不创建行。 |
| `quiz_v2_start(p_user_key, p_session_id, p_bank_version, p_question_ids)` | `text, uuid, text, jsonb` | 原子处理显式会话恢复/过期、旧会话过期、同题库版本恢复或创建新会话；首次无题目 ID 时返回 `need_questions` 及进度，由函数侧按 Gate 2A 算法选出 20 题后二次调用落库。 |
| `quiz_v2_complete(p_user_key, p_session_id, p_bank_version, p_revision, p_answers, p_graded, p_grade_error)` | `text, uuid, text, bigint, jsonb, jsonb, text` | 校验会话归属/状态/题库版本/修订号/答案结构；处理幂等重放、过期、修订冲突；在单事务内计算新进度并 CAS 更新 `quiz_kv_v2`、标记 `quiz_sessions_v2` 完成（`FOR UPDATE` + 条件更新保证并发安全）。 |

- 所有函数校验 `request.jwt.claims->>'role' = 'service_role'`，非法角色抛出 `42501`；`EXECUTE` 权限仅授予 `service_role`（并撤销 `PUBLIC`/`anon`/`authenticated`）。
- 答案正误在受信任的 `quiz-api-v2` 函数内依据内置题库计算，RPC 校验提交的 `p_graded` 与题目顺序、所选选项的一致性后执行原子合并；外部无法绕过函数直接写表或调用 RPC。
- HTTP 层保留 Gate 2B 协议行为：仅接受 `/quiz-v2/` 前缀，严格 JSON/媒体类型/大小/字段/token/UUID/revision/答案校验；错误响应不回显 token、用户 key、SQL 或堆栈；不发送 CORS 凭证头/Cookie；响应带 `no-store` 与 `nosniff`；`/report` 严格过滤为 `qid,word,sentence,source`。

## 4. 测试与验证结果

### 4.1 默认本地测试

在仓库根目录执行：

`node --test tests/*.test.js`

结果：退出码 `0`；`tests 18`、`pass 10`、`fail 0`、`skipped 8`、`duration_ms 251.9007`。其中 8 个跳过项为需显式开启的部署端到端测试（`V2_E2E=1`），其余 10 个为 Gate 2A/2B 核心与协议单元测试，全部通过。

### 4.2 CloudBase 部署端到端测试

在已部署 `/quiz-v2` 上执行（`V2_E2E=1`，通过 `CLOUDBASE_CLI_JS` 指定本机 CloudBase CLI）：

`node --test tests/http.integration.test.js`

结果：退出码 `0`；`tests 8`、`suites 0`、`pass 8`、`fail 0`、`cancelled 0`、`skipped 0`、`duration_ms 131278.9507`。

通过的 8 个端到端测试及覆盖重点：

1. `GET progress/report are read-only and report exposes only approved metadata`
   - `/progress` 对不存在用户只读返回默认进度；`/report` 返回 794 题且每题键严格为 `qid,word,sentence,source`，原始响应中无 `answer`/`options`/`modern`；无 token 回显；不创建 V2 行。
2. `start issues one seven-day session, resumes it on retry/explicit id, and never writes progress`
   - 签发单个 UUID 会话、20 道唯一题、7 天 TTL、修订 0；默认/显式 sessionId 重试均恢复同一会话且不增加行、不写进度；默认昵称为 `匿名用户`。
3. `complete is atomic, revision conflicts write nothing, and replay is idempotent`
   - 15/20 完成写入摘要 `{total:20,correct:15,percent:75}`、修订 `0→1`、进度逐题状态与 `last` 正确；错误 revision 返回 `409` 且无任何写入；相同答案重放返回同一 `completedAt`、`idempotentReplay:true`；改答案返回 `409 session_already_completed`；完成后可开启下一轮。
4. `expired sessions transition to expired, reject completion, and are replaced by start`
   - 强制过期会话在 complete、显式 resume、默认 start 下均持久化为 `expired` 并拒绝完成；新 start 签发新会话；旧会话不能完成，新会话正常完成。
5. `bank version and ownership guards reject stale or foreign sessions`
   - 旧 `bank_version` 返回 `409 session_bank_outdated` 并阻止完成；新 start 过期旧会话；跨用户使用他人 session 返回 `404 session_not_found` 且不为攻击者创建用户行。
6. `concurrent completion applies exactly one progression and replays/conflicts safely`
   - 4 个并发相同完成请求：恰好 1 个 `idempotentReplay:false` 写入、3 个幂等重放，修订仅到 1、摘要与完成时间一致；2 个并发不同答案请求：1 个 `200`、1 个 `409 session_already_completed`，进度仅增加一次。
7. `HTTP validation rejects bad paths, methods, media types, payloads and never echoes tokens`
   - 覆盖错误前缀/未知路径/原型路径、错误方法、OPTIONS、错误媒体类型、非法/非对象 JSON、超 64KiB 载荷、额外/缺失字段、query-only token、非法 token/UUID/revision/答案数量/顺序/选项等；所有错误状态码正确且不回显 token/SQL/堆栈；会话仍为 `issued`、进度修订仍为 0。
8. `V1 gateway routes remain intact and read-only V1 quiz endpoints still respond`
   - `/quiz` 健康检查 `200` 且仍指向 `quiz-api`/`quiz_kv`；`/quiz/progress?token=<合成 token>` 只读 `200` 返回默认进度，确认 V1 路由未被破坏。

补充探测：

- `/quiz-v2/progress?token=<合成 token>` 经网关路由返回 `200` 与正确 JSON。
- `/quiz-v2` 精确根路径、`/quiz-v2/unknown` 返回 `404`；`/quiz-v2evil/...` 被网关拒绝为 `404 INVALID_PATH`，未误入 V2 函数。
- 端到端测试 `after()` 清理所有合成用户行；测试后查询确认 `quiz_kv_v2=0`、`quiz_sessions_v2=0`。
- 测试代码仅通过 CloudBase CLI 管理通道执行合成数据准备/过期时间调整/断言/清理；生产请求路径为浏览器/测试 HTTP → 网关 `/quiz-v2` → `quiz-api-v2` → PostgREST RPC → PostgreSQL，不包含 CLI 管理调用。

## 5. 提交文件与校验和

| 文件 | 字节数 | SHA-256 | 状态 |
|---|---:|---|---|
| `backend/index.js` | 9,187 | `a1c9d7a589bed87ca19c6d856a447ecd200dd1db008f41739e9acdab5b174875` | 重写为 RPC-only 适配器 |
| `backend/package.json` | 286 | `a9ce5f8ff60b846bd594ace37db0a492338031c4903cf56bea1df596d5142ea5` | 版本 `0.4.0`，移除 `pg` |
| `backend/scf_bootstrap` | 122 | `564296039036544aa48fa45aadb7bcd4b0d3969df2ef3556d5491093fa9cb6ee` | 新增，LF 行尾，HTTP 函数启动脚本 |
| `backend/core.js` | 3,686 | `d6ae46e0007d63550da8a7af55e1cb3b3536c291ad3101f109dad6583db5aacd` | 未改，Gate 2A 核心 |
| `backend/questions.json` | 300,122 | `ae74720157a0fb38fcf9ce09829c81014b1e4653668c3983332567de3d90f3a0` | 未改，794 题题库 |
| `sql/v2-schema.sql` | 2,299 | `760d31bc8da253a56f48450cf94f776214e04f45380d348fc8b42824722566d5` | 最终 V2 表/索引/RLS/权限 |
| `sql/v2-rpc.sql` | 16,154 | `2a2541beea7490c49eed58a34804a806422df7293f7b2d6104f27d8e2849c9b1` | 新增，V2 RPC 定义与授权 |
| `tests/http.integration.test.js` | 30,899 | `494d843052df663460d69307e10658c659fc1f11663fe77a965552ac7702749e` | 替换为部署端到端测试 |
| `reports/gate2c-e2e.md` | — | — | 本报告 |

未提交：`backend/node_modules/`、`package-lock.json`、临时部署目录、API key 文件、日志、V1 源码/备份、任何真实用户数据或合成测试临时文件。

## 6. 限制与运维注意

1. **依赖 CloudBase PostgREST/网关**：V2 函数通过公网网关地址调用 PostgREST RPC；若网关或 API key 失效，接口返回安全的 `500 internal_error`。`V2_API_KEY` 仅存于云函数环境变量，轮换时需同步更新函数配置。
2. **RPC 角色校验为必要防线**：CloudBase PostgREST 不会强制执行 PostgreSQL `EXECUTE` 撤销/授权，因此三个 `SECURITY DEFINER` 函数都在入口校验 PostgREST JWT `role=service_role`；V2 表本身无表级访问权限。
3. **题库校验在 V2 函数侧**：`quiz-api-v2` 使用内置 794 题题库计算正误并校验答案，SQL 侧校验答案/评分载荷结构与顺序并原子合并；因此必须保护函数代码与 `V2_API_KEY` 不被篡改/泄露。
4. **两阶段 start**：首次 start 在无题目 ID 时由 RPC 返回 `need_questions`，函数侧选 20 题后再次调用 RPC 落库；唯一部分索引和行锁确保同一用户不会被并发创建多个 `issued` 会话。
5. **前端与真实流量**：本次完成 Gate 2C 后端 API、路由与模拟用户端到端验证；未部署 `/v2-test/` 静态前端，也未迁移任何 V1 数据或切换真实用户流量。

## 7. Gate 2C 验收清单

| 验收项 | 结果 | 证据 |
|---|---|---|
| CloudBase PostgreSQL 连接方式确认 | **PASS** | `SHARED` 实例无直连能力；采用 PostgREST RPC；连通/鉴权/权限探测全部完成（第 2 节）。 |
| V2 数据表创建 | **PASS** | `quiz_kv_v2`、`quiz_sessions_v2`、部分唯一索引、RLS 与撤权已创建并验证（第 3.1 节）。 |
| 独立 V2 云函数部署 | **PASS** | `quiz-api-v2` / `lam-ffjdm5tb` 独立部署并 `Active`，无 `pg` 依赖；V1 函数未改（第 3.2 节）。 |
| `/quiz-v2` HTTP 路由配置 | **PASS** | 声明式网关仅新增 `/quiz-v2`；原 4 条 V1 路由保持不变（第 3.3 节）。 |
| 模拟用户端到端测试 | **PASS** | 部署端到端 8/8 通过，覆盖签发/恢复/完成/冲突/重放/过期/并发/权限/协议/V1 冒烟；测试后合成数据清零（第 4 节）。 |
| V1 未修改 | **PASS** | V1 函数、路由、表、附录行数未变；仅只读冒烟 `/quiz` 与 `/quiz/progress` 合成 token。 |
| 报告生成并推送 GitHub | **PASS** | 本报告已写入 `reports/gate2c-e2e.md`，随 V2 相关文件提交并推送 `main`。 |
