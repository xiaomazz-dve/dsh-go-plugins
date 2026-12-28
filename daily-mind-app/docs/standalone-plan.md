# 每日大脑独立 APP + 内置 AI Agent —— 技术实施方案

> 状态：待用户确认（2026-12-28）
> 范围：审查结论、架构方案、分阶段计划、文件修改清单、数据迁移、风险与工作量。
> 原则：先方案、后实施；每阶段测试通过再进入下一阶段；不推倒重写、不丢历史数据。

---

## 一、现有项目审查结论

### 1.1 仓库与同步情况

- 仓库：`https://github.com/xiaomazz-dve/dsh-go-plugins`，当前 `main` 与 `origin/main` 同步（0 ahead / 0 behind）。
- 相关目录（同一仓库）：
  - `daily-mind-app/`：安卓外壳（Java，手工 `aapt2 + javac + d8` 构建）。
  - `local-daily-mind/`：DSH Go 原生插件 + Python 后端 + Web 前端 + 测试。
- 本机副本 `/root/DSH/daily-mind`、`/root/DSH/dailymind-app` 与仓库 `main` 的文件一致，没有未提交改动。
- 基线测试：`make test` 通过（41 个 Python 用例 + Node 用例，全部离线），改动前记录下来，后续每阶段都要保持全绿。

### 1.2 现有组成（实测）

| 组件 | 位置 | 规模 | 说明 |
|---|---|---|---|
| 安卓壳 | `daily-mind-app/android/` | `MainActivity.java` 271 行、`ShortcutHelper.java` 34 行 | WebView 固定打开 `http://127.0.0.1:8790/app/`；支持分享写入、文件选择、返回键处理；包名 `com.xiaomazz.dailymind`，版本 1.3（versionCode 4），minSdk 23 / target 34 |
| Python 后端 | `local-daily-mind/backend/daily_mind.py` | 3671 行 | 标准库 HTTP 服务；收件库 JSONL、日报/周报/月报、待办、学习计划、深入思考、模型配置、导入解析、总结生成 |
| 适配器 | `backend/adapters/` | dsh 249、dedao 175、deepseek 474、grok 670 行 | dsh 读 `/root/.dsh/sessions`；dedao 调 `getnote` CLI；deepseek/grok 通过 `adb -s 127.0.0.1:5555 shell` 做虚拟屏采集 |
| Web 前端 | `backend/app/` | app.js 2229 行、styles.css 427 行、index.html 54 行 | 四个底部页：今日 / 收件箱 / 报告 / 行动；设置里有模型配置；已有导入向导 |
| DSH Go 插件 | `local-daily-mind/lib/index.js` | 1741 行 | 负责拉起 Python 守护进程（`127.0.0.1:8790`）、保活、面板入口 |
| 数据 | `/sdcard/Download/DSH-Go/DailyMind/` | 约 900 KB；`inbox.jsonl` 271 行；每日报告 14 个文件 | 历史数据完整：daily/weekly/replies/plans/thinking/actions/config/status 等 |

### 1.3 关键依赖（决定独立化的难点）

1. **Python 运行环境**：现在由 DSH Go 的 Ubuntu 环境提供，APK 内没有 Python。要独立，必须把 Python 运行时和业务代码一起打进 APK。
2. **外部进程调用**：
   - dsh 适配器：读 `/root/.dsh/sessions`（只有 DSH Go 环境里存在）。
   - dedao 适配器：调用 `getnote` CLI。
   - deepseek / grok 适配器：`adb -s 127.0.0.1:5555 shell` 操作虚拟屏（DSH Go 的 adb 通道）。
   这三类在 APK 里默认都不存在，必须改造；不能假设能直接跑。
