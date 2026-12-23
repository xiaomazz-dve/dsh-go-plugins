# DSH Go 本机插件合集

这里收集了我为 DSH Go 手机 App 编写的 6 个原生插件，以及其中最完整的端到端项目「每日大脑」的插件与 Python 后台。它们不是 Cordis 插件，插件目录位于 `$DSH_HOME/dsh-go/plugins/`。

## 重点项目：每日大脑（DailyMind）

[**怎么用 / 界面截图 / 架构 / 复盘**](local-daily-mind/README.md) · [后台源码](local-daily-mind/backend) · [配置示例](local-daily-mind/backend/config.example.json)

把散落在 **DSH Go、得到大脑、DeepSeek、Grok、抖音** 里的每日记录，收进一个本地收件库，按每个软件自己的时间采集，并在每日总结时刻生成分类日报。DSH Go 原生面板可以看今日大脑、收件箱、采集源和添加/编辑软件。

<p align="center">
  <img src="local-daily-mind/docs/screenshot-today.jpg" width="300" alt="每日大脑的今日大脑面板">
  <img src="local-daily-mind/docs/screenshot-add-source.jpg" width="300" alt="每日大脑的添加/编辑软件面板">
</p>
<p align="center"><sub>左：今日大脑；右：添加/编辑软件。截图来自作者的真实使用记录，图中的「抖音2」是应用分身来源的本地名称。</sub></p>

**怎么用（3 步）**

1. 在 DSH Go 输入框上方点「今日大脑」状态条（有记录时会显示「今日大脑：N 条」），看今天的记录和总结；
2. 在「采集源」点「＋ 添加软件」，选软件并设置采集时间；
3. 想保留的想法，点「存为灵感」或长按消息「存入灵感库」。

这个项目由三部分组成：

- **原生插件**：胶囊「存为灵感」、长按消息「存入灵感库」、状态条「今日大脑：N 条」，以及四个原生面板；可在采集源里直接添加软件、改采集时间或删除；
- **Python 后台**：多来源采集、`inbox.jsonl` 去重入库、模型总结与降级、HTTP 接口和按来源独立的调度；
- **来源适配器**：DSH 会话、得到大脑 `getnote` CLI、DeepSeek / Grok 侧边栏、抖音收藏，其中 Android 来源复用 `local-wechat-ai/android` 的 `vdisplay`、`vd.jar` 与 `wxui.jar`。

与只有 UI 的小插件不同，它有独立后台、来源状态、失败降级和可重跑的数据管道，适合用来观察一个个人 AI 工具如何从“能用”走到“可维护”。

## 插件列表

| 插件 | 作用 | 说明 |
| --- | --- | --- |
| [local-daily-mind](local-daily-mind) | **每日大脑**：收集想法、AI 提问、得到大脑笔记、Grok 和抖音收藏，按来源自己的时间采集并生成每日总结；面板有今日大脑、收件箱、采集源、添加/编辑软件。 | [项目说明](local-daily-mind/README.md) |
| [local-accelerator](local-accelerator) | 「闪电猫自动加速」：联网前自动打开并开启闪电猫加速器，结束后自动关闭。 | [用法与注意事项](local-accelerator/README.md) |
| [local-background-screen](local-background-screen) | 「虚拟屏优先」：手机操控默认在后台虚拟屏执行，主屏保持不动。 | [用法与注意事项](local-background-screen/README.md) |
| [local-prompt-coach](local-prompt-coach) | 「提示词教练」：点一下「教练」，每次只指出一个最值得改的提示词习惯。 | [用法与注意事项](local-prompt-coach/README.md) |
| [local-wechat-ai](local-wechat-ai) | 「微信AI回复」：微信自动回复控制台，含 runner、设备驱动与 Android 辅助文件；支持固定首条、AI 追问、白名单与拟人节奏。 | [用法与注意事项](local-wechat-ai/README.md) |
| [local-learn-space](local-learn-space) | 「学习空间」：原生面板查看课程进度、节点、教学笔记、错题和学习记录，只读 Markdown 数据。 | [用法与注意事项](local-learn-space/README.md) |

## 安装

把需要的插件目录放到 `$DSH_HOME/dsh-go/plugins/`，然后安装到 `web` profile：

```sh
dsh plugin --profile web add /path/to/dsh-go/plugins/local-prompt-coach
```

改完插件代码后，重启 DSH Go 引擎使改动生效。每个插件的具体入口、用法和额外依赖见上表对应的说明文档。

每日大脑需要额外的 Python 后台和（可选的）Android 辅助工具，步骤见 [local-daily-mind/README.md](local-daily-mind/README.md#安装与运行)。

## 测试

每日大脑仓库包含两个离线测试：

```sh
node local-daily-mind/test/plugin.test.mjs
python3 local-daily-mind/test/test_backend.py
```

## 通用注意事项

- 这些插件在 DSH Go 1.9.2 / 原生插件桥 0.4.0 上开发，其他版本可能需要调整。
- 仓库包含插件源码和每日大脑的后台源码；不包含本地运行状态、个人设置、`config.json`、日志和 `.bak` 备份文件。
- 每日大脑的示例配置在 `local-daily-mind/backend/config.example.json`，实际使用前请复制到自己的数据目录并修改。
- 微信回复的运行方式见 [local-wechat-ai/README.md](local-wechat-ai/README.md)。
