# 每日大脑（DailyMind）

**每天自动把散落在 DSH Go、得到大脑、DeepSeek、Grok 里的提问、想法、笔记和收藏，收进一个本地收件库，再整理成一份「今日大脑」日报。**

<p align="center">
  <img src="docs/screenshot-today.jpg" width="330" alt="今日大脑面板：今日记录、每日总结、亮点和待办">
  <img src="docs/screenshot-add-source.jpg" width="330" alt="添加/编辑软件面板：选择要采集的软件">
</p>
<p align="center"><sub>左：今日大脑，打开就能看到今天的记录和总结；右：添加/编辑软件，先选软件，再填名称和采集时间。</sub></p>

> 截图来自作者的真实使用记录。核心链路已跑通，仍在持续迭代。没有官方个人历史 API 的来源使用 Android UI 自动化，稳定性会受 App 版本影响。

> **独立安卓应用（2026-12-28）**：日常查看、总结、报告、待办、学习计划和深入思考现在可以在安卓主屏幕的独立应用里完成，见 [daily-mind-app](../daily-mind-app/README.md)。本插件继续保留，负责把 DSH Go 里的对话送进同一个收件库；数据目录和 `actions.json` 状态格式与独立应用兼容。抖音来源保持移除，历史数据不动。

## 30 秒看懂

一天里的“想法、问题、收藏”分散在多个 App：在 DSH Go 里问 AI、在得到大脑里记笔记、在 DeepSeek / Grok 里聊过的话题。每日大脑做三件事：

1. **收进来**：按来源适配器把每个对话框的完整内容（用户提问 + 助手回答）收进来，统一成同一种 item；DSH Go 直接读本地会话，DeepSeek / Grok 在隐藏虚拟屏读取完整对话；
2. **存得住**：写入本地 `inbox.jsonl`，按 id 去重，重复采集不会新增；
3. **讲清楚**：让模型把当天的记录整理成总结、亮点、待办和分类条目；模型失败时退回按来源列出的原始摘要。

它由 **DSH Go 原生插件 + Python 后台 + 独立安卓应用** 组成，后台可以按每个来源自己的时间采集，默认中午 12:00 生成当天日报。

## 你可以用它做什么

- **不用逐个翻 App**：打开「今日大脑」就能看到今天的记录条数、一句话总结、亮点、待办和分类条目。
- **把想法先存起来**：在输入框写一句想法，点胶囊「存为灵感」；或长按助手回复，点「存入灵感库」。
- **按需添加采集软件**：在「采集源」里点「＋ 添加软件」，可选 DSH Go 对话、得到大脑、DeepSeek、Grok；同一个软件也能建多个实例。
- **每个软件独立设置**：单独启用、设置采集间隔或固定时刻、删除；删除只移除采集配置，不改变来源 App，也不删除已经收进收件库的内容。
- **随时重跑总结**：在「今日大脑」里点「立即总结」；模型不可用时降级为原始摘要。
- **顺手回顾**：点开日报里的待办、学习候选、「以后再看」等条目，可以「完成 / 推迟 3 天 / 推迟一周 / 置顶今日焦点 / 误识别 / 撤销」；状态保存在本地 `actions.json`，不调模型。面板顶部「今日回顾」每天最多挑 3 条该回看的（置顶优先、推迟到期的、放得最久的），没有就不显示。
- **搜索与溯源**：收件箱支持关键词搜索（标题、正文、标签、来源），点开看全文、来源链接并可复制；日报条目的「依据来源」点开直接跳到对应原文。
- **周报 / 月报和今日问答**：「今日大脑」按钮生成最近 7 天 / 30 天回顾（保存到 `weekly/`），也可以就今天的记录提问（回答保存到 `replies/`）。
- **和学空间衔接**：「今日大脑」会显示学习空间每门课的下一节点，点一下把话术（优先看视频）放进输入框；模型还会从当天记录里挑最多 3 个值得学的主题作为「可学的主题」，同样只放入话术，确认后才由对话写学习计划，不会自动修改。

## 怎么用

### 1. 打开“今日大脑”