3. **模型 Key**：现在存在 `~/.dsh/daily-mind-model.json`（文件权限 600）并支持 DSH 账号登录态；不是 Android Keystore 加密，需改造。
4. **存储位置**：共享存储 `/sdcard/...`，FUSE 不支持 `flock`，锁文件放 `/tmp`；Android 应用私有目录需要调整锁路径。独立后按需求迁移到 APP 私有存储。
5. **后台**：现在靠 DSH Go 插件保活的守护进程 + 自带定时循环；APK 独立后需要 Android 后台唤醒机制。
6. **构建方式**：目前是手工脚本，没有 Gradle/Kotlin；Chaquopy 只能走 Gradle 构建，必须换构建体系。
7. **设备环境**：手机 Android 16、arm64-v8a、8 核、14 GB 内存、约 19 GB 可用磁盘；本机可访问 Google Maven / Maven Central / Gradle 分发站；JDK 21（javac 17），Gradle 未安装。

### 1.4 结论

- 现状是「独立图标 + WebView 壳 + 仍依赖 DSH Go 的 Python 后台」，**还不满足独立运行**。
- 业务核心（收件、日报、待办、学习、总结、导入、模型设置）**质量可用**，值得复用；真正不能直接搬的是四个依赖外部 App/环境的适配器。
- 推荐继续复用 Python 业务核心（Chaquopy 嵌入），Android 侧补齐壳、密钥、语音、后台、迁移；**不重写业务逻辑**。

---

## 二、目标架构

```
┌──────────────────────── 安卓 APP（Kotlin/Java）────────────────────────┐
│  生命周期/启动   数据迁移(SAF)   Keystore 密钥   SpeechRecognizer/TTS    │
│  后台唤醒(WorkManager)  通知   分享入口  文件选择器   SQLite(操作日志)   │
│        │ Chaquopy（Python 3.12 运行时 + 业务代码 + Web 前端资源）        │
│        ▼                                                              │
│  Python 本地服务 127.0.0.1:随机端口                                     │
│    收件库 / 日报 / 待办 / 学习 / 来源 / 错误日志 / 导入解析 / 总结        │
│    Agent 引擎：工具注册 → 参数校验 → 权限分级 → 确认 → 执行 → 记录       │
│    模型调用（OpenAI 兼容 /chat/completions，支持 function calling）      │
│        ▲                                                              │
│  WebView 前端（现有界面 + AI 悬浮入口/对话面板/确认卡片/语音按钮）        │
└───────────────────────────────────────────────────────────────────────┘
数据：APP 私有目录 filesDir/dailymind/（格式沿用 JSONL/JSON）
      filesDir/dailymind/agent_ops.db（SQLite，仅 Agent 操作记录）
模型 Key：Android Keystore 加密保存 → 启动时解密 → 仅内存传给 Python，不落盘
```

关键决策（建议）：

- **D1 运行时**：Chaquopy 17.2 + Python 3.12 + Gradle 构建；只打包 arm64-v8a（用户手机是 arm64，APK 更小）。若阶段 0 验证失败，再评估回退方案（见风险 R1），不提前决定。
- **D2 数据存储**：历史数据继续用现有 JSONL/JSON，格式不变，保证迁移与回滚简单、不丢数据；SQLite 只用于新增的 Agent 操作日志。需求里的「SQLite 作为核心存储」暂不以重写迁移为代价，后续有性能需要再做（可单独评估）。
- **D3 Agent 放 Python**：工具直接调用后端函数，无需再绕一层 HTTP；权限/确认/日志都在同一套里，可在本机用 unittest 测试。Android 只负责输入输出与系统能力（语音、文件选择、页面跳转在 Web 端）。
- **D4 来源适配器**：第一版保证「文件导入 / 分享 / 手动记录」；四个自动采集适配器在独立 APP 内标记为「暂不支持自动导入」（不静默失败）。DSH 适配器后续可改为读取用户导出的会话文件；DeepSeek/Grok 的读屏（Shizuku/无障碍）作为后续独立升级，不影响核心功能。
- **D5 迁移后数据归属**：迁移成功后 APP 私有目录为唯一数据源；手机共享目录里的旧数据保留为只读归档（不删除）。DSH Go 插件不再作为数据写入方。**此点需用户确认**。
- **D6 语音**：第一版点击麦克风说话（SpeechRecognizer + TextToSpeech），不做唤醒词/实时连续对话。
- **D7 构建**：阶段 0 验证后，正式构建切换到 Gradle；旧 `build_apk.sh` 保留作历史回退方式，不再作为发布路径。

