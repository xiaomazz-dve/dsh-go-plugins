# 现有功能清单（阶段 0 · 交付 2/6）

> 日期：2026-12-28　主负责人：lead　依据：源码 + `docs/2.0/03-agent-voice-review.md`（后端能力清单）+ `docs/2.0/02-design-review.md`（页面清单）。
> 说明：“独立版去留”指 2.0 公开发布版（不依赖 DSH Go）中该功能是否保留。

## 1. 收件库（核心）

| 功能 | 现状/入口 | 依赖 DSH Go？ | 独立版去留 |
|---|---|---|---|
| 采集并去重 | `load_inbox`/`append_items`/`make_id`（`/ingest`） | 部分（采集来源） | 保留；采集来源降级为导入/分享/手动 |
| 查看全部/分页/搜索/筛选 | `/inbox`、`/search`（`?q&source&want`） | 否 | 保留 |
| 编辑记录 | `/item/update` | 否 | 保留（阶段 1 完善编辑体验） |
| 删除记录 | `/item/delete` | 否 | 保留（需确认） |
| 想学/置顶标记 | `/item/want`、`set_item_want` | 否 | 保留 |
| 单条摘要/深入思考 | `/item/summarize`、`/think`（followup/context/organize） | 否（仅需模型 Key） | 保留 |
| 导入向导（预览/去重/一键跳过） | `/import/preview`、`/import/commit` | 否 | 保留 |

## 2. 日报 / 周报 / 月报

| 功能 | 入口 | 依赖 | 去留 |
|---|---|---|---|
| 每日总结生成/重生成 | `/summarize`、`/report/generate` | 模型 Key | 保留（重生成前备份） |
| 查看日报 | `/daily`、`/report` | 否 | 保留 |
| 周报/月报 | `/weekly`、`/report/generate` | 模型 Key | 保留 |
| 报告列表 | `/reports` | 否 | 保留 |

## 3. 行动 / 待办 / 学习

| 功能 | 入口 | 依赖 | 去留 |
|---|---|---|---|
| 待办与回顾队列 | `/action-items`、`/action`（done/snooze/pin/unpin/dismiss/undo） | 否 | 保留 |
| 想学主题 | `/topic`、`load_topics` | 否 | 保留 |
| 学习计划生成/保存/更新/删除 | `/plan/generate`、`/plan/save`、`/plan/update`、`/plan/delete` | 模型 Key（生成） | 保留 |
| 学习空间进度展示 | `/learning`、`learning_next` | 是（读 DSH Go 学习空间 `/sdcard/.../learning-space`） | 独立版隐藏，插件保留 |

## 4. 来源管理（采集管理）

| 功能 | 入口 | 依赖 | 去留 |
|---|---|---|---|
| 来源列表与状态 | `/sources`（每来源 lastAt/lastOk/lastError/nextRunAt） | 否 | 保留；显示“不可自动采集”并说明原因 |
| 添加/编辑/删除来源 | `/sources/save`、`/sources/delete` | 否 | 保留（删除需确认） |
| 立即采集/一键重试 | `/collect`（可 `only`） | 适配器能力 | 独立版仅对可用来源开放 |
| 总结时间设置 | `/sources/summary-time` | 否 | 保留 |
| 申请新软件（生成需求模板→复制/打开 DSH Go） | 插件 `request_software` 模板 | 部分（最终交 DSH Go agent 开发） | 2.0 改为「申请新软件」表单 + 复制/分享，不依赖 DSH Go |

## 5. 模型配置

| 功能 | 入口 | 依赖 | 去留 |
|---|---|---|---|
| 查看/保存模型配置（baseUrl/name/auth/disableThinking/maxTokens/temperature） | `/model`、`save_model_config` | 否 | 保留；独立版仅 Bearer/用户 Key |
| 测试连接 | `/model/test` | 模型 Key | 保留 |
| 复用 DSH 登录 token | `_resolve_model_auth` → `dsh-account` | 是 | 独立版移除 |
| API Key 存储 | `~/.dsh/daily-mind-model.json`（明文 600） | 是（DSH 目录） | 改 Android Keystore |

## 6. 输入入口

| 功能 | 入口 | 依赖 | 去留 |
|---|---|---|---|
| 手动记录 | 界面「＋」→ `/ingest`（source=manual） | 否 | 保留 |
| 系统分享写入 | `ACTION_SEND text/plain` → JS 桥队列 → `/ingest` | 否 | 保留 |
| 文件导入解析 | 文件选择器 → `/import/preview`（JSON/ZIP/纯文本） | 否 | 保留 |
| 问今天 | `/ask` | 模型 Key | 保留；2.0 用 AI 助手入口整合 |

## 7. 系统/设置

| 功能 | 入口 | 依赖 | 去留 |
|---|---|---|---|
| 健康/状态 | `/health`、`/status`（含 daemonPid/daemonAlive） | 否 | 保留（改 daemon 状态语义） |
| 添加到主屏幕 | `ShortcutHelper`（API 26+） | 否 | 保留 |
| 打开 DSH Go | JS 桥 `openDsh()` | 是 | 独立版移除 |
| 固定主屏/分享队列/toast/版本 | JS 桥 | 否 | 保留（版本号需随发布统一） |

## 8. 自动采集适配器（独立版降级）

| type | 采集方式 | 独立版去留 |
|---|---|---|
| `dsh` | 直读 `/root/.dsh/sessions`（zstd） | 降级：文件导入；后续可支持“导入 DSH 导出的会话文件” |
| `dedao` | `getnote` CLI | 降级：文件导入 |
| `deepseek` | adb 虚拟屏 + UI dump（仅标题） | 降级：导出文件导入；后续评估 Shizuku/无障碍 |
| `grok` | 同上 + 闪电猫 VPN | 同上 |
| （历史）`douyin` | 虚拟屏收藏夹 | 已移除，历史数据保留展示 |

## 9. 后端 HTTP 接口清单（现有）

- GET：`/health`、`/status`、`/today`、`/model`、`/daily`、`/reports`、`/report`、`/inbox`、`/search`、`/actions`、`/action-items`、`/thinking`、`/learning`、`/plan`、`/sources`
- POST：`/ingest`、`/model`、`/model/test`、`/collect`、`/summarize`、`/import/preview`、`/import/commit`、`/weekly`、`/report/generate`、`/ask`、`/action`、`/item/summarize`、`/item/update`、`/item/delete`、`/item/want`、`/sources/save`、`/sources/delete`、`/sources/summary-time`、`/think`、`/topic`、`/plan/generate`、`/plan/save`、`/plan/update`、`/plan/delete`

## 10. 已知缺失（2.0 需补）

- 数据导出/备份/恢复/换机迁移（完全缺失）。
- Agent 工具调用系统与 AI 助手（阶段 3）。
- 语音输入/播报（阶段 4）。
- 分类/提示词/主题/首页布局等个人化（阶段 5）。
- 深色模式、统一品牌视觉、图标与动效（阶段 2/6）。
- 首次使用引导与“教我使用”（阶段 4）。
- 来源错误日志历史查询（当前只有 `status.json` 摘要）。
