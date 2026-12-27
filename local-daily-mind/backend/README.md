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
- `app/`：独立安卓应用使用的 Web 界面（由 `GET /app/` 托管），手机竖屏优先的四页：今日、收件箱、报告、行动；
- 对话框采集：DSH Go / DeepSeek / Grok 按对话框收集【用户】与【助手】双方消息（`kind=conversation`）；旧版 DSH 仅提问记录保留但标记 `meta.supersededBy`，不会重复进入总结，收件箱默认隐藏它们（`GET /inbox?includeLegacy=1` 可查看）；
- `adapters/`：每个来源一个模块，暴露 `collect(settings, since, until)`，可在顶部用 `META` 声明名称、默认周期、VPN 需求和专属字段；
- `ensure_daemon.sh`、`start.sh`、`stop.sh`：后台进程管理；
- `config.example.json`：脱敏配置示例，实际使用的 `config.json` 不提交；
- `requirements.txt`：`PyYAML` 和 `zstandard`。

运行环境要求 Python 3.10+；DeepSeek / Grok 来源需要 Android ADB 和 `vdisplay`、`vd.jar`、`wxui.jar`。

日报 `daily/YYYY-MM-DD.json` 带 `learning` 字段：`next` 是学习空间每门课的下一个未完成节点（读取 `plan.md` 的「学习顺序」复选框），`candidates` 是模型从当天记录里挑出的学习候选（最多 3 个，宁缺毋滥，没有就为空）。Markdown 日报对应「今日学习」和「学习候选（视频优先）」两节。

DeepSeek 来源默认开启「读取对话正文」：点开新对话向上滑动读取最近一轮用户提问和回答，已读过的会记在数据目录的 `deepseek_state.json` 里不再重复点开；每条正文有字数上限，整轮采集有时间预算，失败或超出预算时退回只存标题。可在来源设置里关闭正文采集或调整字数上限。

## 周报/月报与问答

- `weekly --days 7|30`（或 `POST /weekly {"days": 7}`）：聚合最近 N 天的收件库记录，调用现有模型生成回顾（主题、反复出现的问题、进展、下一步），保存到 `weekly/YYYY-MM-DD-7d|30d.json|.md`；模型失败时退回按来源统计。
- `ask`（从标准输入读 `{"question": "…"}`，或 `POST /ask {"question": "…"}`）：基于今天的日报和记录回答问题，回答追加保存到 `replies/YYYY-MM-DD.json`。
- 用户对条目的操作状态（完成 / 推迟 / 置顶 / 误识别 / 撤销）由插件写入 `actions.json`，只影响回顾队列和面板显示，不改收件库和日报原文。

## 独立安卓应用接口与新增数据

界面由本后台在 `GET /app/` 提供。应用使用的接口：

- `GET /today`：今天的总结、亮点、回顾队列、各来源采集失败提示；
- `GET /model`、`POST /model`、`POST /model/test`：读取/保存应用自有模型配置并测试连接；模型 Key 只保存在本机 `~/.dsh/daily-mind-model.json`（权限 600，可用 `DAILY_MIND_SECRET_PATH` 覆盖），不写进 `config.json`，接口只返回掩码；`auth=auto` 时优先复用本机 DSH 登录；
- `GET /inbox?q=&source=&limit=&offset=`、`GET /thinking`、`POST /think`：收件箱筛选/搜索与单条记录的深入思考（追问 / 补充背景 / 整理成问题）；
- `GET /reports`、`GET /report`、`POST /report/generate`：日报、周报、月报的列表、按日期读取与生成；
- `GET /action-items`、`GET /actions`、`POST /action`：待办与回顾的完成 / 推迟 / 置顶 / 误识别 / 撤销，仍写入兼容插件的 `actions.json`；
- `GET /learning`、`POST /topic`、`POST /plan/generate`、`POST /plan/save`、`POST /plan/update`、`POST /plan/delete`：想学的主题、学习计划草稿（确认后保存）、完成与删除。

模型生成失败时的降级：日报按来源列出原始记录（`fallback: true` 的 sections），周报/月报带 `fallbackBySource`；深入思考会把失败原因随该次输入一起保存，学习计划返回错误并带回参考的原始记录。

新增的数据文件（原有 `inbox.jsonl`、`daily/`、`weekly/`、`replies/`、`actions.json` 结构不变）：

- `thinking/<itemId>.json`：每条记录的深入思考历史；
- `topics.json`：想学的主题；
- `plans/<id>.json`：已确认保存的学习计划。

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