---

## 三、分阶段实施计划

每个阶段结束都要：① 现有 + 新增测试通过；② 生成 APK 并真机验证关键路径；③ 更新 README 与本方案状态；④ 记录测试结果。阶段 0 通过后才动产品代码。

### 阶段 0：技术验证（不改产品代码）

目标：用最小工程验证 Chaquopy 在本机可构建、可安装、Python 能力可用，并测出关键指标。

验证内容（单独包名 `com.xiaomazz.chaquospike`，不覆盖现有每日大脑）：

1. Gradle wrapper + AGP + Chaquopy 17.2 + Python 3.12 构建成功，APK 可安装启动。
2. Python 模块启动；本地 HTTP 服务可绑定 127.0.0.1 并返回。
3. `filesDir` 读写、`sqlite3`、`fcntl.flock`、`zoneinfo("Asia/Shanghai")` 是否可用。
4. Python 发 HTTPS 请求（DeepSeek 或任意 HTTPS）是否可靠；证书问题是否需 `certifi`。
5. Python 通过 Chaquopy `java` 模块回调 Kotlin（Keystore 读写）是否可用。
6. 实测：构建耗时、Gradle 下载量、APK 体积、冷启动到本地服务可用的时间。

通过标准：1–5 全部可用，APK 体积可接受（预计增加约 20–40 MB），整机内存/启动时间无明显异常。
失败处理：若 Chaquopy 不可行（构建失败且短期无法解决），提交替代方案（Kotlin 重写可独立部分 / 其他嵌入方案）再决策，不硬推。

### 阶段 1：核心独立化

目标：不装 DSH Go 也能打开 APP 使用核心功能；历史数据可迁移且可回滚。

内容：

1. 工程改造为 Gradle + Chaquopy 模块；构建时把 `local-daily-mind/backend` 同步进 APK（单一源码，避免两份代码漂移）。
2. Android 启动流程：启动 Python 服务（随机端口）→ WebView 加载 → 启动失败/后台异常有独立错误页与「重试」，不再引导去 DSH Go。
3. Python 后端「独立模式」：
   - `DAILY_MIND_DIR` 指向 APP 私有目录；锁文件改到私有目录；`SECRET_PATH` 不再落盘（Key 仅内存，由 Kotlin 启动时注入）。
   - 移除/旁路 DSH 账号登录态；模型改为用户自己的 API Key（OpenAI 兼容接口）。
   - 来源适配器在独立模式下的可用性标记；不可用的给出明确说明。
   - 定时循环交给 Android 唤醒（WorkManager 定时调用 Python 的「到点检查」），复用原有调度计算。
4. 数据迁移（详见第四节）：首次启动检测旧目录 → 用户确认 → SAF 选择旧数据文件夹（直接路径可读时自动检测）→ 复制到暂存 → 校验 → 原子切换 → 记录迁移清单；失败回滚；原数据不删。
5. 模型配置：现有设置页保留；Key 保存/清除改走 Keystore；测试连接可用；不再依赖 DSH 账号。
6. 现有功能回归：今日、收件箱、报告、行动、分享、手动记录、导入向导、日报生成。

阶段出口测试：
- Python 单测全部通过；新增独立模式/迁移/锁/时区用例。
- 真机：断网可查看本地数据；重启手机可启动；迁移后收件条数一致、日报文件 sha256 一致、不重复；模拟迁移中断可恢复；卸载重装不误删旧目录。
- 不依赖 DSH Go（可先卸载或停止服务验证）。

### 阶段 2：内置 AI Agent

内容：

