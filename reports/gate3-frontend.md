# Gate 3 — V2 前端接入与真实浏览器验收

- 状态：**PASS**
- Gate：Gate 3（V2 主 HTML 接入 + 真实浏览器 POST 验收）
- delivery_id：`gate3-frontend-001`
- 版本：`0.5.0`
- 日期：2026-12-26
- 目标：基于已审计 V1 `nov29/index.html` 的界面，接入 V2 服务端 API（`/quiz-v2`），实现断点续答、即时反馈、成绩同步，部署独立 V2 测试站点，完成真实 Chrome 浏览器 POST 验收，V1 保持不变。

## 1. 结论

- V2 独立测试站点已部署并通过真实 Chrome（CDP，Chrome 158.0.8127.108，`headless=new`）验收：全部 11 个场景 PASS。
- 20 题一轮、即时反馈、断点续答、跨用户隔离、弱网/响应丢失/443/非法 JSON/超时/revision 冲突/过期会话的保留与重试、报告链接、移动端单列 + 触控均验证通过。
- V1 三个线上 URL（应用域名 `/`、`/report.html`、CDN `/nov29/index.html`）SHA-256 均保持不变（`6ce45328e3a859386f24a045819508c914fc577ec144d536266f9539e6a461ef` 等），未覆盖、未改动 V1。
- 报告页 `report.html` 属 Gate 4 范围，本 Gate 仅生成相对链接 `report.html?token=` + `encodeURIComponent(token)`，未实现报告页本体。

## 2. 交付物

| 文件 | 大小 | SHA-256 |
| --- | --- | --- |
| `frontend/v2-test/index.html` | 17,117 B | `be4ddf04d93e97da81b4582c3d9d44d65655a38e59f13d28f467f6440b01c927` |
| `frontend/v2-test/v2-client.js` | 10,194 B | `e83d1fd64deaa4929e66d8593e19c52921d5ff050fef570c6eb8076c645789e0` |
| `reports/gate3-frontend.md` | 本报告 | — |
| `tests/frontend.v2.test.js` | 13 项离线测试（见 §7） | — |

部署地址（独立 CloudBase 静态应用 `v2-test`，AppPath `/v2-test`，不覆盖 `nov29` 或根入口）：

- `https://v2-test-jealous-mockingbird-d5bne38576d9.webapps.tcloudbase.com/`

> 注：该测试域名首次访问会先显示腾讯云 CloudBase 的「风险提醒」平台中间页（非本应用页面），点击「确定访问」后进入应用。验收脚本已自动处理该中间页，不影响应用行为。

## 3. 界面与数据流约束（对照 V1）

- 保留 V1 `nov29/index.html`（SHA-256 见上）视觉/交互：中文楷体 `KaiTi`/`Songti` 排版、题目/选项网格布局、即时对错反馈、昵称 + 得分、20 题、报告链接、响应式（`@media(max-width:560px)` 单列）与触控。
- **无** 内嵌 794 题题库、**无** 本地加权选题器、**无** `GET` 写调用、**无** V1 API（`/progress?token` 等）；外部 `v2-client.js`。
- 初始加载仅调用一次 `WenyanV2.start()`；逐题 `WenyanV2.save(session, answers, idx+1)` 本地落缓存，**每答一题零网络请求**；20 题答完后调用 `WenyanV2.complete(session, answers, revision)`。
- 不持久化 token、用户 key、昵称、完整题库；缓存键仅 `wenyan.v2.pending`（localStorage），字段仅 `{sessionId, bankVersion, questionIndex, answers, expiresAtMs, savedAt}`。

## 4. 真实浏览器验收（Chrome CDP）

| # | 场景 | 结果 |
| --- | --- | --- |
| 1 | 20 题一轮 + 即时反馈 + POST start/complete + CORS + 报告链接 | PASS |
| 2 | 同设备刷新在第 8 题精确续答（7 题答案经校验恢复）并完成 | PASS |
| 3 | 不同 token 不能看到旧答案（服务端确认所有权后才清缓存并开新局） | PASS |
| 4 | 弱网（真实网络层断网）于第 20 题失败，保留 20 题答案，恢复后手动重试成功且只应用一次 | PASS |
| 5 | 响应丢失（CDP Response 阶段 `failRequest`，服务端已落库）→ 手动重试返回 `idempotentReplay:true`，不重复计分 | PASS |
| 6 | 注入 HTTP 443 响应 → 保留答案 + 手动重试成功（唯一 443 为刻意注入，无自然 443） | PASS |
| 7 | 注入 HTTP 200 非法 JSON → 保留答案 + 手动重试成功 | PASS |
| 8 | 请求被挂起超过 15s 客户端超时 → 保留答案 + 手动重试成功 | PASS |
| 9 | 服务端 revision 前进 → 真实 HTTP 409 `revision_conflict` → 采纳 `currentRevision` 重试成功（rev 1→2） | PASS |
| 10 | 过期会话（时间戳回拨 1 天）刷新 → 返回 409 `session_expired`、清缓存、安全重置到第 1 题 | PASS |
| 11 | 移动端 390px 单列 + 楷体 + 真实触控选择 | PASS |

