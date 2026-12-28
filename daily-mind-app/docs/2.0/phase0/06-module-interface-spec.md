# 后续模块接口规范（阶段 0 · 交付 6/6）

> 日期：2026-12-28　主负责人：lead　依据：`docs/2.0/03-agent-voice-review.md`、`01-architecture-review.md`、`04-data-security-review.md`。本规范是所有 AI 协作的公共契约，未授权不得改动。

## 1. 分层与职责

- **Android 原生层（Kotlin/Java）**：生命周期、随机端口/令牌、Keystore 密钥、WorkManager 唤醒、SAF 迁移/备份、系统分享/文件选择、语音（SpeechRecognizer/TTS）、通知、开机重排。不承载业务逻辑。
- **Python 内嵌后端（Chaquopy）**：全部业务逻辑（收件/去重/日报/待办/学习/深入思考/导入/来源/模型调用/Agent 编排）。通过白名单方法暴露给原生层。
- **Web 前端**：界面、确认卡、语音/文字输入 UI、页面跳转；通过本地 HTTP + JS 桥与后端/原生交互。

## 2. 原生 ↔ Python 桥（白名单）

- 启动：`embedded.start(port, token, dataDir, secretProvider) -> {port}`（随机端口，仅 127.0.0.1）。
- 定时：`embedded.tick()`（采集到期 + 到点总结，由 WorkManager 触发，短时执行后退出）。
- 停止：`embedded.stop()`。
- 密钥：`secretProvider` 由原生实现，Python 只能拿到内存明文，不落盘；`set_api_key()` 在保存/清除时回调。
- 语音：原生识别结果经 HTTP `/agent/chat` 与文字共用；TTS 由原生播报，Python 只返回文本。
- 禁止：暴露任意文件路径、Shell、网络代理、任意 SQL。

## 3. 数据与路径契约

- 数据根：`filesDir/dailymind/`（`DAILY_MIND_DIR` 覆盖，仅测试用）。
- 锁：数据根内 `run.lock`/`inbox.lock`，用 `fcntl`，不引用 `/tmp`。
- 密钥：仅 Keystore 密文落盘；`SECRET_PATH` 独立模式禁用。
- 日志：私有目录 + 统一脱敏；不记录 query 全文、不打印 Key。

## 4. 本地 HTTP 规范

- 只监听 `127.0.0.1`，随机端口；每次启动生成 token；请求需带 token + 校验 Origin/Host；应用退后台关闭端口。
- 现有路由保留（见交付 2 第 9 节）。
- 新增路由：`/source-logs`（来源错误日志查询）、`/agent/*`（Agent 会话与确认）、`/backup/*`、`/export`、`/import/restore`（阶段 1/5）。

## 5. Agent 工具接口规范

- 统一工具定义：`{ name, description, parameters(JSON Schema), level(1|2|3), handler }`。
- 执行循环：`POST /agent/chat {message, conversationId, mode: qa|operate|teach}` → 模型（tools）→ 工具调用 → 校验 → 权限判断 → 执行/挂起确认 → 结果回传 → 最终回复。
- 权限：1 级只读直接执行；2 级写操作必须界面点按确认；3 级（删除/清空/恢复/改 Key）第一版不提供给模型。
- 工具（第一批 28 个，详见 `03-agent-voice-review.md` 第 3 节）：读——查状态/统计/来源/来源状态/日志/今日总结/记录/搜索/报告/待办/学习计划/相关知识；写（确认后）——创建记录、编辑记录、更新待办、创建/更新学习计划、生成日/周总结、导入文件、添加来源、管理分类；open_page 白名单页面。
- 模型兼容：仅对支持 OpenAI 兼容 function calling 的模型开放 operate/teach；否则退回纯问答并提示换模型；绝不靠解析模型输出里的 JSON 执行写操作。
- 日志：SQLite `agent_ops.db`（时间/工具/参数摘要/结果/是否确认/错误），Key 不写入。

## 6. 协作规则（所有 AI 必须遵守）

1. 先读 `00-product-plan.md` 与 `phase0/` 六份交付；先检查现有代码。
2. 遵守本接口规范，不擅自修改其他模块的接口；改动需先经主负责人同意。
3. 不删除已有功能而不说明原因；不用假数据冒充完成；所有修改保留可回滚版本。
4. 每个阶段提交：改动文件清单、测试结果、遗留问题。
5. 最终由主负责人统一集成与验收。