1. `设置 → AI 助手`：API 地址 / 模型名 / API Key（Keystore）/ 参数 / 测试连接 / 切换模型 / 连接状态；保留 OpenAI 兼容扩展。
2. 工具注册中心（见第五节 13 个工具）+ 参数校验 + 权限分级 + 用户确认 + 执行日志（SQLite）+ 对话上下文。
3. Agent 循环：用户输入 → 模型（tools 参数）→ 工具调用 → 本地执行 → 结果回传 → 最终回复；最大步数限制、超时、失败提示。
4. 前端 AI 对话面板（全局入口）、确认卡片（一/二/三级）、正在执行与取消。
5. 模型兼容：支持 function calling 的模型直接调用；不支持的模型给明确提示并可切换，不用有风险的「猜 JSON」执行写操作。

阶段出口测试：
- 工具单测：每个工具的参数校验、权限级别、成功/失败返回；确认流程（拒绝时不执行、不产生副作用）。
- 真机：用真实 Key 问答、查询真实数据、生成总结、打开页面；高风险操作必须确认；断网/Key 错误/限流有清楚提示；确认 Key 不以明文出现在配置、日志、日志文件中。
- 已有 41 个用例与阶段 1 用例保持通过。

### 阶段 3：内置语音助手

内容：全局悬浮 AI 入口（所有主页面）；点击麦克风说话 → 识别 → 同一条 Agent 管线；回复文字 + TTS 播报；可停止/打断；语音与文字共用同一对话与工具；三种模式（问答/帮我操作/教我使用），助手能打开对应页面；新手引导首次介绍。

阶段出口测试：
- 真机：普通话识别、播报、停止、无网络提示；语音生成的写操作仍需确认；与文字模式上下文一致。
- 权限拒绝/无语音服务时友好降级为文字输入。

### 阶段 4：申请新软件 + 体验收尾

内容：来源页「没有我要的软件？申请新软件」；表单收集 7 项；AI 整理需求模板；复制/分享/（可选）打开 DSH Go；说明不直接控制 DSH Go 输入框，不执行模型生成的代码；引导文案去除技术术语。

阶段出口测试：真机走通申请流程；模板内容真实可复制；生成的文本不包含假执行结果。

### 阶段 5：整体回归、打包、安装与交付

内容：全量回归（阶段 1–4 测试矩阵）；构建正式 APK；真机安装与首次启动/迁移验收；更新 README、架构说明、Agent 工具接口说明、API Key 配置说明、数据迁移说明、测试报告、用户使用说明。

---

## 四、数据迁移方案（不丢、不重复、可回滚）

1. **检测**：首次启动若私有目录无数据，且检测到旧目录（优先 SAF 让用户选 `/sdcard/Download/DSH-Go/DailyMind`；有直接读权限时自动定位），提示用户迁移。
2. **盘点**：读取 `inbox.jsonl`（行数、条目 id 集合、字段校验）、`actions.json`、`daily/`、`weekly/`、`replies/`、`plans/`、`thinking/`、`topics.json`、`config.json` 等，计算每个文件 sha256 与数量。
3. **复制**：全部复制到私有目录下的临时目录 `migrate-staging-<时间戳>/`，**不覆盖当前数据**；原目录不动。
4. **校验**：逐文件 sha256 比对；`inbox.jsonl` 行数、每行 JSON 可解析、id 集合一致；日报/周报数量一致；`actions.json` 可解析；统计结果与迁移前一致。
5. **切换**：校验通过后写入 `migration.json`（来源、时间、文件清单、sha256、数量），再把暂存目录原子重命名为正式数据目录（或按 id 合并，已有数据先备份）；使用 `inbox` 的 id 去重，保证不重复。
6. **失败/中断**：任一步失败删除暂存，正式数据保持不变；崩溃后下次启动发现未完成的暂存 → 清理并重新提示；迁移成功后重复检测不再弹窗（除非用户主动重新迁移）。
7. **原数据**：保留不删；清理只能在设置里单独操作并二次确认（本计划不默认提供自动清理）。
8. **验证场景**：首次迁移、已迁移后重复检测、迁移中途断电/杀进程、旧目录缺文件、损坏行、部分文件缺失、数据量增长后再次迁移。

---

## 五、AI Agent 设计

### 5.1 工具清单（第一版）

