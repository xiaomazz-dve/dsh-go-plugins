# 今日大脑 · 独立安卓应用

**今日大脑**是一个本地优先的个人信息整理工具：把每天看到的链接、AI 聊天、笔记和随手记收进收件箱，生成今日总结、日报/周报/月报，管理待办和学习计划，并内置一个能查数据、能帮操作（写操作先确认）的 AI 助手。

当前版本：**2.0.2（versionCode 7）**，包名 `com.xiaomazz.dailymind`，minSdk 26（Android 8.0+），当前只打包 `arm64-v8a`。

独立版不需要 DSH Go 或 Termux：APK 内用 Chaquopy 嵌入 Python 后端，界面由 WebView 加载同一份本地服务；数据保存在应用私有目录。没有账号系统，也没有广告或统计 SDK。

## 功能

- **今日**：今天进度、今日总结、亮点、待办和学习提示。
- **收件箱**：搜索、按来源筛选、查看原文和 AI 摘要、单条深入思考。
- **报告**：日报、周报、月报，可按日期翻看和重新生成。
- **行动**：待办、想学的主题、学习计划。
- **采集 / 导入**：
  - 得到大脑：填自己的 API Key，通过官方接口采集笔记（完整密钥，不是 24 位 Key ID；自己创建应用时再填 Client ID）；
  - 文件导入、系统分享、手动记录；
  - DSH Go 对话、DeepSeek/Grok 读屏属于需要自行准备环境的来源，不影响基本使用。
- **AI 助手**：使用你自己的 OpenAI 兼容模型 Key；支持问答、帮我操作、教我使用；查询可直接执行，写操作先确认，不执行任意 Shell 命令。
- **数据**：应用内导出加密备份、从备份恢复；卸载前请先备份。

语音输入和播报在 2.0 中已移除；本应用目前是文字助手。

## 安装

从 GitHub Actions 的 `Release APK (Chaquopy)` 工作流下载 `dailymind-2.0.2-release.apk`（或之后的正式版），在手机上允许「安装未知来源应用」后安装。

**关于升级：**

- 2.0.0 / 2.0.1 是 CI 调试签名包，和 2.0.2 正式签名不同，**不能直接覆盖安装**。请先在应用里「数据管理 → 导出备份」，再卸载旧版、安装本版；
- 卸载会清空应用私有数据和系统安全存储中的 API Key，重装后需要重新填写模型 Key 和得到大脑 API Key，再用备份恢复记录；
- 2.0.2 使用长期保留的发布密钥签名，之后的正式版可以正常覆盖升级。

首次打开如果从旧版共享目录导入数据，原目录 `/sdcard/Download/DSH-Go/DailyMind/` 不会被删除。

## 构建与发布

正式 APK **只走 GitHub Actions 构建**：本机是 arm64 手机环境，无法运行 Android 的 x86_64 `aapt2`；调试构建也由 CI 完成。

- 调试构建：`.github/workflows/build-apk.yml` → `gradle --no-daemon assembleDebug`，产物是 `dailymind-debug-apk`，仅用于开发自测。
- 正式发布：`.github/workflows/release-apk.yml` → 先跑 `make test`，再用长期发布密钥签名 `assembleRelease`，并用 `scripts/verify_apk.py` 校验包名、版本、应用名、权限、签名证书、ABI、是否可调试和关键资源。

正式构建需要仓库 Secrets：`DAILYMIND_KEYSTORE_BASE64`、`DAILYMIND_KEYSTORE_PASSWORD`、`DAILYMIND_KEY_ALIAS`、`DAILYMIND_KEY_PASSWORD`。发布密钥和口令不在仓库里，只保存在维护者本机安全位置和 GitHub Secrets 中；丢失发布密钥将导致以后无法覆盖升级，请务必备份。

本地可以运行的检查：

```sh
make test
python3 scripts/verify_apk.py path/to/dailymind-2.0.2-release.apk
```

## 数据与隐私

- 数据保存在应用私有目录 `files/dailymind`；旧版共享目录仅在用户主动选择迁移时读取。
- 模型 Key 和得到大脑 API Key 通过 Android Keystore 保护的加密存储保存，不写入 `config.json`、备份或日志。
- 只有使用 AI 或得到大脑采集时才会联网：AI 相关记录会发送给你配置的模型服务；得到大脑采集会携带你的 API Key 请求官方接口。不会发送整个收件箱或数据库。
- 本地后台只监听回环地址随机端口，并使用每次启动随机生成的令牌；明文 HTTP 仅允许回环地址，其他网络流量要求 HTTPS。
- 需要修改数据的 AI 工具必须经你确认；AI 不能执行任意 Shell 或代码。
- 权限：网络、所有文件访问（旧版迁移/导入导出；可拒绝）、以及 WorkManager 的后台任务权限；不申请麦克风、相机、定位、通讯录、短信、通话记录或通知权限。

详见 [隐私政策](docs/privacy-policy.md) 和 [第三方组件与许可](docs/third-party-notices.md)。

## 文档

- [发布说明](docs/release-notes.md)
- [使用说明（应用内简单版）](../local-daily-mind/backend/app/docs/usage-guide.md)
- [作者的话](../local-daily-mind/backend/app/docs/author-note.md)
- 应用内指南：[guide/00-map.md](../local-daily-mind/backend/app/guide/00-map.md)
- 阶段 7 发布审计：[docs/2.0/phase7-release-audit.md](docs/2.0/phase7-release-audit.md)
- 早期技术方案与 2.0 计划存档：[docs/standalone-plan.md](docs/standalone-plan.md)、[docs/2.0/00-product-plan.md](docs/2.0/00-product-plan.md)

## 已知限制

- 只支持 `arm64-v8a`，本次只在 vivo Android 16 真机验证；其他 Android 版本/厂商未逐一实测。
- 不保证满足应用商店的上架、备案或资质要求；面向能自行安装 APK 的用户。
- AI 功能需要自备 OpenAI 兼容模型 Key；不配置时本地记录、查看、整理功能仍可用。
- DeepSeek/Grok 读屏、DSH Go 对话来源依赖额外环境；得到大脑官方接口、文件导入、分享和手动记录不依赖这些环境。
- 旧的手工构建脚本 [`build_apk.sh`](build_apk.sh) 仅对应早期 `android/` 壳，已被 Chaquopy + Gradle 构建取代，不用于正式发布。
