# 每日大脑（DailyMind）

每天自动把你散在 DSH Go、得到大脑、DeepSeek、Grok 里的提问、想法和笔记收进一个收件箱，中午 12 点自动生成一份「今天的总结」，再挑出该做的事和想学的东西。

## 三步上手

1. **安装**：装好「每日大脑」App（`com.xiaomazz.dailymind`），后台服务随 App 自动拉起，不用手动开。
2. **导入记录**：打开 App，首页点「导入聊天记录」把各 App 的对话导进来；链接内容先在得到大脑 App 里生成笔记，再到「采集 → 得到大脑」填写 API Key 并采集笔记（和 DSH Go 插件共用同一份配置）。也可以从别的 App「分享」进来，或点右上角「＋」手动记一条。
3. **看今日总结**：点「看今日总结」看今天的分类总结；去「行动」页处理待办，去「报告」页回看周报/月报。

数据都在 `/sdcard/Download/DSH-Go/DailyMind/`：收件库 `inbox.jsonl`、每日总结 `daily/`、待办状态 `actions.json`。

## 维护备忘

- 服务：`bash ensure_daemon.sh` 拉起守护进程（每天 12:00 定时总结），`bash stop.sh` 停止。
- 命令：`python3 daily_mind.py collect|summarize|status|sources`。
- 适配器：`adapters/<来源>.py`，文件顶部 `META` 声明名称/说明/周期/字段，供「采集」面板自动读取。
