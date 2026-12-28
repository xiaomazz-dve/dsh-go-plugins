# 今日大脑 2.0 · 阶段 0 架构审查

> 审查日期：2026-12-28  
> 审查范围：现有安卓壳、Python 后端与适配器、Web 前端、DSH Go 插件、数据与测试；以及「公开发布、基础功能不依赖 DSH Go、数据本地、用户自带 API Key、保留现有功能与数据」这一目标下的技术路线。  
> 本文件只做审查与建议，不改产品代码、不构建、不安装、不启动实现。

**阅读约定（全文通用）**

- **【事实】**：本次读代码/读数据确认，带文件行号或数据路径。
- **【据计划】**：沿用 `00-product-plan.md`、README 或环境说明的记载，本次未重新测量。
- **【估算】**：基于经验的区间，不是承诺。
- **【假设】**：需要阶段 0 实测才能确认。

---

## 0. 一句话结论

**建议采用方案 A：保留现有 Python 业务后端和 WebView 前端，用 Chaquopy 把 Python 运行时嵌进 APK，Android 原生层只负责启动、密钥、后台唤醒、数据迁移/备份、语音与分享；构建从手工 `aapt2 + javac + d8` 切换到 Gradle，并加一条 CI 构建。** 先做一个 1–2 天、独立包名、不碰现有 App 与数据的最小验证（阶段 0 闸门），通过再动产品代码；不通过就回退评估用 Kotlin 重写核心（方案 B）。

三条必须现在说清的话：

1. 现有业务核心（收件库、日报/周报/月报、待办、学习计划、深入思考、导入向导、模型调用）质量可用，**不建议用重写换取"更原生"**；重写约 3,600 行 Python + 约 40 个测试，还会让 DSH Go 插件和独立 App 变成两套永久并行的实现。
2. 现有"独立 App"其实只是壳，**真正不能直接搬的是四个自动采集适配器**；独立版第一版必须诚实地把它们降级为"文件导入 / 系统分享 / 手动记录"，不能假装可用。
3. 面向公众发布，当前有三处硬伤必须改：**数据在共享存储 `/sdcard`（公开渠道不能申请全盘存储权限）、模型 Key 明文落在 `~/.dsh`、本地 HTTP 服务既无鉴权又固定端口**。这三处与"用不用 Python"无关，换任何方案都要处理。

用户此前提到的"折中（推荐）"（把核心嵌进 APK，读屏类适配器后置），**本质上是方案 A 的范围裁剪，不是"Kotlin + Python 各写一部分"的混合运行时（方案 C）**；两者不要混为一谈，详见 2.1 与 2.4。

---

## 1. 现状架构审查

### 1.1 组件总览

```text
手机桌面「每日大脑」com.xiaomazz.dailymind 1.3（versionCode 4）
  │  MainActivity：WebView 固定打开 http://127.0.0.1:8790/app/
  │  JS 桥：分享队列、toast、版本、固定到主屏、打开 DSH Go
  ▼
DSH Go 的 Ubuntu/proot 环境里的 Python 后台（每日大脑的核心）
  │  daily_mind.py（3671 行，仅标准库 HTTP 服务 + 20 秒轮询 daemon）
  ├─ 读写 /sdcard/Download/DSH-Go/DailyMind 的 JSONL / JSON
  ├─ 调用户配置的 OpenAI 兼容模型（默认 DeepSeek；可复用 DSH 登录态）
  └─ 四个适配器：dsh / dedao / deepseek / grok（依赖外部环境或 adb）
DSH Go 原生插件 lib/index.js（1741 行）
  └─ 拉起/保活后台、输入框胶囊、长按保存、状态条、四个原生面板
```

**没有"应用自己的运行时"**：DSH Go 一退出，APK 就只能显示"后台还没就绪"。

### 1.2 安卓壳（`daily-mind-app/android`）

| 项目 | 现状 | 依据 |
| --- | --- | --- |
| 包名/版本 | `com.xiaomazz.dailymind`，1.3（versionCode 4） | `daily-mind-app/android/AndroidManifest.xml:3-5` |
| SDK | minSdk 23，targetSdk 34 | `AndroidManifest.xml:7` |
| 权限 | 只有 `INTERNET`；另有 DSH Go 包可见性声明 | `AndroidManifest.xml:8-17` |
| 应用属性 | `allowBackup=false`，`usesCleartextTraffic=true` | `AndroidManifest.xml:20-25` |
| 页面入口 | 固定 `http://127.0.0.1:8790/app/` | `MainActivity.java:23` |
| WebView 设置 | JS/DOM/数据库开启；禁止文件访问；禁止混合内容 | `MainActivity.java:39-47` |
| JS 桥 | 注入 `DailyMindAndroid`：分享队列、toast、版本、固定主屏、`openDsh()` | `MainActivity.java:48,151-215` |
| 文件选择 | `ACTION_OPEN_DOCUMENT`，返回给 WebView | `MainActivity.java:49-76,227-240` |
| 失败兜底 | 加载失败显示 `offline.html`，页内固定连 8790 并每 5 秒重试、引导打开 DSH Go | `MainActivity.java:92-98`、`assets/offline.html:22-41` |
| 分享入口 | `ACTION_SEND` + `text/plain`，写入 SharedPreferences 队列 | `AndroidManifest.xml:35-39`、`MainActivity.java:115-149` |
| 返回键 | 先让网页关弹层，再回退 WebView 历史 | `MainActivity.java:242-270` |
| 快捷方式 | 固定到主屏，API 26+ 才可用 | `ShortcutHelper.java:15-33` |

**结论**：壳的功能边界清晰、代码量小（约 300 行），容易演化为"原生平台适配层"；但它把端口、DSH Go、共享目录和离线页全部写死了。

### 1.3 Python 后端（`local-daily-mind/backend/daily_mind.py`，3671 行）

| 机制 | 现状 | 依据 |
| --- | --- | --- |
| 数据根目录 | 默认 `/sdcard/Download/DSH-Go/DailyMind`，可用 `DAILY_MIND_DIR` 覆盖 | `daily_mind.py:31`, `daily_mind.py:4` |
| 数据文件 | `config.json`、`inbox.jsonl`、`daily/`、`weekly/`、`replies/`、`actions.json`、`status.json`、`thinking/`、`plans/`、`topics.json` | `daily_mind.py:32-43`、`README.md:246-263` |
| 模型 Key | 单独存 `~/.dsh/daily-mind-model.json`（0600）；也支持 `model.apiKey`/环境变量 | `daily_mind.py:45-50,1003-1029` |
| 锁 | `/tmp` 下两个锁文件（因为 `/sdcard` 的 FUSE 不支持 `flock`） | `daily_mind.py:52-54,248-261,289-294` |
| 默认配置 | 模型默认 `api.deepseek.com/v1`；来源默认启用 dsh、dedao，关闭 deepseek、grok | `daily_mind.py:58-87` |
| 鉴权方式 | `auth: auto` 时优先复用 DSH 登录 token（读 `~/.dsh/.credentials.yaml`） | `daily_mind.py:1038-1053,974-1000`、`requirements.txt:1-5` |
| 适配器加载 | 动态 `importlib`，并把 `backend/` 插入 `sys.path` | `daily_mind.py:589-599` |
| 采集调度 | 每个来源按 `interval/daily/days` 计算是否到期，串行采集 | `daily_mind.py:159-246,939-970` |
| 常量/计算 | 日报、周报/月报、今日问答、深入思考、主题/学习计划均在后端函数中 | `daily_mind.py:1133-1870,2241-2760` |
| 导入解析 | 支持粘贴文本、JSON、zip 解析、预览、提交去重 | `daily_mind.py:403-571` |
| 学习空间衔接 | 读 DSH 配置定位学习空间，默认 `/sdcard/Download/DSH-Go/learning-space` | `daily_mind.py:1220-1243,1278-1291` |
| HTTP 服务 | `ThreadingHTTPServer` 绑定 `127.0.0.1` | `daily_mind.py:3514-3518` |
| 路由 | GET `/health /status /today /model /daily /reports /report /inbox /search /actions /action-items /thinking /learning /plan /sources`；POST `/ingest /model /model/test /collect /summarize /import/* /weekly /report/generate /ask /action /item/* /sources/* /think /topic /plan/*` | `daily_mind.py:3274-3504` |
| 鉴权 | **没有**。无 token、无 Origin/Host 校验；`log_message` 会把请求写日志。静态文件有路径穿越防护 | `daily_mind.py:3224-3373`（尤其 `3238-3249`） |
| 后台循环 | daemon 先起 HTTP 线程，再每 20 秒轮询：采集到期来源、自动总结新对话、到 `summaryTime` 生成日报；写心跳 | `daily_mind.py:3531-3572` |
| 进程管理 | PID 文件、`_already_running`、`/tmp` 运行锁 | `daily_mind.py:248-261,3521-3528` |