### 4.1 关键证据（节选，均不含 token）

主流程（场景 1）API 请求序列：

| 方法 | 路径 | 状态 | 说明 |
| --- | --- | --- | --- |
| OPTIONS | `/quiz-v2/session/start` | 204 | CORS 预检，ACAO=V2 站点源，允许 POST + Content-Type |
| POST | `/quiz-v2/session/start` | 200 | `resumed:false`、20 题、revision 0 |
| OPTIONS | `/quiz-v2/session/complete` | 204 | CORS 预检 |
| POST | `/quiz-v2/session/complete` | 200 | `idempotentReplay:false`、revision 1、summary `{total:20, correct:15, percent:75}` |

- 全部 API 调用仅 `POST` + 预检 `OPTIONS`，**无 GET 写调用**；答题期间 `perQuestionNetworkRequests = 0`。
- `complete` 请求体字段严格为 `{token, sessionId, revision, answers}`；`start` 为 `{token}`（续答时 `{token, sessionId}`）。
- 每条 `OPTIONS` 与 `POST` 响应均校验：`access-control-allow-origin` = V2 站点源；`OPTIONS` 允许 `POST` 与 `content-type`。
- 控制台/异常输出中 token 完全缺失（`tokenAbsentFromConsoleAndExceptions:true`，异常数 0）。控制台仅出现平台中间页 favicon 404 提示，非应用逻辑错误。

### 4.2 缓存校验 / 跨用户隔离

- 每次恢复缓存前，逐一校验缓存 `qid` 与所选选项文本是否与服务器下发会话的 20 题及顺序一致；不一致即清缓存。
- 缓存结构校验（字段集合、UUID sessionId、bank 版本、索引范围、`answers.length === questionIndex`、过期时间与 7 天最大年龄）。
- 不同 token 复用同一浏览器：旧缓存先走显式 `sessionId` 续答，后端返回 404 `session_not_found`，客户端清缓存后再以纯 token 开新局；旧答案、旧 sessionId 不再出现在 localStorage/sessionStorage/Cookie/IndexedDB。
- 过期/已失效会话续答返回 409，客户端清缓存并安全重置到第 1 题，绝不显示旧答案。

### 4.3 错误保留与幂等重试

- 网络错误、HTTP 443、非法 JSON、超时、`revision_conflict` 均**保留完整 20 题答案**并显示可用手动重试按钮，不盲目重开/重复提交。
- 响应丢失（服务端已处理但客户端未收到）后重试返回 `idempotentReplay:true`，按成功处理并清缓存；服务端 `revision` 与 `progress.sessions` 只增加一次，不重复计分。

## 5. V1 不变性证据

| URL | 部署前 SHA-256 | 部署后 SHA-256 | 一致 |
| --- | --- | --- | --- |
| `https://nov29-jealous-mockingbird-d5bne38576d9.webapps.tcloudbase.com/` | `6ce45328…461ef` | `6ce45328…461ef` | ✅ |
| `…/report.html` | `9e555f79…f22ef` | `9e555f79…f22ef` | ✅ |
| CDN `…/nov29/index.html` | `6ce45328…461ef` | `6ce45328…461ef` | ✅ |

部署只新增了 `v2-test/index.html` 与 `v2-test/v2-client.js` 两条 hosting 对象，未改动 `nov29`、根入口或 `build-1129` 等既有条目。

## 6. 安全与数据流

- token 仅在 `location.href` 查询串存在，内存中读取；**不写入** localStorage、sessionStorage、Cookie、IndexedDB，也不出现在日志/控制台。
- 报告中不含任何含 token 的 URL（所有 token 均已 `[REDACTED]`）。
- 未修改网关共享 CORS 策略；部署采用新应用域名（`v2-test-*.webapps.tcloudbase.com`），该源已被网关 CORS 反射允许，未做全局 CORS 变更。
- 仅使用合成 token（`synthetic-gate3-*`）验收；验收结束后通过 CloudBase admin SQL 删除全部合成行，确认 `quiz_kv_v2` 与 `quiz_sessions_v2` 中残留为 0。

## 7. 自动化测试

- `node --test tests/frontend.v2.test.js`：13/13 通过（离线 VM + 内存后端，覆盖缓存结构校验、跨用户隔离、错误保留、幂等重放、`revision_conflict`、过期会话等）。
- 真实浏览器验收为独立 CDP 脚本（临时，未入库），结果见 §4。

## 8. 备注与后续

- 报告页 `report.html` 为 Gate 4 范围；V2 测试页当前生成相对链接 `report.html?token=<encoded>`（同源相对路径，指向 V2 站点），点击在 Gate 4 实现前将返回 404，属预期。
- CloudBase 测试域名首次访问的「风险提醒」中间页由平台提供，与本应用无关；生产绑定自定义域名后不再出现。
- 未启动 Gate 4，未切换任何真实用户或生产流量。
