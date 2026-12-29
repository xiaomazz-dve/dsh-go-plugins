# DSH Go 本机插件合集

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Test](https://github.com/xiaomazz-dve/dsh-go-plugins/actions/workflows/test.yml/badge.svg)](https://github.com/xiaomazz-dve/dsh-go-plugins/actions/workflows/test.yml)

这里收集了我为 DSH Go 手机 App 编写的 5 个原生插件。它们不是 Cordis 插件，插件目录位于 `$DSH_HOME/dsh-go/plugins/`。

> 名字里的「Go」指 DSH Go 手机 App，不是 Go 语言。这里的插件是 JavaScript（ESM），所以各插件目录用 `package.json` 管理，不需要 `go.mod`。

## 相关项目：今日大脑（DailyMind）

原来的「每日大脑 / 今日大脑」已经从本仓库拆分为独立项目：

- 仓库：[xiaomazz-dve/dailymind](https://github.com/xiaomazz-dve/dailymind)
- 包含：独立安卓应用（Chaquopy + WebView）、Python 后端、AI 助手，以及它的 DSH Go 原生插件 `local-daily-mind`
- 发布版下载：[dailymind Releases](https://github.com/xiaomazz-dve/dailymind/releases)

本仓库不再包含今日大脑的应用、后端和插件代码；今天的插件仓库只保留下面这 5 个 DSH Go 原生插件。

## 快速开始

以依赖最少的「提示词教练」为例：

```sh
git clone https://github.com/xiaomazz-dve/dsh-go-plugins.git
cp -r dsh-go-plugins/local-prompt-coach "$DSH_HOME/dsh-go/plugins/"
dsh plugin --profile web add "$DSH_HOME/dsh-go/plugins/local-prompt-coach"
```

重启 DSH Go 引擎后，输入框上方会出现「教练」按钮。其他插件的额外依赖和用法见各自的 README。

## 插件列表

| 插件 | 作用 | 说明 |
| --- | --- | --- |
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

## 测试

仓库自带离线测试，不需要手机、ADB 或网络：

```sh
make test
```

没有 `make` 时直接运行 `sh scripts/test.sh`。它会先检查各插件的清单声明（`engines.dsh`、`dshGo.minApp` 等），再跑提示词教练和学习空间的 Node 测试。push 和 PR 会自动运行同样的测试（见 `.github/workflows/test.yml`）；真实设备操作不在离线测试范围内。

## 安全与隐私（通用边界）

- 仓库内没有遥测代码，插件不会主动上报使用数据。
- 需要 HTTP 接口的插件默认只监听回环地址，例如微信AI回复 `127.0.0.1:8765`。
- 采集类功能是只读的；微信AI回复只会在总开关打开、联系人在白名单内且不在安静时段等前提下发送，发送前还会检查主微信账号。
- 需要模型时，相关文本会发送到你配置的模型服务。配置、密钥、`config.json` 和运行数据都留在本机，不提交到仓库。
- 不要在公开 Issue 里贴出密钥、聊天记录或个人采集内容。

## 通用注意事项

- 这些插件在 DSH Go 1.9.2 / 原生插件桥 0.4.0 上开发，其他版本可能需要调整。
- 仓库包含插件源码；不包含本地运行状态、个人设置、`config.json`、日志和 `.bak` 备份文件。
- 微信回复的运行方式见 [local-wechat-ai/README.md](local-wechat-ai/README.md)。
- 今日大脑已迁至 [xiaomazz-dve/dailymind](https://github.com/xiaomazz-dve/dailymind)，其使用说明、隐私政策和发布版见该仓库。

## 许可证与贡献

本项目采用 [MIT 许可证](LICENSE)。欢迎 Issue 和 PR，开发环境、测试方式和代码风格见 [CONTRIBUTING.md](CONTRIBUTING.md)，变更记录见 [CHANGELOG.md](CHANGELOG.md)。