### 1.4 Web 前端（`local-daily-mind/backend/app/`）

| 项目 | 现状 | 依据 |
| --- | --- | --- |
| 页面 | 四个底部页：今日 / 收件箱 / 报告 / 行动；右上角「手动记一条」「模型设置」 | `app/index.html:21-47` |
| API 调用 | `fetch(path)` 使用**相对路径**，不写死端口 | `app/app.js:171-195` |
| 功能 | 搜索、来源筛选、导入向导、关键日报/周报、学习计划、深入思考、模型配置、分享入队 | `app/app.js:1634-1797,901-964` |
| 桥接 | 消费原生分享队列；保存成功才回写确认（避免丢内容） | `app/app.js:931-964` |
| 本地缓存 | `localStorage` 保存待同步分享 | `app/app.js:904-911` |
| 兼容性 | 页面里出现"自动读屏导入"按钮和"打开 DSH Go"相关逻辑 | `app/app.js:1677`、`MainActivity.java:199-214` |

**关键事实**：因为 API 用相对路径，**只要让 WebView 打开随机端口/带 token 的本地页面，前端大部分代码不用改**；需要改的是"读屏自动导入"和"打开 DSH Go"这类入口。

### 1.5 DSH Go 插件（`local-daily-mind/lib/index.js`，1741 行）

- 插件写死脚本路径 `/root/DSH/daily-mind/daily_mind.py`（`index.js:13-14`），用 `spawn('python3', ...)` 执行（`index.js:1305-1380`），通过 `ensure_daemon.sh` 拉起 daemon（`index.js:1352-1364`、`ensure_daemon.sh:7-12`）。
- 功能：输入框胶囊保存（`index.js:1386-1403`）、状态条保活（`index.js:1406+`）、`mind-daily` / `mind-inbox` / `mind-sources` / `mind-source-edit` 面板（`index.js:1450,1606,1647,1683`）。
- 插件与独立 App 写同一份数据目录，这是当前"数据不丢"的基础，也是独立化时**必须做取舍**的地方（见 6.2 D4）。

### 1.6 数据现状（本次实读）

- 数据目录 `/sdcard/Download/DSH-Go/DailyMind`：
  - `inbox.jsonl` **271 行**（实读确认；第 1 行起为历史抖音记录，来源 `douyin`，说明"抖音不再采集但历史保留"确实存在）。
  - `daily/` 有 2026-12-22 至 2026-12-28 共 7 天，每天 `.json` + `.md`；`weekly/` 有 7 天与 30 天各一份；`replies/` 1 份；`thinking/` 2 份；`plans/` 1 份；`topics.json`、`actions.json` 均在。
  - `status.json` 心跳 `2026-12-28T21:09:49+08:00`；dsh/dedao/deepseek/grok 都有最近采集记录（`status.json:2-32`）。
  - 目录里还有 `deepseek_chat.xml`、`deepseek_side.xml`、`grok_side.xml`、`deepseek_ui.xml`、`grok_ui.xml`、`deepseek_state.json`、`grok_conversations.json`、`grok_titles.json`、`vpn.log`、`daemon.log`、`run.log`、`daemon.pid` 等。**其中 XML 快照可能包含用户对话内容**，迁移/导出时要明确"带走还是排除"。
- 数据格式（`inbox.jsonl` 每行一条 JSON）：`id / source / kind / title / text / url / tags / createdAt / capturedAt / meta`（实读第 1-3 行）。

### 1.7 测试与构建

- 离线测试入口：`Makefile:4-13` → `scripts/test.sh:22-28`；Python 测试模块 4 个（`test_backend.py`、`test_app_backend.py`、`test_conversations.py`、`test_ui_fixtures.py`），Node 测试 `plugin.test.mjs`、`app_logic.test.mjs`。本次按 `def test_` 统计到 39 个 Python 测试方法；项目文档写的是 41 个用例（可能有未计入的方法/参数化），**以 `make test` 实际输出为准**。
- CI：`.github/workflows/test.yml:28` 只运行 `make test`（Node 22 + Python 3.12），**没有任何 Android 构建检查**。
- APK 构建（`build_apk.sh`）：
  - 资源：`aapt2 compile` + `aapt2 link`，资源链接用 API 23 的 `android.jar`（`build_apk.sh:21-34`）；
  - Java：`javac -source 8 -target 8`，classpath 用 `toolchain/android-36/android.jar`（`build_apk.sh:36-39`）；
  - DEX：`d8 --min-api 23`（`build_apk.sh:41-44`）；
  - 打包：Python 把 `classes.dex` 塞进 APK，`zipalign`，`apksigner`（`build_apk.sh:46-76`）；
  - 没有 Gradle、Kotlin、AndroidX、AAR 依赖、native 库、AAB；签名密钥在首次构建时自动生成并存在 `~/.dsh`（`build_apk.sh:57-72`）。

### 1.8 与"公开发布"的差距清单

| 差距 | 说明 | 依据 |
| --- | --- | --- |
| 没有自有运行时 | 基础功能必须依赖 DSH Go 的 Python 后台 | `README.md:17-34,66-69` |
| 数据在共享存储 | 公开应用无法依赖 `/sdcard` 直接读写；需要应用私有目录 + SAF | `daily_mind.py:31`、`daily_mind.py:52-54` |
| Key 明文落盘 | `~/.dsh/daily-mind-model.json` 不是 Android Keystore；`auth:auto` 还会读 DSH 登录 | `daily_mind.py:45-50,974-1053` |
| 本地服务无鉴权 | 同机任意应用可访问 8790 并触发采集/删除/模型调用 | `daily_mind.py:3224-3504,3516` |
| 后台是常驻 daemon | 需要 20 秒轮询、PID、`/tmp` 锁；Android 进程会被杀 | `daily_mind.py:3531-3572` |
| 固定端口 | 多进程/端口冲突/暴露面 | `MainActivity.java:23`、`daily_mind.py:3590-3593` |
| targetSdk 34 | 低于当前公开发布的普遍要求；Android 16 设备上还有适配项 | `AndroidManifest.xml:7`、`build_apk.sh:33` |
| 明文流量全局放开 | `usesCleartextTraffic=true`，应只对回环地址放开 | `AndroidManifest.xml:25` |
| 依赖 DSH 能力的入口 | 打开 DSH Go、DSH 账号、学习空间路径、读屏导入 | `MainActivity.java:199-214`、`daily_mind.py:1220-1243`、`app.js:1677` |
| 没有发布签名/合规材料 | 签名密钥自动生成、无 AAB、无隐私说明、无数据导出/备份 | `build_apk.sh:57-76` |
| 适配器的外部依赖 | `getnote` CLI、`adb` + `/data/local/tmp` 的 `vdisplay/vd.jar/wxui.jar` | `dedao.py:49-56`、`deepseek.py:70-75`、`grok.py:78-84`、`README.md:240-244` |

---

## 2. 方案对比

### 2.1 候选方案定义

