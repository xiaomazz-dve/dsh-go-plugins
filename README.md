# DSH Go 本机插件合集

这里收集了我在 DSH Go 手机 App 里编写的 6 个原生小插件。它们不是 Cordis 插件，插件目录位于 `$DSH_HOME/dsh-go/plugins/`。

| 插件 | 作用 | 说明 |
| --- | --- | --- |
| [local-accelerator](local-accelerator) | 「闪电猫自动加速」：联网前自动打开并开启闪电猫加速器，结束后自动关闭。 | [用法与注意事项](local-accelerator/README.md) |
| [local-background-screen](local-background-screen) | 「虚拟屏优先」：手机操控默认在后台虚拟屏执行，主屏保持不动。 | [用法与注意事项](local-background-screen/README.md) |
| [local-prompt-coach](local-prompt-coach) | 「提示词教练」：点一下「教练」，每次只指出一个最值得改的提示词习惯。 | [用法与注意事项](local-prompt-coach/README.md) |
| [local-wechat-ai](local-wechat-ai) | 「微信AI回复」：微信自动回复控制台，含 runner、设备驱动与 Android 辅助文件；支持固定首条、AI 追问、白名单与拟人节奏。 | [用法与注意事项](local-wechat-ai/README.md) |
| [local-daily-mind](local-daily-mind) | 「每日大脑」：收集每天的想法、AI 提问、得到大脑笔记和抖音收藏，每天 12 点分类总结；面板可查看今日大脑、收件箱与采集状态。 | [用法与注意事项](local-daily-mind/README.md) |
| [local-learn-space](local-learn-space) | 「学习空间」：原生面板查看课程进度、节点、教学笔记、错题和学习记录，只读 Markdown 数据。 | [用法与注意事项](local-learn-space/README.md) |

## 安装

把需要的插件目录放到 `$DSH_HOME/dsh-go/plugins/`，然后安装到 `web` profile：

```sh
dsh plugin --profile web add /path/to/dsh-go/plugins/local-prompt-coach
```

改完插件代码后，重启 DSH Go 引擎使改动生效。每个插件的具体入口、用法和额外依赖见上表对应的说明文档。

## 通用注意事项

- 这些插件在本机 DSH Go 1.9.2 / 原生插件桥 0.4.0 上开发，其他版本可能需要调整。
- 仓库不包含本地运行状态、个人设置、`settings.json`、`config.json` 和 `.bak` 备份文件；微信回复的运行方式见 [local-wechat-ai/README.md](local-wechat-ai/README.md)。
