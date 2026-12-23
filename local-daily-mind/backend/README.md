# DailyMind 后台

项目背景、架构、取舍和限制见 [项目说明](../README.md)。后台负责采集、收件库、每日总结、HTTP 接口和按来源调度。

## 运行

```bash
python3 -m venv .venv
. .venv/bin/activate
pip install -r requirements.txt

export DAILY_MIND_DIR=/sdcard/Download/DSH-Go/DailyMind
python3 daily_mind.py init
cp config.example.json "$DAILY_MIND_DIR/config.json"

python3 daily_mind.py collect
python3 daily_mind.py summarize --no-collect
python3 daily_mind.py daemon
```

- `daily_mind.py`：数据目录、收件库、采集、总结、HTTP 服务、CLI 和 daemon；
- `adapters/`：每个来源一个模块，暴露 `collect(settings, since, until)`，可在顶部用 `META` 声明名称、默认周期、VPN 需求和专属字段；
- `ensure_daemon.sh`、`start.sh`、`stop.sh`：后台进程管理；
- `config.example.json`：脱敏配置示例，实际使用的 `config.json` 不提交；
- `requirements.txt`：`PyYAML` 和 `zstandard`。

运行环境要求 Python 3.10+；DeepSeek / Grok / 抖音来源需要 Android ADB 和 `vdisplay`、`vd.jar`、`wxui.jar`。

## 来源与调度

`sources` 的键是实例 id，值里的 `type` 指定适配器，可以为同一个软件创建多个实例。每个实例支持：

- `scheduleMode`: `interval`（间隔）、`daily`（每天固定时刻）或 `days`（每 N 天固定时刻）；
- `intervalHours`、`scheduleTime`、`scheduleDays`；
- `enabled` 和该适配器的专属字段，例如 `androidUser`、`autoVpn`。

没有 `scheduleMode` 的旧配置继续按原习惯执行：24 小时 = 每天总结时刻，72 小时 = 每 3 天总结时刻。执行中的采集和总结通过运行锁互斥。

```bash
python3 daily_mind.py sources                 # 查看来源、调度、下次运行和适配器目录
python3 daily_mind.py source-save             # 从 stdin 读取 JSON，新增或修改来源
python3 daily_mind.py source-delete           # 从 stdin 读取 {"id": "..."}，删除来源配置
python3 daily_mind.py set-summary-time        # 从 stdin 读取 {"summaryTime": "12:00"}
```

Grok 适配器默认 `autoVpn: true`：采集前自动打开并连接闪电猫，采集后关闭本次自己打开的连接；原来就已经连接的不会关闭。
