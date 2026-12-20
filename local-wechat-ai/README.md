# local-wechat-ai — 微信AI回复

## 作用

在 DSH Go 里提供微信自动回复控制台，并附带后台 runner 与设备驱动：总开关、固定首条回复、AI 追问、联系人白名单、安静时段、每日上限和拟人节奏。

## 仓库内容

- `lib/index.js`、`package.json`、`cordis.patch.yml`：DSH Go 原生插件控制台。
- `runner/runner.py`：常驻 runner，监听 `127.0.0.1:8765`，读取 `config.json` 并调用模型/设备驱动。
- `runner/wechat_device.py`：微信设备驱动，在隐藏虚拟屏上操作微信，发送前检查主微信账号。
- `runner/discover_adb.py`：ADB 探测脚本，优先尝试已保存串号，失败时扫描 `127.0.0.1:5555` 和 `127.0.0.1:30000–65535` 并更新 `adb_serial`。
- `runner/ensure_engine_runner.sh`：DSH 引擎宿主里按需启动 runner 的 helper。
- `runner/start.sh`、`stop.sh`、`termux_env.sh`：Termux 启停脚本。
- `android/wxui.jar`、`android/wxui/WxUiMain.java`：基于 UiAutomation 的读屏/文本输入辅助。
- `android/vdisplay`、`android/vd.jar`、`android/vd/VdMain.java`：创建隐藏虚拟屏的辅助程序。

## 插件用法

安装并重启 DSH Go 引擎后，从功能页、会话标签或聊天页插件入口打开「微信AI回复」：

- **总览**：开关、运行状态、最近事件/错误，状态保持刷新。
- **回复设置**：选择模式（固定首条 + AI 追问 / 仅固定首条 / 仅 AI 回复），填写主人名字、智能体名字、首条回复、系统提示词、FAQ、单条字数上限和追问窗口。
- **联系人与节奏**：设置白名单（每行一个）、安静时段、每人每日上限，以及思考/打字/停顿/发送延迟。
- **Qwen 设置**：配置 OpenAI 兼容接口地址、模型名、最大输出 token 和温度；地址不可用时 runner 会回退到固定回复。
- 聊天页状态条显示「微信AI：已关闭 / 待启动 / 运行中」；开启后会在后台探测并按需启动 runner。

## 部署 runner 与虚拟屏

当前默认路径（脚本和插件里的路径写的就是这些）：

- `runner/*.py`、`runner/ensure_engine_runner.sh` 放到 `/root/DSH/wechat-ai/`。
- `runner/*.py`、`runner/start.sh`、`runner/stop.sh`、`runner/termux_env.sh` 和 `android/wxui.jar`、`android/vdisplay`、`android/vd.jar` 放到 `/sdcard/Download/DSH-Go/WeChatAgent/`。
- `/sdcard/Download/DSH-Go/WeChatAgent/wxui.jar`、`vdisplay`、`vd.jar` 放到 `/data/local/tmp/`；`start.sh` 会在缺失时自动推送。
- 配置文件 `config.json`、`status.json`、`state.json`、`adb_serial` 也在 `/sdcard/Download/DSH-Go/WeChatAgent/`。

## 无线调试使用方法（一次连接，后续走回环）

1. 首次在手机上打开开发者选项 → 无线调试并完成一次授权；让手机上的 ADB daemon 监听回环端口（在已连接的情况下执行一次 `adb tcpip 5555`）。
2. 把 `/sdcard/Download/DSH-Go/WeChatAgent/adb_serial` 写成 `127.0.0.1:5555`。`runner/start.sh` 的默认串号也是 `127.0.0.1:5555`。
3. 之后 runner 直接通过本机回环 `127.0.0.1:5555` 连接，不需要保持 WiFi 或无线调试常连接；`discover_adb.py` 也会把 `5555` 当作候选端口。
4. 手机重启、ADB daemon 重启或回环端口失效时，重新做一次无线调试连接（或再次执行 `adb tcpip 5555`）。

兼容旧的随机高位端口：如果 `adb_serial` 里仍是 `127.0.0.1:<高位端口>`，`discover_adb.py` 会扫描 `30000–65535` 找到新的监听端口并更新文件；`wechat_device.py` 在 ADB 命令失败时会先重连原串号，再探测新端口并重试当前命令。

## 启动 runner

在 Termux 中：

```sh
bash /sdcard/Download/DSH-Go/WeChatAgent/start.sh
bash /sdcard/Download/DSH-Go/WeChatAgent/stop.sh
```

`start.sh` 会启动 Termux 的 ADB 服务（端口 5038）、连接 `adb_serial`、拉起带自动重启的 runner 监督循环。通过 DSH Go 插件开启自动回复后，状态条也会探测并在需要时调用 `ensure_engine_runner.sh`。

## 使用

1. 在 DSH Go 的「微信AI回复」插件里填联系人白名单（每行一个一对一好友名）；群聊不会回复。
2. 按需要设置安静时段、每日上限、首条固定回复、FAQ 和模型。
3. 在总览页打开「启用自动回复」。
4. 主屏可以正常使用；runner 只在主屏熄灭时通过隐藏虚拟屏发消息。主屏亮着时收到的消息直接跳过，不做延迟补发。
5. 发送前 `wechat_device.py` 会确认当前虚拟屏前台是主微信账号（`u0`）；如果是应用分身或其他账号，会中止并提示，避免发错账号。

## 注意事项

- WiFi 不需要常连，但首次建立回环端口、手机重启或 ADB daemon 失效时仍需重新做一次无线调试连接。
- 需要 Android 手机上的微信、DSH Go 手机操控，以及 Termux / ADB 环境；微信个人号自动化有账号风控风险，请只对少量白名单联系人使用，控制发送频率，不要把这个服务暴露到局域网或公网。
- 模型认证方式保存在 `config.json` 的 `model.auth` 中，不在面板里填写；`dsh-account` 模式会读取本机 DSH 凭据，仓库不包含任何令牌。
- Android 辅助文件用于隐藏虚拟屏和文本输入；如果 `/data/local/tmp` 被清理，`start.sh` 会尝试重新推送。
- 虚拟屏保活会让设备保持唤醒；长期使用时建议插电。
- 配置、状态、日志和白名单属于个人数据，不在本仓库内；`config.json`、`status.json`、`state.json`、`runner.log` 请不要提交。
- 仓库不包含 `android/rish` 和 Shizuku 相关文件；当前实现走 ADB 通道。