在 DSH Go 对话输入框上方，点状态条 **「今日大脑」**（有记录时会显示「今日大脑：N 条」）；也可以从对话详情或「全部功能」进入「每日大脑」→「今日大脑」。面板会显示今天的记录条数、一句话总结、亮点、待办和按分类的内容，如左图。

### 1.1 回顾、搜索、周报与提问

- 「今日大脑」顶部的「今日回顾」列出最多 3 条该回看的（置顶 > 推迟到期 > 放得最久）；没有就不显示。
- 点开任意条目（待办、学习候选、「以后再看」、分类条目）进入详情：可以完成、推迟 3 天/一周、置顶、误识别、撤销；也会显示「依据来源」，点来源可以跳到收件箱里的原文。
- 「收件箱」顶部有搜索框，支持标题/正文/标签/来源关键词，点结果看全文并可复制。
- 「今日大脑」底部可对今天的记录提问；「生成周报」「生成月报」按钮生成 7 天/30 天回顾，显示在面板里。
- 这些操作只改本地状态和文件（`actions.json` / `weekly/` / `replies/`），不会自动发消息或改学习计划。

### 2. 添加或修改一个采集软件

打开 **「采集源」**，点顶部 **「＋ 添加软件」**（如右图），选择已有适配器的软件，然后填名称、采集方式（间隔 / 每天固定时刻 / 每 N 天固定时刻）、启用状态和该软件的参数，保存即可。

- 已有软件：直接点列表里的软件，改时间、停用、删除或「立即采集」。
- 列表里没有的软件：点 **「申请新软件（去对话框）」**，会回到对话输入框并放好申请模板；补上软件名和要采集的内容后发送，等适配器接好再加。
- 想一次采集全部：在「采集源」里点 **「立即采集全部」**。

### 3. 查看原始记录

打开 **「收件箱」** 看最近收进来的条目，也可以手动 **「立即采集」**。每条记录会保留来源、标题和时间；之后会被纳入每日总结。

### 4. 调整每日总结时间

在「采集源」面板底部展开 **「每日总结时间」**，改好后保存。默认是 12:00；每个软件自己的采集时间由它自己的调度决定，两者互不影响。

### 5. 从聊天中随手保存

- 输入框上方的胶囊 **「存为灵感」**：把当前输入框内容存进收件库；
- 长按助手消息 **「存入灵感库」**：把这条回复存进收件库；
- 之后可以在「收件箱」里看到，下一次总结也会用上。

## 组成

| 部分 | 位置 | 作用 |
| --- | --- | --- |
| DSH Go 原生插件 | [`lib/index.js`](lib/index.js) | 胶囊、长按保存、状态条，以及今日大脑/收件箱/采集源/添加编辑软件四个面板 |
| Python 后台 | [`backend/daily_mind.py`](backend/daily_mind.py) | 采集、收件库、日报生成、HTTP 接口、定时任务 |
| 来源适配器 | [`backend/adapters/`](backend/adapters) | DSH Go、得到大脑、DeepSeek、Grok |
| 运行脚本 | [`backend/ensure_daemon.sh`](backend/ensure_daemon.sh) 等 | 启动/停止后台服务 |
| 配置示例 | [`backend/config.example.json`](backend/config.example.json) | 来源开关、模型认证、分类和总结时间 |

插件和后台是分开的：插件负责 DSH Go 原生交互，后台是独立 Python 进程。这样重开 DSH Go 不会影响已采集的数据，后台也只在 `127.0.0.1` 暴露 HTTP 接口。

### 内置 AI 助手的说明文件夹

AI 助手的功能说明唯一来源是 [`backend/app/guide/`](backend/app/guide)：`00-map.md` 是每次对话都会注入的功能地图，其余章节（今日、采集、收件箱、报告、行动、AI 助手、模型连接、数据与隐私、常见问题）由只读工具 `get_guide` 按需读取；四个自建采集的教程在 [`backend/app/tutorials/`](backend/app/tutorials)，`get_guide` 支持 `tutorial:dsh|dedao|deepseek|grok`。加载逻辑在 `backend/agent_guide.py`，工具注册在 `backend/agent_tools.py`，系统提示在 `backend/agent.py`。**增改功能或按钮时，同步改这里**；`make test` 会检查章节齐全、功能地图覆盖关键功能、没有旧文案或 VPN 品牌名。说明文件夹随前端由 Gradle `syncBackend` 一起打进 APK。