统一工具描述：`name / description / 参数 JSON Schema / 权限级别 / 校验 / 返回结构 / 错误 / 日志`。工具只能调用后端已有业务函数，不提供任意 Shell、任意代码、任意文件路径。

| 工具 | 级别 | 实现 | 说明 |
|---|---|---|---|
| get_app_status | 1 | 读 `/status` 数据 | APP 运行状态、后台是否就绪、最近采集/总结 |
| get_today_stats | 1 | 现有今日统计 | 今天收集条数、来源分布 |
| get_sources | 1 | 现有来源列表 | 来源名称、连接状态 |
| get_source_status | 1 | 现有来源状态 | 某来源最近成功/失败、下次时间 |
| get_source_logs | 1 | 新增 `/source-logs`（读 run.log 尾部） | 过滤最近错误，内容截断 |
| retry_source | 2 | 现有采集入口 | 独立模式仅对可用来源开放；不可用则说明 |
| import_file | 2 | 打开系统文件选择器 → 现有 `/import/preview` → 确认 → `/import/commit` | 不读取任意路径；必须用户选文件 |
| generate_summary | 2 | 现有 `summarize_day` | 会调用模型、覆盖当天总结（先确认） |
| get_today_summary | 1 | 现有今日总结 | 读取真实日报 |
| get_todos | 1 | 现有待办 | 读取 |
| update_todo | 2 | 现有 `apply_action` | 单个/批量都需确认；批量一次确认列出全部变更 |
| add_source | 2 | 现有 `save_source_payload` | 只允许当前支持的来源类型 |
| open_page | 1 | 前端白名单页面 | 今日/收件箱/报告/行动/设置/来源/AI 面板 |

- 三级操作（删除记录、清空收件库、删除来源、删除日报、覆盖重要配置）**第一版不提供给模型**；若后续加入，代码层强制二次确认，模型无法绕过。
- 「帮我整理一下」这类模糊指令不得推导为删除；模型必须说明将做什么并等待确认。

### 5.2 执行与确认

```
用户输入 → 后端 /agent/chat → 模型（tools）→ 工具调用
  → 参数校验 → 权限判断
      ├ 一级：直接执行 → 结果
      ├ 二级：返回 pending 确认 → 前端显示「将要做的事」→ 用户同意才执行；拒绝则返回「用户取消」
      └ 三级：双重确认（第一版无）
  → 结果回传模型 → 最终回复（含 open_page 动作时前端跳转）
执行日志：SQLite 记录时间、工具、参数摘要、结果、是否确认、错误；Key 不写入日志。
```

- 前端对话面板与语音共用同一套 `/agent/*`，不维护两套逻辑。
- 所有工具结果都是真实执行结果，失败就如实说明，不编造。
- 上下文：最近 N 轮对话 + 当前页面；数据库存会话，可查看历史。

### 5.3 模型与密钥

- 支持任何 OpenAI 兼容 `/chat/completions`：自定义 baseUrl、模型名、Key、temperature、maxTokens、是否关闭 thinking。
- Key 用 Android Keystore（AES-GCM）加密，密文存 SharedPreferences；界面只显示掩码；日志/错误信息脱敏；启动时由 Kotlin 解密后注入 Python 内存，不写 `config.json`。
- 更换 Key/模型无需重装；测试连接发送最小请求。连接状态（已配置/未配置/测试结果）可见。
- 若所选模型不支持 function calling，明确告知并让用户切换；不静默降级为任意执行。

---

## 六、文件修改清单

### 6.1 新增文件