| 代号 | 方案 | 一句话说明 |
| --- | --- | --- |
| **A** | Chaquopy 嵌入 Python + Gradle 构建 | 保留 `daily_mind.py` 与 Web 前端；APK 内嵌 Python 3.12/3.13 运行时；Android 原生层（Java/Kotlin）补齐系统能力 |
| **B** | Kotlin/Java 重写核心 | 用 Kotlin 重新实现收件库/报告/待办/学习/导入/模型调用/本地服务；UI 可继续用 WebView（B1），也可换 Compose（B2） |
| **C** | 真正的混合运行时 | Kotlin 承担存储/HTTP/调度/密钥，Python 只做部分（提示词、报告、解析）；或相反 |
| **D1** | 继续用外部 Python 进程（Termux/伴随进程） | APK 仍是壳，另装 Termux 或长驻后端；改动最小但不符合"一个 App 就能用" |
| **D2** | 后端放电脑/服务器，App 远程连 | 本地数据与离线目标不成立，读屏/分享等能力也用不上 |
| **D3** | 不用 Gradle 的手工嵌入 | 取 Chaquopy 预编译 `libpython`，自己写 JNI 启动、手工打包 `.so` 与标准库 |
| **D4** | python-for-android / Buildozer | 另一套 Python 打包链（通常配 Kivy/BeeWare 应用模型） |
| **D5** | JS/TS 重写并跑在 WebView（Capacitor 等） | 前端保留，后端从 Python 换成 JS；等同于用另一种语言做方案 B |

> **注意**：用户需求文档里写的"折中（推荐）"——"只把核心嵌进 APK，读屏类先放后置"——是**方案 A 的范围裁剪**（核心 = 收件库/日报/actions/导入解析/模型调用/来源配置；读屏适配器后置）。它不是 C。C 指的是"两种语言各承担一部分业务、共享同一份数据"的真正混合运行时，成本更高。

### 2.2 对比表

范围：只比较"把现有功能独立化"这一段（不含 2.0 新增的 AI Agent、语音、UI 改版）。

| 方案 | 可行性（在这台手机/这个仓库） | 工作量【估算】 | APK 影响【估算】 | 可维护性 | 主要风险 |
| --- | --- | --- | --- | --- | --- |
| **A Chaquopy** | 高：官方 Gradle 插件，Maven Central 可获取，纯 Python 不需要 NDK；手机 Ubuntu 可构建，CI 也可构建 | 10–18 个工作日（含阶段 0，不含新功能） | 增加 15–30 MB，仅 arm64 约 20–35 MB；全 ABI 明显更大 | 高：业务逻辑只有一份（Python），现有测试和 Web 前端基本原样保留；需长期承担"两个运行时" | 构建/运行时适配（tz、TLS、flock、16KB 对齐）；Chaquopy 版本与 Python 版本绑定 |
| **B Kotlin 重写** | 中：技术上完全可行，但要把 3,671 行 Python 语义搬到 Kotlin | 25–45 个工作日 | 小：+1–3 MB（如换 Compose 再加 5–10 MB） | 中低：DSH Go 插件仍是 Python，长期两套后端并行；测试需重写 | 行为回归（提示词、JSON 解析、日期窗口、导入去重、报告格式）；工作量误判 |
| **C 混合运行时** | 中低：边界穿过大量共享数据的函数（`summarize_day` 读收件库/actions/学习空间并写 daily） | 18–35 个工作日 + 长期双语言维护 | 介于 A 和 B | 低：两种语言、两套并发/错误处理、任务边界反复调整 | 边界复杂度、数据竞争、测试碎片化；几乎必然出现"为了省一点体积，换来永远的双份维护" |
| **D1 Termux/伴随进程** | 低：用户已明确"最好不用装 Termux"；Termux 也无法上架 Play | 3–5 个工作日 | 很小 | 中 | 产品目标不满足；后台保活不稳定；仍需处理 Shizuku/存储权限 |
| **D2 远程后端** | 低：违反"数据本地、无运营方服务器" | 4–8 个工作日 | 很小 | 中 | 离线不可用、隐私与合规、读屏/分享能力缺失 |
| **D3 手工嵌入** | 中：可绕开 Gradle，但需自己写 JNI 初始化、打包标准库和 `.so`，无 AndroidX/AAB | 15–30 个工作日 | 与 A 相近 | 低：构建脚本私有化，升级 Python 极其痛苦 | JNI/ELF/16KB 对齐/ABI 打包全靠自维护；没有 CI 生态 |
| **D4 python-for-android/Buildozer** | 中低：需要 NDK 与从源码构建 Python，构建环境重，WebView 集成不是它的常规路径 | 15–30 个工作日 | 与 A 相近 | 低到中高 | 构建时间长、文档/生态偏 Kivy；对现有 WebView 架构不友好 |
| **D5 JS/TS 重写** | 低：模型接口 CORS、WebView 后台执行、文件桥都受限 | 25–45 个工作日 | 小 | 中低 | 与 B 同等的重写量，却把网络请求放进 WebView 的 CORS 约束里 |

### 2.3 关键维度分析

#### 2.3.1 构建系统：手工构建 vs Gradle