## 架构

```mermaid
flowchart LR
    subgraph Phone[Android / DSH Go 本机]
        P[DSH Go 原生面板]
        A1[DSH 会话文件]
        A2[得到大脑官方 API（API Key）]
        A3[DeepSeek App]
        A4[Grok App]
    end

    subgraph Backend[Python 后台 daily_mind.py]
        C[collect_all]
        I[(inbox.jsonl)]
        S[summarize_day]
        H[HTTP API 127.0.0.1:8790]
        D[daemon 定时任务]
    end

    A1 --> C
    A2 --> C
    A3 -->|隐藏虚拟屏 + 无障碍结构树| C
    A4 -->|隐藏虚拟屏 + 无障碍结构树| C
    C --> I
    I --> S
    S --> F[(daily/YYYY-MM-DD.md/json)]
    D --> C
    D --> S
    H --> C
    H --> S
    F --> P
    I --> P
```

## 来源

| 来源 | 读取方式 | 读取内容 | 副作用 |
| --- | --- | --- | --- |
| `dsh` | 读取本地压缩会话文件（`zstandard`） | 按对话框读用户消息 + 助手每轮最后一段正式回答 | 只读文件 |
| `dedao` | 调用得到大脑官方 OpenAPI（在 App「采集 → 得到大脑」填写 API Key；自建应用另填对应 Client ID） | 笔记标题、正文、标签、链接 | 只读 |
| `deepseek` | 自带 `vdisplay`、`vd.jar`、`wxui.jar` 读无障碍结构树 | 历史侧边栏「今天 / 昨天」的对话标题；默认点开对话，从最新消息向上滑读完整正文（用户靠右、助手靠左，双方都读），超长截中间并标注，读失败保留标题并写明原因 | 只读；用页面「打开侧边栏」按钮返回，不发送消息 |
| `grok` | 同上，需要 VPN | 侧边栏最近对话（首次只建立基线）；点开对话先「滚动至底部」再向上滑读双方完整正文，正文快照变化时更新同一条记录；超长截中间并标注 | 自动开关 VPN；只读 |
DeepSeek / Grok 适配器使用的 Android 辅助工具来自仓库里的 [`local-wechat-ai/android`](../local-wechat-ai/android)，需要先按该插件的说明部署到手机（`/data/local/tmp/vdisplay`、`/data/local/tmp/vd.jar`、`/data/local/tmp/wxui.jar`），并确保 ADB 连接可用。

## 关键设计

- **统一 item 模型**：来源、类型、标题、正文、URL、标签、创建时间，最终都落到 `inbox.jsonl`。
- **幂等去重**：默认 id 为 `sha1(source|url|text)`；重复采集不会新增。得到大脑列表先拿到 preview、再补全正文时，会用更完整的正文更新原记录。
- **采集与总结分离**：`collect` 只负责收，`summarize` 只读取时间窗口内的收件库并生成日报，可单独重跑某一天。
- **LLM 输出约束**：要求只输出 JSON（总览、分类条目、亮点、待办），解析失败或模型不可用时降级为 `fallback_digest`。
- **本地优先**：数据目录、日志和状态都在本机；后台只监听 `127.0.0.1:8790`。总结需要调用所配置的模型；如果模型是云端服务，摘要会把选中的记录文本发给模型，建议在配置里明确这一点。
- **按来源调度**：每个来源可以设置每 N 小时、每天固定时刻或每 N 天固定时刻；不同实例也可以各自调度。旧配置没有 `scheduleMode` 时保留原来的习惯：24 小时按每天、72 小时按每 3 天，在总结时刻采集。daemon 每 20 秒检查到期来源并串行采集，跨进程运行锁保证采集和总结不重叠；插件状态条会定期调用 `ensure_daemon.sh` 保活。
- **软件管理**：插件可以添加同一软件的多个实例，单独启用、改时间或删除；删除只移除配置，不删除已收进收件库的内容。每个适配器用 `META` 声明名称、默认周期、是否需要 VPN 和专属字段，添加页会自动列出已有适配器的软件。
- **路径可覆盖**：后台支持 `DAILY_MIND_DIR`；插件支持 `DAILY_MIND_SCRIPT` 和 `DAILY_MIND_ENSURE`，默认优先使用插件同目录的 `backend/`，没有时回退到 `/root/DSH/daily-mind/`。