| 路径（仓库相对） | 阶段 | 内容 |
|---|---|---|
| `daily-mind-app/settings.gradle.kts` | 0 | Gradle 工程声明 |
| `daily-mind-app/build.gradle.kts` | 0 | 根构建脚本（AGP、Kotlin、Chaquopy 版本） |
| `daily-mind-app/gradle.properties` | 0 | 内存、AndroidX 开关等 |
| `daily-mind-app/gradle/wrapper/*` | 0 | Gradle Wrapper |
| `daily-mind-app/android/build.gradle.kts` | 0 | app 模块；Chaquopy 配置（Python 3.12、arm64-v8a）、依赖 |
| `daily-mind-app/android/src/com/xiaomazz/dailymind/PythonRuntime.java` | 1 | 启动 Python、注入数据目录/秘钥、获取端口、重启、错误状态 |
| `daily-mind-app/android/src/com/xiaomazz/dailymind/SecureStore.java` | 1 | Keystore AES-GCM 加密存取 API Key |
| `daily-mind-app/android/src/com/xiaomazz/dailymind/SecretBridge.java` | 1 | Python 回调（存/读/清除 Key） |
| `daily-mind-app/android/src/com/xiaomazz/dailymind/DataMigrator.java` | 1 | 旧目录检测、SAF 复制、校验、原子切换、回滚 |
| `daily-mind-app/android/src/com/xiaomazz/dailymind/ScheduleWorker.java` | 1 | WorkManager 定时唤醒 Python 到点检查 |
| `daily-mind-app/android/src/com/xiaomazz/dailymind/BootReceiver.java` | 1 | 开机后重新排期 |
| `daily-mind-app/android/src/com/xiaomazz/dailymind/WebBridge.java` | 1 | 从 MainActivity 拆出的 JS 接口（分享、文件、页面、语音） |
| `daily-mind-app/android/src/com/xiaomazz/dailymind/VoiceController.java` | 3 | SpeechRecognizer + TextToSpeech 封装 |
| `daily-mind-app/android/src/com/xiaomazz/dailymind/web/AgentPanel`（前端资源） | 2 | 见下（Web 前端改动在 `backend/app/`） |
| `local-daily-mind/backend/agent.py` | 2 | Agent 循环、工具注册/校验/权限/确认、调用记录 |
| `local-daily-mind/backend/tools.py` | 2 | 13 个工具定义与实现（调用现有函数） |
| `local-daily-mind/backend/standalone.py` | 1 | 独立模式辅助：路径、锁、时区、秘钥桥、启动服务 |
| `local-daily-mind/backend/embedded.py` | 1 | 供 Chaquopy 调用的入口（start/stop/next-tick/health） |
| `local-daily-mind/test/test_standalone.py` | 1 | 独立模式、迁移校验、锁、时区用例 |
| `local-daily-mind/test/test_agent.py` | 2 | 工具校验、权限、确认不执行、日志脱敏 |
| `daily-mind-app/docs/standalone-plan.md` | 0 | 本方案 |
| `daily-mind-app/docs/architecture.md`、`agent-tools.md`、`migration.md`、`api-key.md`、`test-report.md`、`user-guide.md` | 5 | 最终交付文档 |
| `daily-mind-app/scripts/verify_apk.sh` | 0 | 校验 APK 内容（Python 运行时、签名、版本）与基本安装检查 |
| `daily-mind-app/docs/migration-manifest-示例.json`（或运行时生成） | 1 | 迁移清单格式说明 |

### 6.2 修改文件

