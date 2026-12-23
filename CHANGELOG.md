# Changelog

本项目的变更记录。更早的提交可以在 git 历史中查看。

## 2026-12-23

### 新增

- 添加 MIT 许可证和 README 许可证徽章。
- 添加 `CONTRIBUTING.md`、`CHANGELOG.md` 和 Bug 报告 Issue 模板。
- 添加 GitHub Actions 离线测试工作流（push、PR、手动触发）。
- 为每日大脑的 DeepSeek、Grok、抖音适配器添加基于脱敏录制 UI 结构树的离线回归测试。
- 添加统一测试入口 `make test` / `scripts/test.sh`，并加入插件清单检查。

### 变更

- README 增加快速开始、项目定位说明和安全与隐私通用边界。
- 每日大脑 `npm test` 同时运行插件测试与 Python 后台测试。
- 为闪电猫自动加速、后台虚拟屏、微信AI回复补上 `dshGo.minApp` 兼容声明。

## 2026-12-20 及更早

- 添加微信AI回复的 runner、设备驱动与 Android 辅助工具。
- 仓库包含 DSH Go 本机插件：闪电猫自动加速、后台虚拟屏、提示词教练、微信AI回复、学习空间、每日大脑。