## 安装与运行

### 1. 准备后台

要求 Python 3.10+。完整功能还需要：

- `dsh` 来源：`zstandard`；
- `dedao`：得到大脑开放平台的 API Key（在 App「采集 → 得到大脑」里填写并测试连接；自己创建应用时还需对应 Client ID）；
- `deepseek` / `grok`：Android ADB + 手机端 `vdisplay` / `vd.jar` / `wxui.jar`；
- 总结模型：OpenAI 兼容的 `/chat/completions` 接口。

```bash
cd local-daily-mind/backend
python3 -m venv .venv
. .venv/bin/activate
pip install -r requirements.txt

# 数据目录：默认是 /sdcard/Download/DSH-Go/DailyMind；其他环境请改成自己的路径
export DAILY_MIND_DIR=/sdcard/Download/DSH-Go/DailyMind

python3 daily_mind.py init
cp config.example.json "$DAILY_MIND_DIR/config.json"
# 按需要编辑 config.json 的来源开关、模型和 ADB 串号

python3 daily_mind.py collect --only dsh
python3 daily_mind.py summarize --no-collect
bash ensure_daemon.sh
```

也可以只启动 HTTP 服务或只在命令行运行：

```bash
python3 daily_mind.py serve        # 只启动 HTTP 服务
python3 daily_mind.py daemon       # HTTP + 每日定时任务
bash stop.sh                       # 停止 daemon
```

`ingest` 从标准输入读取一条文本记录，便于脚本手工入库：

```bash
printf '一个临时想法' | python3 daily_mind.py ingest --source manual --kind thought
```

### 2. 安装 DSH Go 插件

```bash
dsh plugin --profile web add /path/to/local-daily-mind
```

重启 DSH Go 引擎后，输入框上方会出现「今日大脑」状态条。插件默认先找同目录的 `backend/`，找不到时再使用 `/root/DSH/daily-mind/`；后台放在其他位置时，可以在引擎环境里设置：

```bash
DAILY_MIND_SCRIPT=/path/to/backend/daily_mind.py
DAILY_MIND_ENSURE=/path/to/backend/ensure_daemon.sh
```

## 配置说明

`backend/config.example.json` 是脱敏示例，实际的 `config.json` 不提交到仓库。主要字段：

```json
{
  "summaryTime": "12:00",
  "windowMode": "rolling24h",
  "model": {
    "baseUrl": "https://api.deepseek.com/v1",
    "name": "deepseek-chat",
    "auth": "bearer",
    "apiKeyEnv": "DEEPSEEK_API_KEY"
  }
}
```

模型认证支持：

| `auth` | 说明 |
| --- | --- |
| `none` | 不认证，适合本地 OpenAI 兼容服务 |
| `bearer` | 发送 `Authorization: Bearer <apiKey>`；可用 `apiKey` 或 `apiKeyEnv` |
| `dsh-account` | 读取 DSH 的 `.credentials.yaml` 中的 DeepSeek 账号 token；路径可用 `DSH_CREDENTIALS_PATH` 覆盖 |

来源开关、采集周期和 Android 参数在 `sources` 中配置：

- `dsh` / `dedao` 默认启用；
- `deepseek`、`grok` 需要隐藏虚拟屏和 ADB，示例中默认关闭；
- 每个来源可以设置 `scheduleMode`（`interval` / `daily` / `days`）、`intervalHours`、`scheduleTime`、`scheduleDays`；没有 `scheduleMode` 时按旧习惯兼容；
- `sources` 的键是实例 id，值里的 `type` 是适配器类型，可以给同一个软件建多个实例；
- Grok 的 `autoVpn` 默认开启，采集前会自动打开并连接 VPN，采集完关闭本次自己打开的连接；