| 路径 | 阶段 | 修改内容 |
|---|---|---|
| `daily-mind-app/android/src/com/xiaomazz/dailymind/MainActivity.java` | 1 | 动态端口、启动 Python、迁移入口、错误页/重试、去掉对 8790 与 DSH Go 的强依赖、扩展 JS 接口 |
| `daily-mind-app/android/AndroidManifest.xml` | 1/2/3 | minSdk 24；补充 RECORD_AUDIO、POST_NOTIFICATIONS、RECEIVE_BOOT_COMPLETED 等；WorkManager/Boot 接收器；版本号 |
| `daily-mind-app/android/assets/offline.html` | 1 | 区分「正在启动」「启动失败」「重试」；不再引导 DSH Go |
| `daily-mind-app/android/res/values/strings.xml` | 1/2 | 新文案（普通用户能懂） |
| `daily-mind-app/README.md` | 0/1/5 | 从「依赖 DSH Go」改为独立运行说明、构建方式、迁移说明 |
| `daily-mind-app/build_apk.sh` | 0 | 保留作历史构建；Gradle 验证通过后标注不再用于发布（或删除） |
| `local-daily-mind/backend/daily_mind.py` | 1/2 | 独立模式环境变量；私有目录与锁；去 DSH 账号鉴权；`/source-logs`；Agent 接入；`llm_chat` 支持 certifi/代理；到点检查函数 |
| `local-daily-mind/backend/adapters/dsh.py` | 1 | 独立模式下标明不可用/后续改文件导入；不再假设 `/root/.dsh` |
| `local-daily-mind/backend/adapters/dedao.py` | 1 | 独立模式标记不可用（保留代码供插件） |
| `local-daily-mind/backend/adapters/deepseek.py` | 1 | 独立模式标记不可用（后续读屏升级再接入） |
| `local-daily-mind/backend/adapters/grok.py` | 1 | 同上 |
| `local-daily-mind/backend/app/index.html` | 2/3/4 | 全局 AI 悬浮入口、对话面板、确认卡片、语音按钮、新手引导、申请新软件入口 |
| `local-daily-mind/backend/app/app.js` | 1/2/3/4 | API 端口自适应；Agent 调用与确认；语音（经 Android 桥）；模型配置接 Keystore 桥；设置页 AI 助手分区；不可用来源提示；来源申请流程 |
| `local-daily-mind/backend/app/styles.css` | 2/3/4 | AI 面板、确认卡、悬浮按钮、引导样式（保持简洁、竖屏） |
| `local-daily-mind/backend/requirements.txt` | 0/1 | 独立构建依赖清单（建议仅在需要时加 `certifi`，尽量零第三方依赖） |
| `local-daily-mind/README.md` | 1/5 | 独立运行与模型/Key/迁移说明 |
| `local-daily-mind/lib/index.js` | 1 | 保持插件兼容；必要时适配后端路径/启动方式变化（不破坏现有插件使用） |
| `local-daily-mind/test/test_backend.py` 等 | 1/2 | 按需补充断言；保持现有 41 用例通过 |
| `.github/workflows/test.yml` | 1 | 增加 Gradle/Chaquopy 构建检查（如可行；不影响现有 test） |
| 根 `README.md` | 5 | 项目整体说明更新 |

---

## 七、测试计划

| 阶段 | 自动化 | 真机验收 |
|---|---|---|
| 0 | Gradle 构建、APK 校验脚本 | 安装验证包，Python 能力逐项验证 |
| 1 | `make test` + `test_standalone.py`（迁移、锁、时区、独立模式） | 断网查看、重启启动、迁移完整/中断恢复、不重复；卸载 DSH Go 后仍可用（先停后台验证） |
| 2 | `test_agent.py`（校验、权限、确认、日志脱敏） | 真实 Key 问答/操作/确认/拒绝/断网/错误提示；Key 不以明文出现在任何文件与日志 |
| 3 | 语法/逻辑单测（JS） | 语音识别、播报、停止、降级、与文字同上下文 |
| 4 | 模板生成单测 | 申请新软件全流程 |
| 5 | 全量回归 | 安装最终 APK，按验收标准逐项检查 |

每次真机测试前会先说明要安装什么、是否会覆盖现有 APP；覆盖安装需要你确认。测试产生的临时记录会在验收后清理并说明。

---

## 八、风险分析

