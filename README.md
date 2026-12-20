# DSH Go 本机插件合集

这里收集了我在 DSH Go 手机 App 里编写的 4 个原生小插件。它们不是 Cordis 插件，插件目录位于 `$DSH_HOME/dsh-go/plugins/`。

| 插件 | 作用 |
| --- | --- |
| [local-accelerator](local-accelerator) | 「闪电猫自动加速」：按配置自动处理加速相关状态。 |
| [local-background-screen](local-background-screen) | 「虚拟屏优先」：在输入框上方加一个「虚拟屏执行」入口，让手机操作优先后台虚拟屏。 |
| [local-prompt-coach](local-prompt-coach) | 「提示词教练」：用户主动点按，只给一个最值得改的提示词习惯，并在本地记录练习进度。 |
| [local-wechat-ai](local-wechat-ai) | 「微信AI回复」：开关、固定首条、Qwen 追问、白名单与拟人节奏的控制台。 |

## 安装

把需要的插件目录放到 `$DSH_HOME/dsh-go/plugins/`，然后安装到 `web` profile：

```bash
dsh plugin --profile web add /path/to/dsh-go/plugins/local-prompt-coach
```

改完插件代码后，重启 DSH Go 引擎使改动生效。各插件的具体设置见对应目录下的 `package.json` 与源码；提示词教练另有说明文档。

## 说明

- 仓库不包含本地运行状态、个人设置和 `.bak` 备份文件。
- 微信 AI 回复插件还需要配套的 runner 与控制台配置，仓库里只放了插件本体。
