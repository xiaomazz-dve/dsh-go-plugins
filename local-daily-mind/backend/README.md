# DailyMind 后台

项目背景、架构、取舍和限制见 [项目说明](../README.md)。

这里只保留后台的运行入口：

```bash
python3 -m venv .venv
. .venv/bin/activate
pip install -r requirements.txt
python3 daily_mind.py init
python3 daily_mind.py collect
python3 daily_mind.py summarize --no-collect
python3 daily_mind.py daemon
```

- `daily_mind.py`：数据目录、收件库、采集、总结、HTTP 服务和 daemon；
- `adapters/`：每个来源一个模块，暴露 `collect(settings, config, since, until)`；
- `ensure_daemon.sh`、`start.sh`、`stop.sh`：后台进程管理；
- `config.example.json`：脱敏配置示例，实际使用的 `config.json` 不提交；
- `requirements.txt`：`PyYAML` 和 `zstandard`。

运行环境要求 Python 3.10+；DeepSeek / Grok / 抖音来源需要 Android ADB 和 `vdisplay`、`vd.jar`、`wxui.jar`。
