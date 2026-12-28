# 现有项目架构分析报告（阶段 0 · 交付 1/6）

> 日期：2026-12-28　主负责人：lead　依据：`00-product-plan.md`、本仓库源码与数据目录、`docs/2.0/01-architecture-review.md`（详细版）。
> 本文只做分析，不修改代码与数据。

## 0. 一句话结论

现有「每日大脑」= 一个 WebView 壳 APK（`com.xiaomazz.dailymind` 1.3）+ 跑在 DSH Go 的 Ubuntu/proot 环境里的 Python 后台 + 一套 Web 前端 + 一个 DSH Go 原生插件，四者读写同一份 `/sdcard/Download/DSH-Go/DailyMind` 数据。**它不是一个能独立运行的应用**：DSH Go 一退出，APK 只能显示“后台未就绪”。

## 1. 组件与运行方式

| 组件 | 位置 | 规模 | 职责 |
|---|---|---|---|
| 安卓壳 | `daily-mind-app/android/` | `MainActivity.java` 271 行、`ShortcutHelper.java` 34 行 | WebView 固定打开 `http://127.0.0.1:8790/app/`；分享写入队列、文件选择、返回键、固定主屏、打开 DSH Go |
| Python 后端 | `local-daily-mind/backend/daily_mind.py` | 3671 行（仅标准库） | 收件库、日报/周报/月报、待办/回顾、学习计划、深入思考、导入解析、来源管理、模型调用、HTTP 服务 + 20 秒轮询 daemon |
| 适配器 | `backend/adapters/` | dsh 249、dedao 175、deepseek 474、grok 670 行 | 各来源采集 |
| Web 前端 | `backend/app/` | app.js 2229、styles.css 427、index.html 54、share_logic.js 133 行 | 四个底部页（今日/收件箱/报告/行动）+ 设置、导入向导、来源管理、记录详情等 |
| DSH Go 插件 | `local-daily-mind/lib/index.js` | 1741 行 | 拉起/保活后台、输入框胶囊「存为灵感」、长按保存、状态条、四个原生面板 |
| 数据 | `/sdcard/Download/DSH-Go/DailyMind/` | `inbox.jsonl` 271 条、`daily/` 14 文件、`weekly/`、`replies/`、`actions.json`、`plans/`、`thinking/`、`config.json`、`status.json`、日志等 | 唯一数据源 |

## 2. 目录与代码结构

- 仓库根：`/root/DSH/dsh-go-plugins-repo`（GitHub `xiaomazz-dve/dsh-go-plugins`，`main` 与 `origin/main` 同步）。
- `daily-mind-app/`：独立 APK 外壳 + 手工构建脚本 `build_apk.sh`（`aapt2 + javac + d8 + apksigner`，无 Gradle）。
- `local-daily-mind/`：DSH Go 插件（`lib/`）+ Python 后端（`backend/`，含 `app/` 前端与 `adapters/`）+ 测试（`test/`）。
- 后端 `daily_mind.py` 关键段：常量/路径与锁、配置读写、收件库（load/append/去重/导入解析）、调度与采集、模型调用、日报/周报/月报、待办/回顾、深入思考、学习主题/计划、HTTP 路由与 daemon/CLI。

## 3. 依赖关系（决定“独立”的难点）

| 依赖 | 现状 | 独立 APK 内是否可用 |
|---|---|---|
| DSH Go 的 Ubuntu/Python 运行时 | 后台跑在 proot 环境，靠插件保活 | 否（需把 Python 运行时嵌进 APK） |
| DSH 会话目录 `/root/.dsh/sessions` | `dsh` 适配器直读（需 `zstandard`） | 否（普通用户无此目录） |
| `getnote` CLI | `dedao` 适配器调用 | 否 |
| `adb -s 127.0.0.1:5555` + 虚拟屏 + `wxui.jar`/`vdisplay` | `deepseek`/`grok` 读屏采集 | 否（需 Shizuku/无障碍，另行授权） |
| 锁文件 `/tmp`、数据 `/sdcard` | FUSE 不支持 flock，锁放 `/tmp` | 需改到应用私有目录 |
| 模型 Key `~/.dsh/daily-mind-model.json` + DSH 登录态 | 明文文件 / 复用 DSH token | 否（改 Android Keystore，去掉 DSH token） |

## 4. 数据保存位置、格式与迁移方式

- 位置：`/sdcard/Download/DSH-Go/DailyMind/`（共享下载目录，任何能读共享存储的应用/电脑都能读）。
- 格式：`inbox.jsonl`（每行一条 JSON，按 20 位 sha1 id 去重、正文更长时原地更新）、`daily/YYYY-MM-DD.json|.md`、`weekly/*.md`、`replies/`、`actions.json`、`plans/`、`thinking/`、`config.json`、`status.json`。
- 现状无迁移/备份/导出/恢复；`allowBackup=false` 意味着没有系统级兜底。

## 5. AI 模型调用方式

- `llm_chat()`（`daily_mind.py`）用 `urllib` 调 OpenAI 兼容 `{baseUrl}/chat/completions`；默认 DeepSeek `deepseek-flash`。
- 鉴权：`auth=auto` → 优先复用 DSH 登录 token（`x-dsh-auth-token`），否则 Bearer 用用户 Key；Key 存 `~/.dsh/daily-mind-model.json`（权限 600，非 Keystore）。
- 支持 `disableThinking`、`maxTokens`、`temperature`；超时 120s；错误转成中文友好提示并脱敏。

## 6. 影响独立发布的技术限制（汇总）

1. 无应用自身运行时（依赖 DSH Go）。
2. 四个自动采集适配器依赖外部环境/adb/CLI，普通用户手机不可用。
3. 数据在共享存储，隐私与商店合规不达标。
4. Key 明文落盘 + 复用 DSH token。
5. 本地 HTTP 固定端口 8790、无鉴权。
6. 手工构建无 Gradle/ChatQuopy，无法打包 Python 运行时；无 CI 出包。
7. `usesCleartextTraffic=true`、WebView JS 桥绑定固定本机地址。
8. 无备份/导出/恢复/迁移、无隐私政策与许可清单。
9. 签名密钥手工管理，缺文件时自动新建，升级链易断。
10. 后台定时依赖 daemon 常驻，无 WorkManager/开机重排。

## 7. 保留 / 改造 / 替换清单

- **保留**：JSONL/JSON 数据格式、后端业务函数（收件/去重/日报/待办/学习/深入思考/导入）、Web 前端主体、`esc()` 渲染、`allowBackup=false`、WebView 禁文件访问/禁混合内容、模型掩码与错误脱敏。
- **改造**：数据迁私有目录；Key 改 Keystore；独立模式去 DSH token；本地服务加随机端口+token；构建切 Gradle+Chaquopy；后台改短时 tick + WorkManager；新增迁移/备份/恢复；修正文案。
- **替换/降级**：四个自动采集适配器在公开版降级为「文件导入 / 系统分享 / 手动记录」；读屏类后续单独评估。
- **移除（独立版）**：DSH 账号复用、`/root/.dsh`、`/tmp`、`/sdcard` 硬编码、`openDsh()` 引导。

## 8. 建议技术路线（详见交付 4）

推荐方案 A：Chaquopy 17.2 + Python 3.12 + Gradle 把现有 Python 后端嵌进 APK，Android 原生层负责生命周期/Keystore/后台唤醒/迁移/语音/分享；先做阶段 0 最小验证（独立包名，G1–G10），通过再动产品代码，失败回退评估 Kotlin 重写。