- **【事实】** 现在是纯手工链：`aapt2` → `javac` → `d8` → 手动 zip → `zipalign` → `apksigner`，签名密钥首次运行时自动生成（`build_apk.sh:21-76`）。它能跑，是因为应用只有 2 个 Java 类、无依赖、无 native 库。
- **【事实】** 引入 Chaquopy 后，APK 需要包含 Python `.so`、标准库与 Python 源码，还必须用 Chaquopy 的 Gradle 插件做打包；手工脚本无法自然完成这些事，也拿不到 AndroidX（WorkManager、WebViewAssetLoader 等）的 AAR 依赖。Chaquopy 官方只支持 Gradle 构建。
- **【估算】** 手机 Ubuntu 首次 Gradle 构建需要下载 Gradle 发行包、AGP、Chaquopy、依赖，缓存约 1–3 GB；在 19 GB 可用空间内可以完成，但首次构建可能 10–30 分钟，且手机发热/内存压力大。构建应放后台任务，并优先验证 CI。
- **【据计划】** JDK 21（javac 17）、Python 3.12、Node、无 Gradle；Google Maven / Maven Central / Gradle 分发站可达。
- **【事实/外部】** Chaquopy 当前版本 17.2.0，支持 Python 3.10–3.15；17.0 起要求构建机的 `buildPython` 与应用内 Python 主次版本一致；官方建议新设备用 Python 3.13 或更高（这与 Android 16 的 16 KB 页兼容性有关，需阶段 0 验证）。（[Chaquopy News](https://chaquo.com/chaquopy/news/)、[Chaquopy Author](https://chaquo.com/chaquopy/author/smith/)）
- **【事实/外部】** Chaquopy 自 12.0.1 起免费开源、发布在 Maven Central；12.0.1 的 POM 标注 MIT，另有 2025 年资料称 Apache 2.0，**阶段 0 以实际下载的 POM/LICENSE 为准**，并在应用里放第三方许可声明。（[Chaquopy Licensing](https://chaquo.com/chaquopy/license/)、[Maven Central 12.0.1](https://central.sonatype.com/artifact/com.chaquo.python/gradle/12.0.1)）
- **【假设】** 本机 Python 3.12 可直接作为 `buildPython`（对应嵌入 Python 3.12），但 16 KB 页兼容性未必最好；若选 Python 3.13，手机 Ubuntu 需要另装 3.13 或改由 CI 构建。这必须在阶段 0 决定。

**建议**：正式路线用 Gradle；把"手机 Ubuntu 能构建"作为开发便利项，把"GitHub Actions 能构建并产出签名 APK/AAB"作为发布可靠性项。发布包不依赖某个人的手机环境。

#### 2.3.2 APK 体积

- **【事实】** 现壳没有 native 库与 AndroidX 依赖，体积很小（本次未复测具体字节数）。
- **【估算】** 方案 A 仅打包 `arm64-v8a` 时，Python 运行时 + 标准库 + OpenSSL 约增加 15–30 MB，整个 APK 约 20–35 MB；若同时打 arm64 + x86_64 或四个 ABI，会成倍增长。上架 Play 用 AAB 按 ABI 分发；侧载则建议先只发 arm64（2020 年后的手机基本都是 arm64）。
- **【估算】** 可在应用构建里去掉独立版用不到的 `zstandard`、`PyYAML`（`requirements.txt:1-5`，它们只服务 dsh 适配器与 DSH token），只保留标准库；为时区与 TLS 可能各需一个纯 Python 小包（`tzdata`、`certifi`，约 1–2 MB）。
- **【假设】** 上架/侧载对 20–35 MB 的接受度通常没有问题；但"解压后占用"要考虑，Android 10+ 支持 `extractNativeLibs=false`，可减少安装后占用，需在 AGP 里验证。

#### 2.3.3 Python 与原生边界（推荐边界）

把"凡是需要 Android 系统能力/权限的"放进原生层，"凡是纯业务逻辑的"留在 Python：

| 归 Android 原生（Java/Kotlin） | 归 Python（Chaquopy） |
| --- | --- |
| Activity/WebView 生命周期、随机端口与访问 token 的生成 | 收件库、日报/周报/月报、待办、学习计划、深入思考 |
| 后台调度（WorkManager 或 AlarmManager）与"到点 tick" | 模型调用、提示词、JSON 解析与降级摘要、导入解析 |
| Keystore AES-GCM、SharedPreferences、密钥下发（仅内存） | 来源配置与调度计算、状态/日志（脱敏） |
| 数据迁移/备份（SAF、复制、校验、原子切换） | 分享/手动记录入库、搜索、去重、动作状态 |
| 系统分享入口、文件选择器、通知、语音识别/TTS（阶段 4） | 2.0 的 Agent 工具层（工具直接调后端已有函数） |

关键原则：

1. **密钥只在 Android Keystore 加密落盘，只经内存传给 Python，不落到 Python 文件或配置里**；Web 前端只从 Python 拿掩码信息（`daily_mind.py:1032-1035,1056-1074` 已有掩码逻辑，可复用）。
2. **Python 不启动任何子进程**（`subprocess` 仅适配器使用）；独立版里四个适配器不调用外部命令。
3. **Python 的入口从"守护进程"收敛为"可调用的 tick"**：`start()`、`tick()`、`next_due()` 三个函数，由原生层调度或前台触发；不要把 20 秒循环搬进 APK。
4. **本地 HTTP 只服务 WebView 页面**，采用随机端口 + 每次启动随机 token；后台任务不经过 HTTP，直接进程内调用 `tick()`。

#### 2.3.4 本地存储：JSONL/JSON 还是 SQLite

- **【事实】** 现有数据全部是 JSONL/JSON，插件与 App 共用，且有去重、原子写、锁（`daily_mind.py:289-346,611-620`、`README.md:130-139`）。当前规模 271 条收件、7 份日报等，远未到性能瓶颈。
- **【建议】** 2.0 继续用 JSONL/JSON，**不换格式**：
  - 换 SQLite 等于重写全部读写函数 + 数据迁移 + 插件兼容改造，收益在当前规模下很小；
  - 保留格式可以用"文件级校验（条数 + sha256）"做迁移，用户可读可备份，回滚也简单；
  - 新增能力可以用 SQLite：Agent 操作日志/会话（阶段 3，之前 `standalone-plan.md` 已有此建议）、可选的收件库索引（若未来到数万条再评估）。
- **【事实】** 锁文件现在放 `/tmp`（`daily_mind.py:52-54`），而应用内 `/tmp` 不可写**且** `/sdcard` 的 FUSE 不支持 `flock`。独立版数据进 `filesDir` 后，锁必须改到 `filesDir` 内；`ext4/f2fs` 支持 `flock`，但要在阶段 0 验证（也验证 `os.replace` 原子性）。
- **【事实】** 数据从共享目录迁入应用私有目录是公开发布的必要条件：Android 11+ 的分区存储下，普通应用不能随意读 `/sdcard/Download`，`MANAGE_EXTERNAL_STORAGE` 又是 Play 严控权限（这类应用不符合申请条件）。因此"保留 `/sdcard` 直接读写"与"上架公开渠道"不可兼得。

#### 2.3.5 后台调度

- **【事实】** 现有 daemon 每 20 秒检查一次，来源到期采集 + 到 `summaryTime` 生成日报（`daily_mind.py:3540-3572`）；靠 DSH Go 插件状态条保活（`index.js:1406+`、`ensure_daemon.sh:7-12`）。
- **【建议】** 独立版把"长驻循环"换成"按需唤醒"：
  - 每日总结：WorkManager 一次性任务（执行后重新排下一次）或 AlarmManager；开机后重排（`RECEIVE_BOOT_COMPLETED`）；
  - 每个来源的间隔采集：只对独立版可用的来源（初期无）排期；不可用来源不排后台任务；
  - 每次唤醒启动应用进程 → Chaquopy 初始化 Python → 调 `tick()` → 退出；不用 WebView、不开 HTTP 服务；
  - 不强承诺秒级准时：Doze/厂商省电会延迟；应用内保留"手动生成/立即采集"入口；可引导用户把本应用加入电池白名单（vivo 等 OEM 尤其需要）。
- **【事实】** `POST_NOTIFICATIONS`（Android 13+）要用户授权；后台执行结果（如"今天总结已生成"）可以发通知，但不作为必需。
- **【假设】** 一次性唤醒启动 Python 的冷启动成本约 1–3 秒；一天 1–2 次可以接受，阶段 0 实测。

#### 2.3.6 本地 HTTP 服务安全

- **【事实】** 现在无鉴权、固定 8790、只在 `127.0.0.1`（`daily_mind.py:3224-3504,3516`），同机任何有网络权限的 App 都可以调用 `/collect`、`/model`、`/item/delete`、`/sources/save` 等接口；浏览器里的网页也可能发起跨站 POST（简单请求不触发预检）来消耗模型额度。当前 README 也明确写了"没有面向公网的多用户认证"（`README.md:289`）。
- **【建议】** 独立版必须加：
  1. 启动时随机端口（不再固定 8790）+ 每次启动生成 256 位随机 token；
  2. 除静态资源外，所有接口要求 `Authorization: Bearer <token>`；token 由原生层生成、传给 Python，并在页面加载前注入 WebView（例如 `evaluateJavascript` 设置 `window.__DM_TOKEN__`，或经 JS 接口读取；前端在 `api()` 一处加请求头，改动很小）；
  3. 校验 `Host` 头为 `127.0.0.1:<port>`，拒绝跨站来源（`Origin`/`Sec-Fetch-Site` 可用作第二道）；
  4. 只在界面在前台时开启 HTTP 服务，应用退后台即停止（后台任务走进程内 `tick()`，不需要 HTTP）；
  5. 校验静态资源路径防穿越（现有 `3238-3249` 已做，保留）；响应加 `Cache-Control: no-store`（现有 `3270` 已做）；
  6. Android 网络配置只允许回环地址明文流量，不再全局 `usesCleartextTraffic=true`。`MainActivity` 已设置 `MIXED_CONTENT_NEVER_ALLOW`（`MainActivity.java:45-47`），保持。

#### 2.3.7 适配器降级（关键）

| 适配器 | 现在怎么拿数据 | 独立 App 能否用 | 2.0 建议去向 |
| --- | --- | --- | --- |
| `dsh` | 读 `/root/.dsh/sessions` 的 zstd 会话（`dsh.py:17,44-52`） | **不能**：那是 DSH Go 的 proot 路径，APK 读不到 | 标记不可用；保留在 DSH Go 插件里；后续可加"导入 DSH 导出的会话文件"（需 `zstandard`） |
| `dedao` | 调用 `getnote` CLI（`dedao.py:49-56`） | **不能**：没有该二进制，且是 Linux 可执行文件 | 标记不可用；保留"导入导出的笔记文件"路径；后续单独评估官方接口或自带二进制 |
| `deepseek` | `adb -s 127.0.0.1:5555 shell` 操作隐藏虚拟屏，读无障碍树（`deepseek.py:70-75,360-362`、`README.md:126-128`） | **不能**：需要 Shizuku/ADB 的 shell 权限与 `/data/local/tmp` 的 vdisplay/vd.jar/wxui.jar | 第一版用现有导出文件导入（`app.js:1634-1797` 已有）；自动读屏作为后续可选模块，需 Shizuku 或无障碍服务，且上架 Play 有政策风险 |
| `grok` | 同上，另需自动开关 VPN（`grok.py:78-84,481`、`README.md:127-128`） | **不能**，原因同上 | 同上；Grok 的"首次只建立基线"逻辑保留给插件 |

**必须做到"诚实的降级"**：界面明确显示"这个来源在独立 App 里暂不可用，可通过导入/分享/手动记录"；不能静默失败，不能继续展示"自动读屏"按钮却什么也做不了。分享、手动记录、导入向导、日报生成这些基础功能完全不依赖四个适配器。

#### 2.3.8 权限与分区存储

- **【事实】** 当前 Manifest 只有 `INTERNET` 与 DSH Go 包查询（`AndroidManifest.xml:8-17`）；`allowBackup=false`（`:20`）；`usesCleartextTraffic=true`（`:25`）；minSdk 23、target 34（`:7`）；快捷方式代码要求 API 26+（`ShortcutHelper.java:16-18`）。
- **【建议】** 独立版权限清单：
  - `INTERNET`（模型请求）
  - `POST_NOTIFICATIONS`（Android 13+，可选）
  - `RECEIVE_BOOT_COMPLETED`（仅当使用开机重排；也可用 WorkManager 自带机制后重新评估）
  - `RECORD_AUDIO`（阶段 4 语音，按需申请）
  - **不要** `MANAGE_EXTERNAL_STORAGE`、**不要** `READ_EXTERNAL_STORAGE`/`WRITE_EXTERNAL_STORAGE`（用 SAF 文件选择器/目录授权）；**移除** DSH Go 的 `<queries>`。
- **【建议】** 存储位置：应用私有 `filesDir`（例如 `filesDir/dailymind/`）为唯一主数据；首次启动从旧目录用 SAF 选择文件夹 → 复制到暂存 → 校验（条数 + 每文件 sha256）→ 原子切换 → 写迁移清单；原目录不删。导出/备份用 SAF 选择位置写 zip（或目录）。这套流程在旧 `standalone-plan.md` 第四节已有设计，可直接复用。
- **【事实】** 升级目标：targetSdk 至少 35/36。**【假设】** 按 2026 年当前发布规则，新应用/更新应面向 API 36；Google Play 对 targetSdk 的要求以发布时官方为准。**16 KB 页大小**对 Android 15+/16 设备是兼容性要点，Chaquopy 17 + Python 3.13+ 更稳妥；阶段 0 用官方检查手段（`zipalign -c -P 16 -v 4`、ELF 对齐检查）验证。
- **【建议】** Android 15+ 强制 edge-to-edge，当前用 `setStatusBarColor`（`MainActivity.java:32-35`）的方式会失效，WebView 内容可能与状态栏重叠；列入阶段 2 UI 改版处理清单。

#### 2.3.9 公开发布约束

- **分发方式**：GitHub Releases 侧载 vs Google Play。Play 需要 AAB、targetSdk 合规、隐私政策、Data Safety 表单；侧载也要有自己的隐私说明与签名管理。
- **签名**：当前构建脚本会自动生成密钥（`build_apk.sh:57-72`），**不适合公开发布**。需要单独的发布密钥（离线保存、CI 用 secrets）、Play App Signing（如上架），并保留升级用同一签名。
- **隐私**：这是"个人知识库 + 用户自带 Key"的应用，但生成日报/周报/学习计划/深入思考时**会把选中的记录文本发给用户配置的模型服务**（`README.md:50-59,136`）。公开发布需要：
  - 首次使用与设置页明确提示"哪些内容会被发送到哪个模型地址"；
  - 默认策略待用户决定（建议默认"手动生成"或明确同意后开启自动总结，避免用户没配置好就自动把内容发出去）；
  - 隐私政策（本地数据、无运营方服务器、第三方模型由用户选择、Key 只存本机）；
  - Play Data Safety 按实际填写。
- **应用内 AI 工具（阶段 3）**：要让模型只能调用白名单工具，不能提供任意 Shell/任意文件路径；写操作要经用户确认。这和"本地 HTTP 只有带 token 的 WebView 可访问"是两件互补的事。
- **无障碍/读屏**：如果后续用 AccessibilityService 抓取其他 App 内容，Play 会审查无障碍用途；侧载可回避上架审核，但仍有用户信任问题。建议 2.0 不把读屏作为必选能力。
- **许可**：仓库是 MIT（`LICENSE:1-3`）；嵌入的 CPython/OpenSSL/Chaquopy 需要随包附第三方许可文本；`pypi` 依赖尽量减到 `tzdata`（若需要）与 `certifi`（若需要），避免把 `zstandard`、`PyYAML` 带进独立 App。

#### 2.3.10 模型与 DSH 账号

- **【事实】** `auth: auto` 优先复用 DSH 登录（`daily_mind.py:1038-1053`），`read_dsh_token` 读 `~/.dsh/.credentials.yaml`（`:974-1000`）；`save_model_config` 把用户 Key 写入 `~/.dsh/daily-mind-model.json`（`:1077-1104`）。
- **【建议】** 独立版必须：
  - 去掉 `dsh-account` 认证路径；默认 `auth: bearer`（`config.example.json:9` 已是 bearer），只允许 `bearer`/`none`（本地兼容服务）；
  - 旧用户迁移时，如果原配置依赖 DSH 登录而没有自己的 Key，要提示重新填写 Key（旧 Key 文件在 DSH 环境里，APK 读不到，也不能读）；
  - 新 Key 用 Keystore AES-GCM 加密存 SharedPreferences；只解密到内存，不写配置文件、日志、崩溃信息；
  - 已有错误脱敏（`app.js:167-169,197-207`）与掩码接口（`daily_mind.py:1032-1035`）保留并扩展到原生层错误提示。

---

## 3. 推荐路径与阶段 0 闸门

### 3.1 推荐：方案 A（Chaquopy + Gradle + 原生平台层）

```text
┌──────────────── Android App（Java/Kotlin 原生层）────────────────┐
│  生命周期 · WebView · 随机端口/Token · Keystore · 通知            │
│  WorkManager/Alarm → tick · SAF 迁移/备份 · 分享/文件选择/语音     │
│        │ Chaquopy（Python 3.12/3.13 运行时 + 业务代码 + Web 资源） │
│        ▼                                                        │
│  进程内 Python：daily_mind.py（业务逻辑不变）                    │
│    ├─ 数据：filesDir/dailymind/（JSONL/JSON，格式不变）           │
│    ├─ 模型：OpenAI 兼容接口（用户自己的 Key，Bearer）              │
│    ├─ 前台：可选 http://127.0.0.1:<随机端口>（仅带 token 可访问）  │
│    └─ 后台：tick()（采集到期/生成日报；由原生调度触发）             │
└────────────────────────────────────────────────────────────────┘
WebView 前端（现有 H5 + 2.0 新面板）  ←  分享/手动/导入/报告/学习/行动
```

**推荐理由（按重要性排序）**

1. **符合"不随意重写现有业务逻辑"**：Python 业务函数与测试保持一份；DSH Go 插件用户可以继续用同一套逻辑，不会出现两套行为不一致的后端。
2. **成本与风险最低**：改动集中在 Android 平台层 + 后端"独立模式"开关 + 构建系统；业务代码主要是环境判断和入口拆分。
3. **可逆**：阶段 0 用独立包名验证，不覆盖现有 App、不碰现有数据；验证失败不损失任何产品代码。
4. **发布能力补齐**：Gradle 带来 AndroidX（WorkManager、SAF 辅助）、AAB、CI 构建；这些是公开应用的"基础设施"，手工脚本难以长期承担。
5. **能满足两条硬约束**：一个 APK、基础功能不依赖 DSH Go（Python 在 APK 内）；数据本地、Key 在 Keystore。

**需要同时接受的三点代价**

- APK 增大到约 20–35 MB（仅 arm64）；如果用户对体积敏感，才值得考虑方案 B。
- Python 版本会绑定构建环境（Chaquopy 的 `buildPython` 与应用内 Python 主次版本需一致）；需要把构建写成可复现的 Gradle + CI。
- 两个运行时的内存/启动开销；因此后台必须用"短时 tick"而不是常驻 daemon。

### 3.2 阶段 0 验证闸门（不改产品代码）

用**独立包名**（如 `com.xiaomazz.dmspike`）做一个最小验证包，不覆盖现有「每日大脑」，不写 `/sdcard/Download/DSH-Go` 的现有数据。安装到手机前需用户确认。

| # | 验证项 | 方法 | 通过标准 |
| --- | --- | --- | --- |
| G1 | Gradle + AGP + Chaquopy 构建 | 手机 Ubuntu：Gradle Wrapper + AGP + Chaquopy 17.2；compileSdk/target 36、minSdk 26、仅 arm64-v8a；记录下载量/耗时/磁盘占用 | 从干净状态构建成功；缓存+构建占用 < 5 GB；总耗时【估算】< 30 分钟；产物可安装 |
| G2 | 应用内 Python 启动与 WebView | 启动 Python；绑定 127.0.0.1 随机端口；WebView 加载现有 `app/` 页面 | 页面可用；冷启动到页面可交互【估算】< 5 秒；内存不异常 |
| G3 | Python 运行时能力 | 实测：`os.replace`、`fcntl.flock`、`sqlite3`、`hashlib`、`zoneinfo("Asia/Shanghai")`、`urllib` HTTPS 证书校验、导入内嵌模块 | 全部可用；缺 `zoneinfo` 时能加 `tzdata`；HTTPS 不报证书错误（必要时引入 `certifi`） |
| G4 | 数据目录与锁 | 数据根目录指向 `filesDir/dailymind/`；锁放该目录；不引用 `/tmp`、`/sdcard` | 读写成功、无锁错误；不再依赖 `/tmp` |
| G5 | Key 与 Java/Kotlin 桥 | Kotlin 写入一个测试值到 Keystore AES-GCM；Python 经 Chaquopy 桥拿到明文；检查文件和日志 | 只有密文在磁盘；明文不落文件/日志；清除后不可恢复 |
| G6 | 后台 tick | WorkManager（或 AlarmManager）在应用被杀后唤醒 Python `tick()`，写一条标记；重启手机后再测一次 | 不打开界面也能完成 tick；记录实际延迟与耗电；开机重排有效 |
| G7 | 本地服务安全 | 启动服务后用另一台设备/本机 curl 与无 token 请求测试 | 无 token/错误 Host 的 API 请求被拒绝；静态页可访问；应用退后台后端口关闭 |
| G8 | SAF 迁移/导出原型 | 用 SAF 选择旧数据目录副本（测试用，不改原目录），复制到私有目录，核对条数与 sha256 | 条数/校验一致；中断后可清理重来；原目录未变 |
| G9 | 发布合规检查 | 检查 APK/AAB：targetSdk 36、16 KB 页对齐（`zipalign -c -P 16` / ELF 检查）、权限清单、第三方许可 | 无全盘存储权限；不申请不必要的权限；16 KB 对齐通过（若用 Python 3.12 不通过，则记录并改 3.13/CI） |
| G10 | 构建可复现性 | 在 GitHub Actions `ubuntu-latest` 上跑同一套构建（可选但强烈建议） | CI 能产出 APK/AAB；签名经 secrets 注入；不依赖手机环境 |

**判定规则**

- G1–G5、G7–G9 必须全过；G6 允许"延迟较大但可工作"；G10 可在阶段 0 末尾或阶段 1 初补上。
- 任何一项失败，先限时（≤2 天）修复；仍失败则**不进入阶段 1**，改为用 1 天做一个"Kotlin 重写最小模块"的预研（方案 B），再向用户提交路线变更说明。
- 阶段 0 产出：验证报告（含实测数据、APK 体积、失败项与结论）+ 是否进入阶段 1 的建议；**不写进产品分支的业务改动**（验证工程可独立目录/独立包名，验证后删除或保留为模板）。

### 3.3 为什么不是 B / C

- **B 的代价被低估**：`daily_mind.py` 不只是调模型，它包含窗口选择、去重、prompt 组织、JSON 解析与降级、导入解析、动作状态机、学习计划校验等细节（`daily_mind.py:403-571,1133-1870,2139-2221,2478-2696`）。这些"看起来会写，改起来全是边角"的逻辑，Kotlin 重写后很难保证与原行为一致；而 DSH Go 插件仍要用 Python，意味着**长期两套后端**。
- **B 的收益有限**：主要收益是 APK 更小、启动更快、没有 Python 版本绑定；但用户的核心诉求是"一个 App、数据本地、不依赖 DSH Go、保留现有功能"，A 已经满足，体积 20–35 MB 对个人知识管理应用可接受。
- **C 的边界不自然**：多个关键函数同时依赖收件库、actions、学习空间、模型与文件写入（例如 `summarize_day`、`weekly_review`、`generate_plan`），切一半到 Kotlin 会让每次改动都要跨语言同步；这是把 B 的成本和 A 的复杂度叠加，不是折中。
- **B 可以作为后备**：如果阶段 0 发现 Chaquopy 在 16 KB 页/构建/运行时上不可行，且短期修不好，再评估 B；届时可先只重写"存储 + 日报生成"两个模块做 1 天预研，量化工作量后再让用户决定。

### 3.4 对阶段 1 的架构约束（提前写清）

1. 数据格式与文件名不变；`DAILY_MIND_DIR` 指向应用私有目录；插件模式与独立模式通过环境变量/启动参数区分，不要复制两个后端。
2. 去掉所有对 `/root/.dsh`、`/root/DSH`、`/sdcard`、`/tmp` 的硬编码依赖；`SECRET_PATH` 在独立模式不使用；锁文件在数据目录内。
3. 入口拆成 `embedded.start(port, token, dataDir, secretProvider)`、`embedded.tick()`、`embedded.stop()`；不保留常驻循环供 APK 使用。
4. 模型只走 Bearer/无认证；不读取 DSH 凭据；旧 DSH 认证逻辑只在插件模式保留。
5. 独立模式下适配器可用性由后端显式返回（如 `available: false` + 原因），界面据此隐藏/禁用自动采集并提示替代方式。
6. 原生层与 Python 的接口只走白名单方法；不暴露任意文件路径、Shell 或网络代理。

---

## 4. 现有功能与适配器在 2.0 的去向

| 现有功能/来源 | 现状实现 | 2.0 独立版去向 | 变化 |
| --- | --- | --- | --- |
| 手动记一条、系统分享 | 原生队列 + `/ingest`（`MainActivity.java:115-149`、`app.js:901-964`） | 保留；不依赖 DSH Go | 原生桥保留；离线时队列继续可用 |
| 收件箱浏览/搜索/来源筛选/编辑/删除 | Python JSONL + `/inbox`、`/item/*` | 保留 | 数据目录换成私有目录 |
| 导入向导（DeepSeek/Grok 导出文件、zip、粘贴） | `/import/preview`、`/import/commit`（`daily_mind.py:403-571`、`app.js:1634-1797`） | 保留，作为独立版的主要自动采集替代 | 隐藏"自动读屏导入"按钮（`app.js:1677`）或改为不可用提示 |
| 今日页、日报生成、模型失败降级 | `summarize_day`、`fallback_digest` | 保留 | 模型改为用户自己的 Key |
| 周报/月报、今日问答 | `weekly_review`、`ask_today` | 保留 | 同上 |
| 待办/回顾/推迟/置顶/误识别/撤销 | `actions.json` + `apply_action` | 保留，格式不变 | 无 |
| 深入思考 | `thinking/<itemId>.json` | 保留 | 无 |
| 想学主题、学习计划（草稿/确认保存） | `topics.json`、`plans/` | 保留 | 无 |
| 学习空间"每门课下一节点" | 读 DSH 学习空间目录（`daily_mind.py:1220-1291`） | 独立版标记不可用（或后续支持导入学习空间目录） | 不再依赖 `/sdcard/Download/DSH-Go/learning-space` |
| 来源配置/调度/状态 | `/sources`、`collect_all` | 配置与历史状态保留；只对可用来源开放自动调度 | 不可用来源给出原因 |
| 模型设置 | 设置页 + `~/.dsh` 明文 Key + DSH 账号 | 设置页保留；Key 改 Keystore；移除 DSH 账号 | 旧用户需重新填 Key |
| "申请新软件" | 生成模板 + 打开 DSH Go（`index.js:978`） | 保留模板生成/复制；去掉"打开 DSH Go"强依赖（可选提供） | 作为独立版功能 |
| `dsh` 来源 | 读 DSH 会话文件 | 独立版不可用，插件版保留 | 后续可选"导入 DSH 导出文件" |
| `dedao` 来源 | `getnote` CLI | 独立版不可用 | 后续可评估官方接口/导出文件 |
| `deepseek` 来源 | adb + 隐藏虚拟屏 | 独立版不可用；用导出文件导入 | 自动读屏列为可选后续（Shizuku/无障碍，需评估 Play 政策） |
| `grok` 来源 | 同上 + 自动 VPN | 同上 | 同上 |
| 抖音来源 | 已移除，历史数据保留 | 保持移除 | 不重新启用 |
| DSH Go 插件 | 原生面板 + 保活 | 继续服务 DSH Go 用户；与独立 App 的数据关系需决策 | 见 6.2 D4 |
| 阶段 3 内置 AI 助手（新） | 尚未实现 | Python 内做工具层 + 对话循环；前端加面板；写操作确认；Key 同用户模型配置 | 依赖 A 的 Python 进程，不需要另起服务 |
| 阶段 4 语音（新） | 尚未实现 | Android `SpeechRecognizer`/`TextToSpeech` 经桥接；Python 不直接碰音频 | 需要 `RECORD_AUDIO` |
| 阶段 5 备份/恢复（新） | 尚未实现 | 原生 SAF 导出/导入 zip；Python 提供清单/校验 | 数据格式不变 |

---

## 5. 文件级影响地图（建议，不是本次修改）

### 5.1 安卓工程

| 路径（`daily-mind-app/` 下） | 动作 | 内容 |
| --- | --- | --- |
| `settings.gradle.kts`、`build.gradle.kts`、`gradle.properties`、`gradle/wrapper/*`、`android/build.gradle.kts` | 新增 | Gradle + AGP + Chaquopy 配置；Python 版本、ABI（arm64）、依赖（AndroidX、WorkManager 等） |
| `android/AndroidManifest.xml` | 修改 | targetSdk 36（建议 minSdk 26）；权限按 2.3.8；移除 DSH Go 包查询；`usesCleartextTraffic` 改网络配置；声明 Worker/Receiver/通知（按需） |
| `android/res/xml/network_security_config.xml` | 新增 | 仅允许 `127.0.0.1`/`localhost` 明文 |
| `android/src/com/xiaomazz/dailymind/MainActivity.java` | 修改 | 启动 Python；动态端口与 token；加载带 token 的页面；离线页状态（启动中/失败/重试）；移除 `openDsh` 依赖；保持分享/文件选择/返回键；edge-to-edge 适配 |
| `android/src/com/xiaomazz/dailymind/PythonRuntime.java`（新增） | 新增 | 启动/停止 Python、取端口、注入数据目录/token/Key 回调、启动失败提示 |
| `android/src/com/xiaomazz/dailymind/SecureStore.java`、`SecretBridge.java` | 新增 | Keystore AES-GCM 读写；Key 只进内存；清除 |
| `android/src/com/xiaomazz/dailymind/ScheduleWorker.java`、`BootReceiver.java` | 新增 | 每日总结/到期检查的调度；开机重排；超时与失败记录 |
| `android/src/com/xiaomazz/dailymind/DataMigrator.java` | 新增 | SAF 选旧目录 → 暂存 → 校验 → 原子切换 → 迁移清单；导出/恢复用同类逻辑 |
| `android/src/com/xiaomazz/dailymind/WebBridge.java` | 新增（从 MainActivity 拆出） | 分享队列、toast、版本、文件/页面桥；后续语音、Agent 确认卡桥 |
| `android/src/com/xiaomazz/dailymind/VoiceController.java` | 阶段 4 新增 | SpeechRecognizer + TextToSpeech；权限失败降级文字 |
| `android/assets/offline.html` | 修改 | 去掉 8790 与"打开 DSH Go"；改为"正在启动/启动失败/重试/查看日志" |
| `android/res/values/strings.xml` | 修改 | 面向普通用户的新文案 |
| `daily-mind-app/build_apk.sh` | 修改/停止使用 | 保留作历史回退；Gradle 验证通过后不再作为发布路径 |
| `daily-mind-app/README.md` | 修改 | 独立运行、构建、数据迁移、发布说明 |

> 语言选择：Android 层用 Java 还是 Kotlin 都可以。现有壳是 Java，若以"少一个构建插件、改动最小"为先，可继续 Java；若考虑后续语音/Agent 面板更现代的写法，用 Kotlin。建议阶段 0 一并定下，不在阶段 1 中途切换。**这是小决策，不影响路线。**

### 5.2 Python 后端与资源（`local-daily-mind/` 下）

| 路径 | 动作 | 内容 |
| --- | --- | --- |
| `backend/daily_mind.py` | 修改 | 独立模式环境变量/启动参数；`BASE_DIR`/锁/密钥路径注入；去掉 `/tmp`、`/sdcard`、`~/.dsh` 硬编码（独立模式下）；Bearer-only 认证；请求鉴权；随机端口；`Handler` 支持 token 校验 |
| `backend/embedded.py`（新增） | 新增 | 供 Chaquopy 调用的 `start/stop/tick/健康检查`；不启动常驻循环 |
| `backend/adapters/*.py` | 修改 | 每个适配器声明独立可用性/不可用原因；`dsh`/`dedao`/`deepseek`/`grok` 在独立模式返回明确错误；插件模式不变 |
| `backend/requirements.txt` | 修改/拆分 | 独立 App 运行依赖尽量只有标准库（必要时 `tzdata`、`certifi`）；`PyYAML`/`zstandard` 仅插件模式需要 |
| `backend/config.example.json` | 修改 | 示例默认 `auth: bearer`；说明独立模式字段 |
| `backend/app/app.js` | 修改 | `api()` 加 token 头（一处）；按运行模式隐藏不可用来源/自动读屏/DSH 入口；设置页接 Keystore 桥；后续加 Agent 面板/确认卡/语音按钮 |
| `backend/app/index.html`、`styles.css` | 修改 | 2.0 UI 改版；Agent/语音/引导入口 |
| `backend/app/share_logic.js` | 不动 | 分享逻辑不依赖 DSH |
| `backend/start.sh`、`stop.sh`、`ensure_daemon.sh` | 保留 | 仅插件/开发环境使用，APK 不调用 |
| `test/test_standalone.py`、`test/test_security.py` | 新增 | 独立模式、锁、迁移清单、token 拒绝、来源降级 |
| `test/` 现有用例 | 保持 | `make test` 保持全绿；必要时按新行为补断言 |
| `lib/index.js` | 修改（小） | 保持插件兼容；如数据归属变化，调整读取/写入策略（见 6.2 D4） |
| `README.md` | 修改 | 两种运行模式（DSH Go 插件 / 独立 App）的差异与限制 |

### 5.3 仓库与发布

| 路径 | 动作 | 内容 |
| --- | --- | --- |
| `.github/workflows/test.yml` | 修改/新增 workflow | 保留离线测试；新增 Android 构建（Gradle + Chaquopy）job；发布产物 |
| `daily-mind-app/docs/2.0/02-phase0-verification.md`（名称由团队定） | 阶段 0 新增 | 验证实测数据与结论 |
| `daily-mind-app/docs/2.0/03-*.md`、`PRIVACY.md`、`CHANGELOG.md` | 后续 | 架构、迁移、Agent 工具、Key、隐私、发布说明 |
| `daily-mind-app/scripts/verify_apk.sh` | 新增 | 校验 APK 里 Python 运行时/ABI/权限/16KB 对齐/签名/版本 |

---

## 6. 风险与待决事项

### 6.1 风险清单

| 编号 | 风险 | 可能性 | 影响 | 应对 |
| --- | --- | --- | --- | --- |
| R1 | 手机 Ubuntu 上 Gradle + Chaquopy 构建失败或过慢 | 中 | 高 | 阶段 0 先验；固定版本与缓存；只打 arm64；同时验证 CI 构建；失败则回退方案 B 预研 |
| R2 | Python 运行时不兼容：`zoneinfo`/TLS/`flock`/`/tmp` | 中 | 中 | 阶段 0 逐项实测；锁改私有目录；缺时区加 `tzdata`；HTTPS 必要时 `certifi` |
| R3 | 16 KB 页 / targetSdk 36 合规问题 | 中 | 高 | Chaquopy 17 + Python 3.13 优先；G9 检查；如手机 Python 3.12 不满足则用 CI Python 3.13 构建 |
| R4 | APK 体积/冷启动/内存超预期 | 中 | 低到中 | 仅 arm64；裁剪 stdlib 与依赖；实测后向用户汇报；必要时做 AAB 分发 |
| R5 | 四个适配器在独立版不可用，用户预期落差 | 高 | 中 | 第一版明确降级与替代路径（导入/分享/手动）；README 与界面写清楚；后续再评估 Shizuku/无障碍 |
| R6 | 数据迁移丢失/重复/损坏 | 低到中 | 高 | 暂存 + 条数与 sha256 校验 + 原子切换 + 不删原目录；多场景测试；迁移前提示备份 |
| R7 | 独立 App 与 DSH Go 插件各自写一份数据 | 中 | 中 | 用户决策数据归属；独立 App 私有目录为主，旧目录归档；插件与 App 之间通过导出/导入衔接 |
| R8 | API Key 泄露 | 低 | 高 | Keystore AES-GCM；只进内存；不写文件/日志；错误脱敏；`allowBackup=false` |
| R9 | 本地 HTTP 被同机应用/网页滥用 | 中 | 高 | 随机端口 + token + Host/Origin 校验；仅前台开启；退后台关闭 |
| R10 | 后台调度不可靠（Doze/厂商省电） | 高 | 中 | 不承诺准时；手动入口常备；开机重排；引导电池白名单；通知可选 |
| R11 | 隐私与合规：内容发给第三方模型 | 中 | 高 | 明确同意与提示；自动总结默认值需用户决定；隐私政策与 Data Safety |
| R12 | 发布渠道政策（Play 的存储/无障碍/权限/target） | 中 | 高 | 先定侧载还是 Play；如做无障碍读屏单独评估政策；不用 `MANAGE_EXTERNAL_STORAGE` |
| R13 | Chaquopy 许可/版本/长期维护 | 低 | 中 | 固定版本；阶段 0 核对 POM/LICENSE；保留 B 路线作为后备；不要在业务层依赖 Chaquopy 专有 API |
| R14 | 签名与发布管理（非开发者维护） | 中 | 中 | 发布密钥离线备份 + CI secrets；把构建写成一条命令；发布文档 |
| R15 | 数据目录中的调试快照（XML/状态）含隐私内容 | 低到中 | 中 | 迁移/导出时明确白名单；提示并可选清理；不要随公开仓库或日志外发 |
| R16 | 用户不是开发者，构建链变复杂导致维护困难 | 中 | 中 | 一键脚本 + CI 出包；错误信息人话化；阶段 0 录制完整步骤 |
| R17 | 常驻进程被杀/耗电 | 中 | 中 | 采用短时 tick，不搬迁 20 秒轮询循环；状态/心跳可观测 |
| R18 | Android 15+ edge-to-edge 与 WebView 适配 | 中 | 低 | 阶段 2 UI 改版统一处理 insets；真机回归 |

### 6.2 需要用户决定的事项

> 下面每一项都给出默认建议；用户不特别指定时，团队可按"建议"推进，但公开决策前应先向用户确认。

| 编号 | 决策 | 选项 | 建议 |
| --- | --- | --- | --- |
| D1 | 技术路线 | A（Chaquopy，保留 Python）/ B（Kotlin 重写） | **A**；先用阶段 0 验证，失败再议 B |
| D2 | 发布渠道 | GitHub Releases 侧载 / Google Play | 先明确目标；若上架 Play，需按 Play 要求准备隐私政策、AAB、target 36、数据安全表单；**无论哪种都建议私有存储** |
| D3 | 自动采集适配器 | 第一版接受降级 vs 投入做 Shizuku/无障碍模块 | **先降级**：分享、手动、导入文件为主；自动读屏不在 2.0 核心承诺内；后续单独评估 |
| D4 | 数据归属（独立 App vs DSH Go 插件） | ① 独立 App 私有目录为唯一主数据，旧目录只读归档；② 继续共用共享目录；③ 两套独立数据 | **①**；② 与公开发布冲突；③ 会让用户困惑。需要用户确认"迁移后旧插件是否停止写入旧目录"以及"插件用户如何把数据导入 App" |
| D5 | 模型与自动总结 | 自动生成 vs 手动生成；默认值 | 默认 **手动/需用户同意后自动**；首次配置 Key 时明确"选中的记录文本会发送到所填模型地址"；用户可自行开启自动 |
| D6 | DSH 账号复用 | 移除 vs 保留 | **移除**；旧用户需重新填自己的 Key（旧 Key 在 DSH 环境，App 读不到） |
| D7 | minSdk | 23 vs 26 | **26**（快捷方式本来就需要 API 26，减少旧系统分支）；如必须覆盖 Android 6/7 再保留 23 |
| D8 | 阶段 0 验证包安装 | 允许/不允许安装独立包名测试包 | 需要用户允许；**不会覆盖现有每日大脑，也不会改动现有数据**；测试结束可卸载 |
| D9 | 构建方式 | 只在手机 Ubuntu 构建 / 加 GitHub Actions | **两者都要**：手机方便迭代，CI 保证发布可复现（需要仓库 secrets 权限） |
| D10 | Android 层语言 | Java 续写 / Kotlin | 倾向 **Java 续写**（改动最小、不新增编译插件）；若团队更熟 Kotlin 也可，阶段 0 定 |

---

## 7. 建议的下一步（短清单）

1. **用户先确认本审查与 D1–D10**（尤其是路线、发布渠道、数据归属、适配器降级、模型默认策略）。
2. **批准阶段 0 最小验证**：独立包名、独立目录、不碰现有 App 和现有数据，预计 1–2 天；产出验证报告（实测构建时间、APK 体积、Python 能力、Keystore、后台 tick、安全、16 KB 对齐）。
3. **阶段 0 期间不进入产品实现**；可以按用户总计划并行做 UI/品牌视觉设计，但只出设计稿，不改正式接线。
4. **阶段 0 通过后**：按用户给出的阶段计划进入阶段 1（核心独立化 + 数据迁移 + 后台），并在每个阶段保持 `make test` 全绿、真机验收、向用户汇报。
5. **阶段 0 不通过**：提交失败记录与方案 B 预研结论，由用户重新选择；不硬推。
6. **无论走哪条路，都先做三件事**：固定发布密钥管理、把本地服务加上 token、把数据迁出共享存储——这三项与路线无关，是公开发布的前置条件。

---

## 附录 A：本次事实来源与未复测项

**已读代码/数据**

- `00-product-plan.md`、`daily-mind-app/README.md`、`daily-mind-app/docs/standalone-plan.md`
- `daily-mind-app/android/AndroidManifest.xml`、`MainActivity.java`、`ShortcutHelper.java`、`assets/offline.html`、`build_apk.sh`
- `local-daily-mind/backend/daily_mind.py`（关键区段：常量/配置、锁、采集与调度、模型/密钥、学习空间、HTTP 路由、daemon、CLI）
- `local-daily-mind/backend/adapters/{dsh,dedao,deepseek,grok}.py`
- `local-daily-mind/backend/app/{index.html,app.js}`、`backend/config.example.json`、`backend/requirements.txt`、`backend/ensure_daemon.sh`
- `local-daily-mind/lib/index.js`、`local-daily-mind/README.md`
- `Makefile`、`scripts/test.sh`、`.github/workflows/test.yml`、`LICENSE`
- 数据目录 `/sdcard/Download/DSH-Go/DailyMind` 的文件清单、`inbox.jsonl` 行数、`status.json`；`/sdcard/Download/DSH-Go/每日大脑-需求整理给其他AI.md`（用户此前的需求整理，用于理解"折中"的原始含义）
- 外部资料：Chaquopy 官方新闻/作者页/许可说明与 Maven Central 元数据（仅用于版本、许可、Python 版本范围与 16 KB 相关判断；不作为产品代码依据）

**本次未复测（按计划/待阶段 0 实测）**

- 手机环境：vivo Android 16 arm64、无 root、Shizuku、adb `127.0.0.1:5555`、Ubuntu 有 Java 21/javac 17、Python 3.12、Node、无 Gradle、约 19 GB 可用磁盘（来自用户计划与环境说明）。
- 网络可达性：Maven Central / Google Maven / Gradle 分发站（来自计划）。本次审查运行时 shell 访问受限，**没有执行任何构建、下载或环境测量**。
- APK 现有体积、构建耗时、Chaquopy 实际体积、冷启动时间、后台唤醒延迟、16 KB 对齐结果：均为估算/假设，留待阶段 0 的 G1–G10 实测。
- Chaquopy 的最终许可证文本：以阶段 0 实际解析到的 POM/LICENSE 为准（外部资料存在 MIT 与 Apache 2.0 的不同记载）。
