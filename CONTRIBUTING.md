# 参与贡献

这是一个个人维护的 DSH Go 手机 App 原生插件合集。欢迎通过 Issue 反馈问题，也欢迎针对具体插件的 PR。

先确认范围：这里放的是 DSH Go 原生插件（`lib/` 下的 JavaScript，ESM）和配套的 Python 后台 / 设备驱动，不是 Cordis 插件，也不是 Go 语言项目。

## 开发环境

- Node.js >= 22.19（ESM，无构建步骤）
- Python >= 3.10（每日大脑后台、微信 runner 与设备驱动，标准库优先；额外依赖见对应 `requirements.txt`）
- 真实采集与 UI 自动化需要 Android 手机、ADB 和隐藏虚拟屏；仓库里的离线测试不需要这些。

## 本地检查

```sh
make test        # 没有 make 时直接运行 sh scripts/test.sh
```

测试全部离线运行：

- Node 测试：`local-prompt-coach`、`local-learn-space`、`local-daily-mind` 插件；
- Python 测试：每日大脑后台的 CLI 冒烟测试，以及用 `local-daily-mind/test/fixtures/` 中脱敏录制 UI 结构树做的适配器解析回归。
- 清单检查：每个插件都要声明 `engines.dsh`、`dshGo.minApp` 和入口文件，由 `scripts/check-manifests.mjs` 校验。

## 修改插件

1. 每个插件目录保持自包含：`package.json`、`cordis.patch.yml`、`lib/`、`test/`、`README.md`。
2. 入口、依赖或数据目录变化时，同时更新该插件的 README。
3. 改 UI 自动化选择器（DeepSeek / Grok / 抖音等）时，尽量用录制的界面结构树更新 `local-daily-mind/test/fixtures/` 并补断言。夹具必须脱敏：只保留节点结构、坐标和 UI 标签，不带个人标题、账号、正文或截图。
4. 不提交本地状态：`config.json`、`settings.json`、`.env`、日志、`*.bak*`、个人数据和模型密钥都不要进仓库。

## 代码风格

- JavaScript：ESM、两空格缩进、不写分号（与现有代码一致），优先使用 `node:` 内置模块。
- Python：标准库优先、四空格缩进，保留类型注解和 `from __future__ import annotations`。
- 提交信息建议沿用 `feat(scope): ...` / `fix(scope): ...` / `docs(scope): ...`。
- 不引入遥测；需要监听端口的后台只绑定 `127.0.0.1`；涉及发送消息或修改来源 App 数据的功能要默认关闭，或在 README 里明确说明触发条件。

## DSH Go 更新后的兼容处理

1. 先运行 `make test`；本机有插件测试工具包时，再用检查器检查受影响插件：
   `node ~/.dsh/skills/dsh-go-plugin/kit/bin/check.mjs local-daily-mind --load --app <新版本> --lang zh`
2. 如果新宿主或 App 破坏了旧插件，先在受影响插件的 `package.json` 里收紧 `engines.dsh` 上界（或 `dshGo.minApp`），避免新用户误装，并记录到 `CHANGELOG.md`。
3. Issue 模板会收集 DSH Go App 版本、宿主/插件桥版本和插件版本；修复后提升 `engines.dsh` 下界 / `dshGo.minApp`，发布新的插件版本。
4. UI 页面结构变化时，用脱敏后的新录制结构树更新 `local-daily-mind/test/fixtures/`，确保 `make test` 继续通过。

## PR 检查清单

- [ ] `make test` 通过
- [ ] 更新了相关 README / 测试
- [ ] 没有提交个人数据、配置、日志或密钥