## HTTP 接口

后台默认监听 `127.0.0.1:8790`：

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `/health` | 健康检查 |
| GET | `/status` | 来源采集状态、心跳、上次总结 |
| GET | `/sources` | 来源列表、调度、下次运行时间与可用适配器目录 |
| GET | `/daily?date=YYYY-MM-DD` | 某天的日报 JSON |
| GET | `/inbox?limit=50` | 收件库最近记录 |
| GET | `/search?q=关键词` | 标题/正文搜索 |
| POST | `/collect` | 立即采集（可传 `{"only":["dsh"]}`） |
| POST | `/summarize` | 立即生成日报（可传 `{"date":"YYYY-MM-DD","collect":true}`） |
| POST | `/ingest` | 写入一条记录 JSON |

## 数据目录

默认 `DAILY_MIND_DIR=/sdcard/Download/DSH-Go/DailyMind`，结构如下：

```text
DailyMind/
├── config.json          # 本地配置，不提交仓库
├── inbox.jsonl          # 统一收件库
├── daily/               # YYYY-MM-DD.json / .md
├── actions.json         # 用户对条目的操作状态（完成/推迟/置顶/误识别/撤销）
├── weekly/              # 周报/月报（YYYY-MM-DD-7d|30d.json / .md）
├── replies/             # 今日问答记录（YYYY-MM-DD.json）
├── status.json          # 采集状态、服务心跳
├── grok_titles.json     # Grok 已见过标题的基线
├── daemon.pid
├── daemon.log
└── run.log
```

## 验证

仓库里的离线测试不需要联网，也不需要手机：

```bash
# 先跑全仓库（根目录）
make test

# 或者在插件目录
npm test
```

- **插件测试**：假宿主 + 临时数据目录，检查保存、去重、四个面板、添加软件入口和申请模板，以及回顾队列/条目操作/收件箱搜索与原文详情/提问表单；
- **后台测试**：init → ingest → 重复 ingest → status，以及来源新增、调度保存和删除；
- **UI 结构树回归**：`test/fixtures/` 里是脱敏后的真实录制结构树，覆盖 DeepSeek 侧边栏分组和对话正文角色识别、Grok 历史标题。

后台代码也需要能在 DSH Go 的本机环境中运行；真实采集依赖手机上的 App、ADB 和虚拟屏，不作为离线测试的覆盖范围。

## 已知限制

- **没有官方个人历史 API**：DeepSeek、Grok 只能通过 UI 自动化读取；受 App 更新、系统字体和页面结构影响，需要维护选择器。
- **只读的边界**：DeepSeek 默认点开新对话读取最近一轮问答正文（每条限字数、每轮有时间预算，失败或超时降级为只存标题，可在来源设置里关闭）；Grok 仍只读取对话标题。
- **首次基线**：Grok 首次运行只记录已有标题作为基线，不把历史全部算进当天。
- **模型质量**：总结依赖模型遵守 JSON 格式；失败时保底返回按来源列出的原始摘要。
- **单机自用**：HTTP 接口只绑定回环地址，没有面向公网的多用户认证和并发控制；数据保护依赖设备本身。
- **依赖外部工具/接口**：得到大脑 API Key、ADB、`vdisplay`、`vd.jar`、`wxui.jar` 需要单独准备，仓库不打包这些运行的二进制环境。

## 后续可以做什么

1. 增加失败重试、来源级退避和更清晰的采集健康指标；
2. 将来源适配器抽象成更稳定的 provider 接口，并补一个本地模型示例配置；
3. 把总结结果做版本对比，方便回看某次提示词/模型调整的效果；
4. 继续用新录制的 UI 结构树扩充回归夹具，覆盖更多 App 页面。

## 相关链接

- [仓库首页](../README.md)
- [Android 辅助工具（vdisplay / vd.jar / wxui.jar）](../local-wechat-ai/android)