| 编号 | 风险 | 可能性 | 影响 | 应对 |
|---|---|---|---|---|
| R1 | Chaquopy/Gradle 在本机（手机 Ubuntu）构建失败或过慢；磁盘余量仅约 19 GB | 中 | 高（阻塞方案） | 阶段 0 先做最小验证；固定版本；只打 arm64-v8a；失败则回退评估 Kotlin 重写或其他嵌入方案，不硬推 |
| R2 | Android 版 Python 能力差异：`zoneinfo` 缺时区库、`fcntl`、`/tmp`、证书 | 中 | 中 | 阶段 0 实测；锁改私有目录、时区加 `tzdata`/固定时区回退、HTTPS 必要时带 `certifi` |
| R3 | 四个自动适配器在 APK 内不可用（adb / getnote / DSH 会话目录） | 高 | 中（用户预期） | 明确降级为文件导入/分享/手动；页面显示真实原因；后续单独升级读屏，不阻塞独立化 |
| R4 | 数据迁移出错/重复/丢失 | 低–中 | 高 | 暂存 + 校验（sha256、条数、id 集合）+ 原子切换 + 回滚；原目录不删；迁移前备份；多场景测试 |
| R5 | 迁移后旧插件继续写共享目录导致两份数据 | 中 | 中 | 明确以 APP 私有目录为准；旧目录只读归档；需要用户确认；不提供自动回写 |
| R6 | Key 泄露 | 低 | 高 | Keystore AES-GCM；仅内存传给 Python；不写配置/日志；界面只返回掩码；错误信息脱敏；不硬编码 |
| R7 | 模型不支持 function calling 或接口差异 | 中 | 中 | 明确提示并让用户切换；只对支持工具调用的模型开放写操作；不支持的模型仅问答 |
| R8 | AI 误操作/越权 | 低–中 | 高 | 工具白名单；无 Shell/任意代码/任意路径；三级确认；高风险工具第一版不开放；最大步数；操作日志 |
| R9 | 后台定时被系统杀/Doze 延迟 | 中 | 中 | WorkManager 唤醒 + 开机重排 + 应用内到点检查；不承诺秒级准时；用户可手动生成总结 |
| R10 | 语音识别/播报依赖系统服务、离线不可用 | 中 | 低 | 失败时提示并切到文字输入；零权限时说明授权步骤 |
| R11 | APK 体积/内存增大 | 中 | 低 | 仅 arm64-v8a；实测体积；移除不用的 Python 包 |
| R12 | http://127.0.0.1 被其他 APP 访问 | 低 | 中 | 随机端口 + 每次启动随机 token；只监听 127.0.0.1 |
| R13 | 外部依赖许可/可获取性（Chaquopy、Maven） | 低 | 中 | 阶段 0 验证下载与许可；锁定版本并保留离线缓存 |
| R14 | 构建环境占满磁盘/内存导致手机卡顿 | 中 | 中 | 清理缓存；限制 Gradle 内存；只保留 arm64；磁盘低于阈值时先清理再构建 |
| R15 | 升级覆盖现有 APP 导致已安装用户数据受影响 | 低 | 中 | 同一签名 keystore 升级；迁移只读旧目录；升级前备份；安装前先确认 |

---

## 九、工作量估算（开发 + 本机测试，不含你反馈等待）

| 阶段 | 估算 |
|---|---|
| 阶段 0 技术验证 | 0.5–1 天 |
| 阶段 1 核心独立化 + 迁移 | 3–4 天 |
| 阶段 2 AI Agent | 2–3 天 |
| 阶段 3 语音 | 1–2 天 |
| 阶段 4 申请新软件 + 引导 | 0.5–1 天 |
| 阶段 5 回归/打包/文档 | 1–2 天 |
| 合计 | 约 8–13 天工作量；实际日历因构建耗时、真机测试和你的反馈会延长 |

每次构建/测试可能较慢（手机上跑 Gradle），我会在后台任务里做，期间继续其他不冲突的工作。

---

## 十、需要用户确认的事项

1. **是否确认本方案**（尤其 D1 Chaquopy 路线 + 阶段 0 验证门槛）。
2. **D5 数据归属**：迁移后以 APP 私有数据为准，旧共享目录保留为只读归档，DSH Go 插件不再写这份数据——同意吗？
3. **D4 适配器降级**：第一版接受「文件导入/分享/手动记录为主，DeepSeek/Grok/得到/DSH 自动采集在独立 APP 内暂不可用」吗？
4. 阶段 0 需要把验证包（独立包名）安装到手机，会通过 adb 安装，需要你确认后我才装。

确认后从阶段 0 开始；每阶段完成并测试通过后向你汇报，再进入下一阶段。
